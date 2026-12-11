import fs   from 'fs';
import path from 'path';
import { currentSessionDate } from './session-clock-bridge';
import { sharedModule } from './shared-require';
import { toImportedSession, toImportedTrade, toImportedFill, toBoundary } from './engine-shapes';
import type { LiveFeedState, LiveFeedGate, ImportedSession, ImportedTrade, ImportedFill,
              SessionBoundary, SessionDetail, SessionListItem } from '../shared/types';

// The pure half — broker gating, shape detection, conversion — lives in a shared
// CommonJS module so it can be unit-tested without Electron or a CDP connection.
const liveFeed = sharedModule('live-feed.js');
const corrections = sharedModule('corrections.js');
// GYM-EXIT-CAPTURE: the decoded order-type numbering is checked, not trusted.
const orderFields = sharedModule('order-fields.js') as {
  ORDER_TYPE_ODD: string;
  suspectRows: (executions: unknown[]) => unknown[];
};

/** How often to read when nothing says otherwise. */
const DEFAULT_POLL_MS = 5_000;

export interface LiveFeedOptions {
  /** Evaluates a page expression over the existing CDP connection. */
  evalPage:        (expression: string) => Promise<unknown>;
  mode?:           'live' | 'paper';
  pollIntervalMs?: number;
  perContractSideFee?: () => number;
  /** $ per contract AMP closes itself at the cutoff; the paper journal prices with it too. */
  liquidationPerContract?: () => number;
  /** Jim's recorded missing fills for this mode, read fresh on every poll. */
  corrections?: () => unknown[];
  /** The broker's realized gross for the session, used to solve a suggested price. */
  brokerGross?: (payload: unknown) => number | null;
  /**
   * Offered every successful read so the session's opening balance can be recorded.
   * The reader does not decide anything about it — it only hands over what it saw.
   */
  onReading?: (info: Record<string, unknown>) => void;
  /**
   * TVCM's own copy of the paper fills. Supplied always, consulted ONLY in paper mode —
   * the one call below is inside `this.mode === 'paper'`, and the store refuses any
   * other mode as well, so live never reads or writes `paper-fills.json`.
   */
  paperJournal?: {
    observe: (mode: 'live' | 'paper', input: Record<string, unknown>) => Record<string, unknown> | null;
    priceAll: (mode: 'live' | 'paper', opts: Record<string, unknown>) => Record<string, unknown>;
  };
  now?:            () => number;
  /** Where this MODE's last reading is cached. Live and paper never share a file. */
  statePath?:      string | null;
  onChange?:       (state: LiveFeedState) => void;
  log?:            (line: string) => void;
}

/** An empty reading, used before the first poll and whenever the account gate closes. */
export function emptyLiveFeedState(mode: 'live' | 'paper'): LiveFeedState {
  return {
    mode, brokerId: null, account: null, available: false, state: 'disconnected',
    reason: null, switchHint: null, session: null, fallbackSession: null, currentSession: null,
    source: null, brokerProfit: null, brokerQty: null, positionMismatch: null, crossCheck: null,
    suggestion: null, appliedCorrections: [], correctionsWithheld: [], correctionsSuperseded: [],
    orderTypeIndex: null,
    executionCount: 0, fillCount: 0, skippedCount: 0, openPositionCount: null,
    readAt: null, lastAttemptAt: null, errorCode: null, errorMessage: null, warn: false,
  };
}

/** How many rows in a collection actually filled inside the given session. */
function countSessionRows(rows: any, sessionDate: string): number {
  if (!Array.isArray(rows)) return 0;
  return rows.filter(Boolean).filter((r: any) => {
    const qty = r.filledQty === undefined ? r.qty : r.filledQty;
    if (!(Number(qty) > 0)) return false;
    const ms = r.statusTime ? Date.parse(String(r.statusTime)) : Number(r.time);
    if (!Number.isFinite(ms)) return false;
    return currentSessionDate(new Date(ms)) === sessionDate;
  }).length;
}

/**
 * Polls TradingView's own execution list over the existing CDP connection and keeps the
 * CURRENT session's numbers in memory.
 *
 * Three rules it will not bend:
 *
 *   1. The broker is checked in the SAME page expression as the read, so the account
 *      cannot change in the gap between a gate round trip and a data round trip.
 *   2. The moment the gate closes — replay, an account mismatch, an unknown broker — the
 *      held session is dropped immediately. A stale number from the wrong account is
 *      worse than no number, and this is what keeps paper and live from ever mixing.
 *   3. A payload that does not look like what TVCM-25 measured is refused with a code
 *      rather than converted hopefully. The AMP adapter is unproven; if it differs, Jim
 *      sees "can't read this TradingView version" and the CSV import carries the day.
 *
 * A transport failure is gentler: the last good reading is kept and goes stale normally,
 * so one dropped poll does not make the menu bar flicker between sources.
 */
export class LiveFeedReader {
  private evalPage: (expression: string) => Promise<unknown>;
  private mode:     'live' | 'paper';
  private pollMs:   number;
  private feeRate:  () => number;
  private liquidationRate: () => number;
  private corrections: () => unknown[];
  private brokerGross: (payload: unknown) => number | null;
  private onReading?: (info: Record<string, unknown>) => void;
  private paperJournal?: LiveFeedOptions['paperJournal'];
  private now:      () => number;
  private statePath: string | null;
  private onChange?: (state: LiveFeedState) => void;
  private log:      (line: string) => void;

  private timer:   ReturnType<typeof setInterval> | null = null;
  private running  = false;
  private state:   LiveFeedState;
  /** Latched so a repeating fault logs once per episode rather than every 5 seconds. */
  private loggedCode: string | null = null;
  /** When TVCM's open quantity and the broker's first disagreed, for the 30 s grace. */
  private mismatchSince: number | null = null;
  /** The truncation notice already given, so a 5-second poll cannot repeat it. */
  private truncationSaid: string | null = null;
  /** The raw fills of the last good read, before corrections, for the imbalance check. */
  private lastRawFills: any[] = [];
  /**
   * The sessions the last good read priced FROM THEIR FIRST ROW, and the ones it refused
   * to price at all because the window may have been cut inside them.
   *
   * Both are published because "the feed has rows for this day" and "the feed saw this
   * day whole" are different claims, and TVCM-48 found three features quietly relying on
   * the second while only checking the first: the daily ledger, the correction imbalance
   * check, and the 11-19 figure itself.
   */
  private lastCoveredSessions: string[] = [];
  private lastOutOfWindow:     string[] = [];
  /** Everything the last good read produced, so the window can show trades and fills too. */
  private lastSessions:   ImportedSession[] = [];
  private lastTrades:     ImportedTrade[]   = [];
  private lastFills:      ImportedFill[]    = [];
  private lastBoundaries  = new Map<string, SessionBoundary>();

  constructor(opts: LiveFeedOptions) {
    this.evalPage  = opts.evalPage;
    this.mode      = opts.mode ?? 'live';
    this.pollMs    = opts.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.feeRate   = opts.perContractSideFee ?? (() => 0.59);
    this.liquidationRate = opts.liquidationPerContract ?? (() => 2.50);
    this.corrections = opts.corrections ?? (() => []);
    this.brokerGross = opts.brokerGross ?? (() => null);
    this.onReading = opts.onReading;
    this.paperJournal = opts.paperJournal;
    this.now       = opts.now ?? (() => Date.now());
    this.statePath = opts.statePath ?? null;
    this.onChange  = opts.onChange;
    this.log       = opts.log ?? ((l) => console.log(l));
    this.state     = emptyLiveFeedState(this.mode);
    this.restore();
  }

  /** Starts polling, after one immediate read so the panel is not blank on open. */
  start(): void {
    if (this.timer) return;
    void this.readOnce();
    this.timer = setInterval(() => { void this.readOnce(); }, this.pollMs);
  }

  /** Stops polling. Safe to call when already stopped. */
  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  /** The current reading. */
  getState(): LiveFeedState { return { ...this.state }; }

  /** Which account this reader is pointed at. */
  getMode(): 'live' | 'paper' { return this.mode; }

  /**
   * Switches account. Everything held is dropped first — a paper reading must never
   * survive into a live view, even for the one poll it would take to be replaced.
   */
  setMode(mode: 'live' | 'paper', statePath: string | null): void {
    if (mode === this.mode) return;
    this.mode      = mode;
    this.statePath = statePath;
    this.state     = emptyLiveFeedState(mode);
    this.clearHeld();
    this.loggedCode = null;
    this.restore();
    this.onChange?.(this.getState());
    void this.readOnce();
  }

  /** One read: gate, fetch, shape-check, price. Never overlaps itself. */
  async readOnce(): Promise<LiveFeedState> {
    if (this.running) return this.getState();
    this.running = true;
    const at = this.now();
    try {
      let raw: unknown;
      try {
        raw = await this.evalPage(liveFeed.liveFeedExpression());
      } catch (err) {
        return this.softFail(at, 'disconnected', 'TVCM-LF-NOT-CONNECTED', (err as Error).message);
      }

      let payload: any;
      try {
        payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch (err) {
        return this.softFail(at, 'unreadable', 'TVCM-LF-READ-FAILED', `unparseable reply: ${(err as Error).message}`);
      }
      if (!payload || typeof payload !== 'object') {
        return this.softFail(at, 'unreadable', 'TVCM-LF-READ-FAILED', 'the page returned nothing');
      }
      if (payload.error) {
        return this.softFail(at, 'unreadable', String(payload.error), String(payload.message || 'TradingView could not be read'));
      }

      // --- the gate -------------------------------------------------------
      const gate = liveFeed.brokerAvailability(payload.brokerId, this.mode === 'paper');
      if (!gate.available) return this.gateClosed(at, payload, gate);

      // --- the shape, of whichever collection this broker actually uses ----
      // AMP keeps the current session in orders(); paper keeps it in allExecutions().
      // Checking the wrong one is how TVCM-28's blindness went unnoticed.
      const source = liveFeed.feedSourceFor(payload.brokerId);
      const shape = source === 'orders'
        ? liveFeed.detectOrderShape([...(payload.orders || []), ...(payload.ordersHistory || [])])
        : liveFeed.detectExecutionShape(payload.executions);
      if (!shape.ok) {
        const detail = [
          shape.notAnArray ? `the reply was not a list of ${source}` : null,
          shape.missing.length  ? `missing field(s): ${shape.missing.join(', ')}`  : null,
          shape.badTypes.length ? `wrong type(s): ${shape.badTypes.join(', ')}` : null,
        ].filter(Boolean).join('; ');
        return this.hardFail(at, payload, 'unreadable', 'TVCM-LF-SHAPE',
          `can't read this TradingView version — ${detail}`);
      }

      // Positions get a shape check of their own since TVCM-53. They never had one, and
      // that is exactly how a dropped `side` went unnoticed: a position's DIRECTION is
      // what the mismatch warning and the live anchor both rest on, so a row that cannot
      // say which way it points is refused rather than read as a long (TVCM-52 §3.4).
      // Only when the account is actually holding something — a flat list proves nothing.
      if (payload.positionsAvailable !== false && Array.isArray(payload.positions)) {
        const posShape = liveFeed.detectPositionShape(payload.positions);
        if (!posShape.ok && !posShape.empty) {
          const detail = [
            posShape.missing.length  ? `missing field(s): ${posShape.missing.join(', ')}`  : null,
            posShape.badTypes.length ? `wrong type(s): ${posShape.badTypes.join(', ')}` : null,
          ].filter(Boolean).join('; ');
          return this.hardFail(at, payload, 'unreadable', liveFeed.POSITION_SHAPE_CODE,
            `can't read this TradingView version's positions — ${detail}`);
        }
      }

      // --- price it -------------------------------------------------------
      const feed = liveFeed.analyseFeed(payload, {
        perContractSideFee: this.feeRate(),
        source: `live-feed:${this.mode}`,
      });
      // The ledger may only start where the broker's own live position proves the book was
      // empty. Without this the window simply began wherever the newest 500 rows did, and
      // on 2026-11-18 that was three fills inside a session — a phantom +5 that carried
      // through every later day and put +$1,731.80 on the menu bar against AMP's +$177.50
      // (TVCM-45 §4.1, TVCM-47).
      // TVCM-49: the flag matters as much as the position. A proven-flat point only
      // proves the book was empty at that moment — never that nothing traded before it —
      // so when TradingView says the history is cut short the oldest visible session is
      // dropped rather than priced from however much of it happened to be in the window.
      // `today` is passed because AMP keeps the current session in orders(), which carries
      // no 500-row cap, so the cap cannot have hidden the start of it.
      // PAPER takes a different road from here (TVCM-50). TradingView's "reset paper
      // account" wipes allExecutions(), and on paper that list is the account's whole
      // history rather than the session's. Anchoring the wiped list hard-failed and
      // dropped the day; worse, once one round trip had been taken after the reset it
      // anchored cleanly and published that alone as the day. So on paper the JOURNAL is
      // the authority: it keeps every fill TVCM has ever seen, records the reset, and
      // prices each segment separately so FIFO can never reach across one.
      //
      // Anchoring is not needed here and is deliberately skipped: it exists because AMP's
      // ordersHistory() is capped at 500 rows, and the journal solves the same problem
      // better for paper by never forgetting anything in the first place.
      const paperMode = this.mode === 'paper';
      let anchored: any = null;
      let result: any = null;
      let corrected: any = { appliedIds: [], withheld: [] };
      let rawFills: any[] = [];

      if (paperMode && this.paperJournal) {
        // GYM-EXIT-CAPTURE: if an order's type disagrees with its own price fields, the
        // numbering we decoded has moved. The fill is still stored exactly as it arrived.
        const odd = orderFields.suspectRows(payload.executions || []);
        if (odd.length > 0) {
          this.logOnce(orderFields.ORDER_TYPE_ODD,
            `[live-feed] ${orderFields.ORDER_TYPE_ODD}: ${odd.length} paper order(s) whose type ` +
            'does not match their price fields — raw values stored, exit classification suspect');
        }
        this.paperJournal.observe('paper', {
          at,
          brokerId: payload.brokerId ?? null,
          paperMode: true,
          account: payload.account ?? null,
          executionsAvailable: payload.executionsAvailable !== false,
          executions: payload.executions,
          openQty: liveFeed.sumPositionQty(payload.positions),
          balance: payload.balances ? payload.balances.accountBalance : null,
        });
        const journalled = this.paperJournal.priceAll('paper', {
          perContractSideFee: this.feeRate(),
          liquidationPerContract: this.liquidationRate(),
        }) as any;
        rawFills = journalled.fills || [];
        corrected = corrections.analyseWithCorrections(rawFills, this.corrections(), {
          mode: this.mode, perContractSideFee: this.feeRate(), skipped: feed.skipped,
        });
        // The journal's own per-segment arithmetic is the answer; corrections only ever
        // ADD a fill, so its sessions are carried through with the subtotals attached.
        result = { ...corrected.result, sessions: journalled.sessions, trades: journalled.trades };
        anchored = { anchored: true, truncated: false, reason: null,
                     coveredSessions: (journalled.sessions || []).map((x: any) => x.sessionDate),
                     outOfWindowSessions: [], fills: rawFills };
      } else {
        // TVCM-66. Jim's accepted corrections are folded in BEFORE the walk back, because
        // the order used to be circular: a correction could only apply once the ledger
        // anchored, and the ledger could only anchor once the correction applied. He
        // pressed Add on 2026-12-07, the correction was written correctly, and nothing
        // happened for the rest of the day. Which corrections may apply is unchanged —
        // the tick check, the bar range and the "never invent a session" guard all still
        // live in applyCorrections.
        anchored = liveFeed.anchorWithCorrections(feed.fills, liveFeed.sumPositionQty(payload.positions), {
          historyTruncated: payload.historyTruncated === true,
          currentSession:   currentSessionDate(new Date(at)),
          corrections:      this.corrections(),
          mode:             this.mode,
          apply:            corrections.applyCorrections,
        });
        if (!anchored.anchored) {
          // TVCM-65. The refusal used to end here, which is why Jim spent a morning with
          // a blank menu bar: when today's rows are short of the broker's position, TVCM
          // can already work out the exact fill AMP failed to report — on 2026-12-07 it
          // was Buy 5 @ 7219.75, and with it the day came to the broker's own figure to
          // the cent. That solve lived AFTER this line, so it was never reached. It is
          // offered now, so the menu bar can name the fix instead of saying "retrying".
          // Solved against the rows Jim has ALREADY corrected, so an accepted fill is
          // never suggested back to him (TVCM-66).
          const unpriced = liveFeed.suggestOnFailure(anchored, anchored.correctedFills || feed.fills, {
            currentSession: currentSessionDate(new Date(at)),
            brokerQty: liveFeed.sumPositionQty(payload.positions),
            brokerGross: this.brokerGross(payload),
            suggest: corrections.suggestMissingFill,
            describe: corrections.suggestionText,
          });
          return this.hardFail(at, payload, 'unreadable', liveFeed.TRUNCATED_CODE,
                               anchored.reason, unpriced);
        }
        // The fills are ALREADY corrected, so nothing is applied a second time here — a
        // correction's own fill is deliberately not allowed to supersede it, so a second
        // pass would double count. The bookkeeping travels with the anchor instead.
        corrected = corrections.analyseWithCorrections(anchored.fills, [], {
          mode: this.mode, perContractSideFee: this.feeRate(), skipped: feed.skipped,
        });
        corrected = { ...corrected, appliedIds: anchored.appliedIds || [],
                      superseded: anchored.superseded || [], withheld: anchored.withheld || [] };
        result = corrected.result;
        rawFills = anchored.fills || [];
      }
      const today = currentSessionDate(new Date(at));
      const match = (result.sessions || []).find((s: any) => s.sessionDate === today);

      // The broker's own arithmetic, as a check on ours. A feed that can be silently
      // wrong about the one number Jim acts on is worse than one that breaks (TVCM-28).
      const brokerProfit = liveFeed.sumBrokerProfit(payload.positions);
      const openQty      = liveFeed.sumOpenQty(payload.positions);
      // Blindness evidence that does not touch positions().profit: rows the broker
      // returned for this session, and rows sitting in the collection we are NOT
      // reading — which is precisely how TVCM-28 failed for fourteen hours.
      const rawRowsThisSession  = countSessionRows(source === 'orders'
        ? [...(payload.orders || []), ...(payload.ordersHistory || [])] : payload.executions, today);
      const otherCollectionRows = countSessionRows(source === 'orders'
        ? payload.executions : [...(payload.orders || []), ...(payload.ordersHistory || [])], today);
      // Position truth: TVCM's own ledger against the broker's LIVE position quantity.
      // TVCM-34 ran for hours short 5 on its rows while the broker said flat; this is
      // what notices. positions().qty is used because it is the only broker field that
      // is both live and a direct answer.
      const brokerQty = liveFeed.sumPositionQty(payload.positions);
      // Offer this reading for the session's opening balance BEFORE the price solve, so
      // a session that opens flat has its balance on record by the time it is needed.
      this.onReading?.({
        sessionDate: today,
        mode: this.mode,
        brokerId: payload.brokerId ?? null,
        purchasingPower: payload.summary ? payload.summary['Purchasing power'] : null,
        totalMargin:     payload.summary ? payload.summary['Total margin'] : null,
        // AMP's own "Prev day balance" — static for the session and already net of the
        // previous day's commissions, which the 17:00 Purchasing power capture was not.
        prevDayBalance:  liveFeed.prevDayBalanceFrom(payload),
        // The roll guard needs both halves: at a session that has not traded they are the
        // same number, and if they are not, AMP has not rolled its statement yet.
        accountBalance:  payload.balances ? payload.balances.accountBalance : null,
        brokerQty,
        fillsInSession: match ? match.fillCount : 0,
        at,
      });
      // When TVCM's rows say a position is open and the broker says flat, work out the
      // fill that must be missing. It is only ever offered — never applied here.
      const suggestionRaw = corrections.suggestMissingFill({
        fills: (result.fills || []).filter((f: any) => f.sessionDate === today),
        brokerQty,
        brokerGross: this.brokerGross(payload),
      });
      const suggestion = suggestionRaw
        ? { ...suggestionRaw, text: corrections.suggestionText(suggestionRaw) }
        : null;
      const posCheck = liveFeed.positionMismatch({
        engineQty: match ? match.openPositionAtEnd : 0,
        brokerQty, mismatchSince: this.mismatchSince, now: at,
        // A truncated history explains a disagreement without a fill being missing, and
        // sending Jim to look for one would be sending him to look for nothing (TVCM-47).
        historyTruncated: anchored.truncated,
      });
      this.mismatchSince = posCheck.since;

      const check = liveFeed.crossCheck({
        fillCount:          match ? match.fillCount : 0,
        engineGross:        match ? match.grossPnl : 0,
        brokerProfit,
        openQty,
        rawRowsThisSession,
        otherCollectionRows,
        positionsAvailable: payload.positionsAvailable !== false && Array.isArray(payload.positions),
      });
      // An empty shape no longer passes on its own: if nothing was read AND the broker
      // says something happened, that is the blind case, named.
      const blindDetail = shape.empty ? ' (nothing was returned, so the shape proved nothing)' : '';

      this.lastRawFills = rawFills;
      this.lastCoveredSessions = anchored.coveredSessions || [];
      this.lastOutOfWindow     = anchored.outOfWindowSessions || [];
      // Its own latch: logOnce() shares one slot with the fault codes, and the "recovered"
      // line clears that slot on every healthy poll — which made this print every five
      // seconds instead of once.
      if (anchored.truncated && this.truncationSaid !== anchored.reason) {
        this.truncationSaid = anchored.reason;
        this.log(`[live-feed] ${liveFeed.TRUNCATED_CODE}: ${anchored.reason}`);
      } else if (!anchored.truncated) {
        this.truncationSaid = null;
      }
      this.lastSessions = (result.sessions || []).map(toImportedSession);
      this.lastTrades   = (result.trades  || []).map(toImportedTrade);
      this.lastFills    = (result.fills   || []).map(toImportedFill);
      this.lastBoundaries.clear();
      for (const sess of (result.sessions || [])) {
        const b = toBoundary(sess.tradeReconciliation);
        if (b) this.lastBoundaries.set(sess.sessionDate, b);
      }

      this.state = {
        mode: this.mode,
        brokerId: payload.brokerId ?? null,
        account:  payload.account ?? null,
        available: true,
        state: 'ok',
        reason: null,
        switchHint: null,
        source,
        session: match ? toImportedSession(match) : null,
        // The newest session that has fills, for the market-shut fallback. Never shown
        // while the market is open — that is the merge's call, not this one's.
        fallbackSession: this.lastSessions.length
          ? this.lastSessions.slice().sort((a, b) => (a.sessionDate < b.sessionDate ? 1 : -1))[0]
          : null,
        currentSession: today,
        executionCount: (feed.fills || []).length,
        fillCount: (result.fills || []).length,
        skippedCount: (result.skipped || []).length,
        openPositionCount: liveFeed.sumOpenQty(payload.positions),
        readAt: at,
        lastAttemptAt: at,
        brokerProfit,
        brokerQty,
        positionMismatch: posCheck.warn
          ? { since: posCheck.since as number, engineQty: match ? match.openPositionAtEnd : 0, brokerQty: brokerQty as number }
          : null,
        suggestion,
        appliedCorrections: corrected.appliedIds,
        // GYM-EXIT-TYPE: what TradingView can still tell us about older orders.
        orderTypeIndex: payload.orderTypeIndex ?? null,
        // TVCM-66: a refusal must be visible, not just logged.
        correctionsWithheld:   corrected.withheld   ?? [],
        correctionsSuperseded: corrected.superseded ?? [],
        crossCheck: { state: check.state, code: check.code, delta: check.delta, message: check.message },
        // A position mismatch outranks the informational cross-check: it means a fill is
        // missing, which makes every number on screen suspect. A difference against the
        // broker's P&L is still only information (TVCM-33).
        errorCode: posCheck.code || check.code,
        errorMessage: posCheck.code ? posCheck.message : (check.code ? check.message + blindDetail : null),
        warn: !!(posCheck.warn || check.warn),
      };
      if (posCheck.code) {
        this.logOnce(posCheck.code, `[live-feed] ${posCheck.code}: ${posCheck.message}`);
      } else if (check.code) {
        this.logOnce(check.code, `[live-feed] ${check.code}: ${check.message}${blindDetail}`);
      } else if (this.loggedCode) {
        // TVCM-65: AMP's own account number first, TradingView's internal id after it.
        this.log(`[live-feed] recovered — reading ${this.mode} account `
          + `${liveFeed.accountLabel({ account: payload.account, accountName: payload.accountName })} via ${source}()`);
        this.loggedCode = null;
      }
      if ((corrected.withheld || []).length > 0) {
        this.logOnce(corrections.NO_DAY_CODE,
          `[live-feed] ${corrections.NO_DAY_CODE}: ${corrected.withheld.length} correction(s) held back — `
          + 'the feed holds no rows for their day, so they would invent a session rather than correct one');
      }
      if ((result.skipped || []).length > 0) {
        this.logOnce('TVCM-LF-SKIPPED', `[live-feed] TVCM-LF-SKIPPED: ${result.skipped.length} execution(s) could not be read — the current session is incomplete`);
      }
      this.persist();
      this.onChange?.(this.getState());
      return this.getState();
    } finally {
      this.running = false;
    }
  }

  /**
   * The gate said no. The held session goes immediately, because it may be the other
   * account's. Replay is recorded without a code — it is a normal state, not a fault.
   */
  private gateClosed(at: number, payload: any, gate: any): LiveFeedState {
    this.state = {
      ...emptyLiveFeedState(this.mode),
      brokerId: payload.brokerId ?? null,
      account:  payload.account ?? null,
      state:    gate.state as LiveFeedGate,
      reason:   gate.reason,
      switchHint: gate.switchHint,
      currentSession: currentSessionDate(new Date(at)),
      readAt: null,
      lastAttemptAt: at,
      errorCode: gate.errorCode,
      errorMessage: gate.errorCode ? gate.reason : null,
      warn: !!gate.warn,
    };
    this.clearHeld();
    if (gate.errorCode) this.logOnce(gate.errorCode, `[live-feed] ${gate.errorCode}: ${gate.reason}`);
    else this.logOnce('replay', `[live-feed] ${gate.reason}`);
    this.persist();
    this.onChange?.(this.getState());
    return this.getState();
  }

  /** A fault in the data itself: drop the held session, because it cannot be trusted. */
  private hardFail(at: number, payload: any, state: LiveFeedGate, code: string, message: string,
                   suggestion?: unknown): LiveFeedState {
    this.state = {
      ...emptyLiveFeedState(this.mode),
      brokerId: payload?.brokerId ?? null,
      account:  payload?.account ?? null,
      state, reason: message, switchHint: null,
      currentSession: currentSessionDate(new Date(at)),
      // TVCM-65: a refusal that carries the fix is worth far more than one that does not.
      suggestion: (suggestion ?? null) as LiveFeedState['suggestion'],
      lastAttemptAt: at, errorCode: code, errorMessage: message, warn: true,
    };
    this.clearHeld();
    this.logOnce(code, `[live-feed] ${code}: ${message}`);
    this.persist();
    this.onChange?.(this.getState());
    return this.getState();
  }

  /** A transport fault: keep the last good reading and let it go stale on its own. */
  private softFail(at: number, state: LiveFeedGate, code: string, message: string): LiveFeedState {
    this.state = { ...this.state, state, lastAttemptAt: at, errorCode: code, errorMessage: message, warn: false };
    this.logOnce(code, `[live-feed] ${code}: ${message}`);
    this.onChange?.(this.getState());
    return this.getState();
  }

  /**
   * True when the feed saw this session from its FIRST row, so a total for it is a total
   * and not a fragment. False for a session on the edge of a cut-short history, for one
   * the anchor falls inside, and for one the feed has never seen.
   */
  coversSessionFromStart(sessionDate: string): boolean {
    return this.lastCoveredSessions.includes(sessionDate);
  }

  /** The sessions this reading refused to price — out of TradingView's window. */
  outOfWindowSessions(): string[] {
    return this.lastOutOfWindow.slice();
  }

  /** Forgets every held record. Called whenever the held session can no longer be trusted. */
  private clearHeld(): void {
    this.lastSessions = [];
    this.lastCoveredSessions = [];
    this.lastOutOfWindow     = [];
    this.lastTrades   = [];
    this.lastFills    = [];
    this.lastBoundaries.clear();
  }

  /** Every session the feed can see, newest first — in paper mode this is the whole list. */
  listSessions(): SessionListItem[] {
    return this.lastSessions
      .slice()
      .sort((a, b) => (a.sessionDate < b.sessionDate ? 1 : -1))
      .map(s => ({
        sessionDate:       s.sessionDate,
        netPnl:            s.netPnl,
        grossPnl:          s.grossPnl,
        fees:              s.fees,
        contractSides:     s.contractSides,
        tradeCount:        this.lastBoundaries.get(s.sessionDate)?.tradeCount ?? 0,
        openPositionAtEnd: s.openPositionAtEnd,
      }));
  }

  /** True when the feed holds this session, so the caller knows who should answer. */
  hasSession(sessionDate: string): boolean {
    return this.lastSessions.some(s => s.sessionDate === sessionDate);
  }

  /** One session's headline, trades and raw fills, straight from the feed. */
  getSessionDetail(sessionDate: string): SessionDetail {
    return {
      sessionDate,
      session:  this.lastSessions.find(s => s.sessionDate === sessionDate) ?? null,
      trades:   this.lastTrades.filter(t =>
        (t.status === 'CLOSED' && t.sessionDate === sessionDate) ||
        (t.status === 'OPEN'   && t.openSessionDate === sessionDate)),
      fills:    this.lastFills.filter(f => f.sessionDate === sessionDate),
      boundary: this.lastBoundaries.get(sessionDate) ?? null,
    };
  }

  /**
   * The signed quantity TradingView's OWN rows leave open for a session, before any
   * correction. That is the imbalance a correction was meant to close, so it is what a
   * correction's size has to equal.
   */
  rawImbalance(sessionDate: string): number | null {
    const rows = this.lastRawFills.filter((f: any) => f && f.sessionDate === sessionDate);
    if (rows.length === 0) return null;
    return rows.reduce((n: number, f: any) => n + (f.side === 'Buy' ? 1 : -1) * Number(f.qty), 0);
  }

  /** Logs a coded condition once per episode, so a 5-second poll cannot flood the log. */
  private logOnce(code: string, line: string): void {
    if (this.loggedCode === code) return;
    this.loggedCode = code;
    this.log(line);
  }

  /** Caches this mode's reading so a restart shows something before the first poll. */
  private persist(): void {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify({ mode: this.mode, state: this.state }));
    } catch (err) {
      this.log(`[live-feed] TVCM-LF-CACHE-WRITE: could not cache the reading — ${(err as Error).message}`);
    }
  }

  /** Reloads this mode's cached reading; a cache written in the other mode is ignored. */
  private restore(): void {
    if (!this.statePath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      if (raw && raw.state && raw.mode === this.mode) {
        this.state = { ...emptyLiveFeedState(this.mode), ...raw.state, mode: this.mode };
      }
    } catch { /* no cache yet, or unreadable — start empty */ }
  }
}
