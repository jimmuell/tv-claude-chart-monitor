'use strict';

/**
 * TVCM's own copy of every paper fill it has seen.
 *
 * In paper mode TVCM reads fills from `allExecutions()` on the paper broker and, until
 * now, kept no copy of its own. TradingView's "reset paper account" wipes that list —
 * and on paper the list is the account's WHOLE history, not just the session's
 * (TVCM-27 §3: six records going back to 2026-10-26) — so a reset mid-session did one of
 * three things, none of them good:
 *
 *   1. an empty list made `anchorFills` refuse, which hard-fails the read with
 *      `TVCM-LF-TRUNCATED` and calls `clearHeld()`: every held session dropped, a ⚠ on
 *      the menu bar and no number at all;
 *   2. a remainder that does not walk back to a flat book did exactly the same;
 *   3. **worst**, once one round trip had been taken after the reset the read anchored
 *      cleanly and published THAT ALONE as the day — measured at $13.82 where the day
 *      was really $70.28 — confidently, with no warning of any kind.
 *
 * So TVCM keeps a journal. A wipe on TradingView's side cannot erase it, the reset is
 * recorded as an event with a time, and the day is the sum of its segments.
 *
 * **Segments are priced separately and then summed, and that is not an implementation
 * detail.** Concatenating the fills would let the FIFO ledger match a position left open
 * by the reset against a fill taken after it, inventing an exit — and an exit price that
 * never traded is the one thing worse than a missing number (TVCM-42).
 *
 * **Raw executions are journaled, not converted fills.** An execution is immutable and
 * carries its own id, so append-only really is append-only; a converted fill is an
 * aggregate over an order and changes as that order fills further.
 *
 * **Paper only.** Nothing here is reachable in live mode — the reader does not call it,
 * and `observe()` refuses any reading that is not a connected paper one.
 *
 * Pure: no Electron, no filesystem, no CDP, no clock of its own.
 */

const { executionsToFills, sessionDateForEpoch, decodeSide } = require('./live-feed.js');
const { analyseFills } = require('./order-history.js');

/** Bumped when the stored shape changes in a way an old file cannot be read as. */
const JOURNAL_VERSION = 1;

/** Logged, and shown in the tooltip, when TradingView's paper account is wiped. */
const RESET_CODE = 'TVCM-PAPER-RESET';

/** The only broker whose fills may ever enter this journal. */
const PAPER_BROKER = 'paper';

/** An empty journal for one paper account. */
function emptyJournal(account) {
  return {
    version:  JOURNAL_VERSION,
    mode:     'paper',
    account:  account == null ? null : String(account),
    /** The balance at the last reading, so a reset can say what it was before. */
    lastBalance: null,
    /** One entry per segment; a reset ends one and opens the next. */
    segments: [{ index: 0, startedAt: null, endedAt: null, endedBy: null }],
    /** Every execution ever seen, keyed in `execId`, oldest first. Append-only. */
    fills:    [],
    /** Every reset observed, oldest first. */
    resets:   [],
  };
}

/**
 * Repairs whatever came off disk into something with the right shape. A journal is the
 * only record of fills TradingView has thrown away, so a malformed one is rebuilt rather
 * than thrown on — but a rebuild that silently dropped fills would be the worst outcome,
 * so every well-formed field is kept.
 */
function normalise(journal, account) {
  const j = journal && typeof journal === 'object' ? journal : {};
  const fills = Array.isArray(j.fills) ? j.fills.filter(f => f && f.execId) : [];
  const segments = Array.isArray(j.segments) && j.segments.length > 0
    ? j.segments.filter(Boolean)
    : emptyJournal(account).segments;
  return {
    version:  JOURNAL_VERSION,
    mode:     'paper',
    account:  j.account == null ? (account == null ? null : String(account)) : String(j.account),
    segments,
    fills,
    resets:   Array.isArray(j.resets) ? j.resets.filter(Boolean) : [],
    // Carried deliberately. It is only ever used to DESCRIBE a reset that the vanished
    // fills already proved, never as evidence of one — but rebuilding without it threw
    // the figure away on every poll, so a reset could never report what the balance was.
    lastBalance: j.lastBalance === undefined ? null : j.lastBalance,
  };
}

/** The index of the segment currently being filled — always the last one. */
function currentSegment(journal) {
  return journal.segments[journal.segments.length - 1].index;
}

/** A number, or null for anything that is not one. Never 0, which would be a claim. */
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Offers one paper reading to the journal.
 *
 * Returns `{ journal, reset, added, accountChanged }`. `reset` is null on all but the one
 * poll that sees the wipe.
 *
 * The gate is deliberately strict, because the cost of a FALSE reset is a split day that
 * looks like two, while the cost of a missed one is only that the journal keeps growing.
 * Everything must line up: paper mode is on, the broker really is the paper broker, and
 * `allExecutions()` actually answered. A transport failure never reaches here at all —
 * the reader's `softFail` returns before this — but an `executionsAvailable: false` read
 * does, and it means "the broker did not answer", not "the broker answered: nothing".
 */
function observe(journal, input) {
  const i = input || {};
  const at = num(i.at);
  const account = i.account == null ? null : String(i.account);
  let j = normalise(journal, account);

  const connected = i.paperMode === true
    && i.brokerId === PAPER_BROKER
    && i.executionsAvailable !== false
    && Array.isArray(i.executions);
  if (!connected) return { journal: j, reset: null, added: 0, accountChanged: false };

  // A different paper account is a different book. Not a reset — nothing was wiped — but
  // the two must never be added together, so the journal starts again under the new id.
  const accountChanged = !!(account && j.account && account !== j.account);
  if (accountChanged) j = emptyJournal(account);
  if (!j.account && account) j.account = account;

  const seenNow = new Set(i.executions.filter(Boolean).map(e => String(e.id == null ? '' : e.id)));
  const segment = currentSegment(j);

  // THE SIGNAL: an execution this segment has already journaled is no longer in the list.
  // Only this segment's own fills count — an earlier segment's are expected to be gone,
  // which is what makes a second reset detectable rather than permanent.
  const vanished = j.fills.filter(f => f.segment === segment && !seenNow.has(f.execId));

  let reset = null;
  if (vanished.length > 0) {
    const atReset = vanished.concat(
      j.fills.filter(f => f.segment === segment && seenNow.has(f.execId)));
    const openQtyAtReset = signedQtyOf(atReset);
    // GYM-SIDE-RULE: a side TradingView did not send as +1 or -1 contributes nothing, so
    // the quantity would be quietly short. Say so — this is the one number the reset
    // record is built from, and there is no second copy of it afterwards.
    const refused = refusedSides(atReset);
    reset = {
      at,
      sessionDate: at == null ? null : sessionDateForEpoch(at),
      segment,
      lostFillCount: vanished.length,
      openQtyAtReset,
      // GYM-SIDE-RULE: how many rows had a side nobody could read, so openQtyAtReset can
      // be doubted rather than trusted blindly. Normally zero.
      refusedSideCount: refused.length,
      balanceBefore: num(j.lastBalance),
      balanceAfter:  num(i.balance),
    };
    j.segments = j.segments.map(s => (s.index === segment
      ? { ...s, endedAt: at, endedBy: 'reset' } : s));
    j.segments = j.segments.concat([{ index: segment + 1, startedAt: at, endedAt: null, endedBy: null }]);
    j.resets = j.resets.concat([reset]);
  }

  // Append whatever is new. Executions are immutable, so a seen id is never rewritten —
  // which is what stops a 5-second poll multiplying the day by twelve a minute.
  const known = new Set(j.fills.map(f => f.execId));
  const into = currentSegment(j);
  const added = [];
  for (const e of i.executions.filter(Boolean)) {
    const execId = String(e.id == null ? '' : e.id);
    if (!execId || known.has(execId)) continue;
    known.add(execId);
    // The execution is stored whole, so GYM-EXIT-CAPTURE's orderType/orderStatus/
    // parentType ride along on every NEW fill without this file knowing about them.
    // Fills journaled before that capture existed simply lack the fields; nothing
    // already written is rewritten.
    added.push({ execId, segment: into, firstSeenAt: at, execution: e });
  }
  if (added.length > 0) j.fills = j.fills.concat(added);
  // Remembered only to describe the NEXT reset; it is never evidence on its own.
  j.lastBalance = num(i.balance);

  return { journal: j, reset, added: added.length, accountChanged };
}

/**
 * The signed quantity a set of journaled fills leaves open: + for a buy, − for a sell.
 *
 * **Direction is decided by `decodeSide`, which is the one rule, not a copy of it**
 * (GYM-SIDE-RULE). This used to read `Number(e.side) >= 0 ? 1 : -1` straight off the raw
 * execution, so a side of `0`, `null` or `"1"` counted as a BUY here while every other
 * consumer skipped it — `decodeSide` accepts only exactly +1 or -1 and the feed drops what
 * it refuses. The one place this number is used is `openQtyAtReset`, the quantity recorded
 * when TradingView wipes the paper account: the moment there is no second copy of the
 * truth and no undo, which is why a latent disagreement was worth closing.
 *
 * A row it cannot read contributes nothing and is reported through `refusedSides`, so a
 * caller can log TVCM-GYM-SIDE-REFUSED rather than quietly return a smaller number.
 */
function signedQtyOf(rows) {
  let total = 0;
  for (const r of (rows || [])) {
    const e = (r && r.execution) || {};
    const side = decodeSide(e.side);
    if (!side) continue;
    total += (side === 'Buy' ? 1 : -1) * (Number(e.qty) || 0);
  }
  return total;
}

/** The journaled fills whose side TradingView did not send as +1 or -1, so none was assumed. */
function refusedSides(rows) {
  return (rows || []).filter(r => {
    const e = (r && r.execution) || {};
    return !decodeSide(e.side);
  });
}

/** Every session date the journal holds anything for, newest first. */
function sessionsInJournal(journal) {
  const j = normalise(journal, null);
  const dates = new Set();
  for (const f of j.fills) {
    const d = sessionDateForEpoch(Number(f.execution && f.execution.time));
    if (d) dates.add(d);
  }
  return Array.from(dates).sort().reverse();
}

/**
 * Prices one session, one segment at a time, and sums them.
 *
 * Each segment goes through the same `executionsToFills` → `analyseFills` path the live
 * read uses, so a paper day is priced by exactly the engine that prices a live one — the
 * segments are the only difference, and they exist so FIFO can never reach across a reset.
 */
function priceSession(journal, sessionDate, options) {
  const j = normalise(journal, null);
  const opts = options || {};
  const segments = [];
  const endedByReset = [];

  for (const seg of j.segments) {
    const execs = j.fills
      .filter(f => f.segment === seg.index)
      .map(f => f.execution)
      .filter(e => sessionDateForEpoch(Number(e && e.time)) === sessionDate);
    if (execs.length === 0) continue;

    const converted = executionsToFills(execs, { source: `paper-journal:seg${seg.index}` });
    const priced = analyseFills(converted.fills, opts);
    const session = (priced.sessions || []).find(s => s.sessionDate === sessionDate) || null;
    if (!session) continue;

    const openAtEnd = Number(session.openPositionAtEnd) || 0;
    const row = {
      index: seg.index,
      session,
      endedByReset: seg.endedBy === 'reset',
      endedAt: seg.endedAt == null ? null : Number(seg.endedAt),
      openAtEnd,
    };
    segments.push(row);

    // A position the reset closed. It has no exit and none is invented, so it contributes
    // no realized P&L — only the fees on the sides that really filled, which would really
    // have been paid. It is named here so the window can say WHY it has no exit.
    if (row.endedByReset && openAtEnd !== 0) {
      endedByReset.push({
        segment: seg.index,
        sessionDate,
        side: openAtEnd > 0 ? 'long' : 'short',
        qty: Math.abs(openAtEnd),
        endedAt: row.endedAt,
        note: 'ended by reset — TradingView wiped the paper account while this was open',
      });
    }
  }

  const total = segments.reduce((t, s) => ({
    sessionDate,
    grossPnl:      cents(t.grossPnl + Number(s.session.grossPnl || 0)),
    fees:          cents(t.fees + Number(s.session.fees || 0)),
    netPnl:        cents(t.netPnl + Number(s.session.netPnl || 0)),
    contractSides: t.contractSides + (Number(s.session.contractSides) || 0),
    fillCount:     t.fillCount + (Number(s.session.fillCount) || 0),
    buys:          t.buys + (Number(s.session.buys) || 0),
    sells:         t.sells + (Number(s.session.sells) || 0),
    // The LAST segment's open position is the one still live; earlier ones were ended.
    openPositionAtEnd: Number(s.session.openPositionAtEnd) || 0,
  }), { sessionDate, grossPnl: 0, fees: 0, netPnl: 0, contractSides: 0,
        fillCount: 0, buys: 0, sells: 0, openPositionAtEnd: 0 });

  return {
    sessionDate,
    segments,
    endedByReset,
    resets: j.resets.filter(r => r && r.sessionDate === sessionDate),
    total,
  };
}

/** Enough room for any one segment's trade ids, so two segments can never collide. */
const TRADE_ID_STRIDE = 1_000_000;

/**
 * Every session the journal holds, in the engine's own `{ sessions, trades, fills }`
 * shape — so `listSessions()`, `getSessionDetail()`, the menu bar and the window all keep
 * reading exactly what they already read, with no paper branch of their own.
 *
 * Each SEGMENT is priced on its own and the per-session figures are then summed. The
 * sessions carry two extra fields the live path has no use for: `paperSegments`, the
 * subtotals, and `paperResets`, the sentences.
 */
function priceAll(journal, options) {
  const j = normalise(journal, null);
  const opts = options || {};
  const bySession = new Map();
  const trades = [];
  const fills = [];

  for (const seg of j.segments) {
    const execs = j.fills.filter(f => f.segment === seg.index).map(f => f.execution).filter(Boolean);
    if (execs.length === 0) continue;
    const converted = executionsToFills(execs, { source: `paper-journal:seg${seg.index}` });
    const priced = analyseFills(converted.fills, opts);
    const endedByReset = seg.endedBy === 'reset';

    for (const t of (priced.trades || [])) {
      // Segment-scoped ids: analyseFills numbers from 1 on every call, and the window
      // keys its rows on the id.
      trades.push({ ...t, id: seg.index * TRADE_ID_STRIDE + Number(t.id),
                    paperSegment: seg.index,
                    // A trade still open when the reset landed has no exit and will never
                    // get one. It is marked rather than closed at an invented price.
                    endedByReset: endedByReset && t.status === 'OPEN' });
    }
    for (const f of (priced.fills || [])) fills.push({ ...f, paperSegment: seg.index });

    for (const sess of (priced.sessions || [])) {
      const held = bySession.get(sess.sessionDate) || {
        ...sess, grossPnl: 0, fees: 0, netPnl: 0, contractSides: 0,
        fillCount: 0, buys: 0, sells: 0, paperSegments: [], paperResets: [],
      };
      held.grossPnl      = cents(held.grossPnl + Number(sess.grossPnl || 0));
      held.fees          = cents(held.fees + Number(sess.fees || 0));
      held.netPnl        = cents(held.netPnl + Number(sess.netPnl || 0));
      held.contractSides += Number(sess.contractSides) || 0;
      held.fillCount     += Number(sess.fillCount) || 0;
      held.buys          += Number(sess.buys) || 0;
      held.sells         += Number(sess.sells) || 0;
      // The LAST segment's open position is the one still live; earlier ones were ended
      // by a reset and are reported through `endedByReset`, not as an open position.
      held.openPositionAtEnd = Number(sess.openPositionAtEnd) || 0;
      held.paperSegments = held.paperSegments.concat([{
        index: seg.index, endedByReset,
        grossPnl: Number(sess.grossPnl) || 0,
        fees: Number(sess.fees) || 0,
        netPnl: Number(sess.netPnl) || 0,
        contractSides: Number(sess.contractSides) || 0,
        openAtEnd: Number(sess.openPositionAtEnd) || 0,
      }]);
      bySession.set(sess.sessionDate, held);
    }
  }

  const sessions = Array.from(bySession.values()).sort(
    (a, b) => (a.sessionDate < b.sessionDate ? -1 : 1));
  for (const sess of sessions) {
    sess.paperResets = resetLines(j, sess.sessionDate);
    // The window reads the trade count and the open-trade list off this. Spread in from
    // the FIRST segment it would describe that segment alone — "Trades 0" beside a real
    // net on any day whose first segment closed nothing, and an under-count on every
    // other. It is rebuilt from the day's own trades instead.
    sess.tradeReconciliation = reconciliationFor(sess, trades);
  }

  return { sessions, trades, fills, skipped: [], replaced: [], errors: [], warning: null };
}

/**
 * The day's trade reconciliation, rebuilt across segments.
 *
 * The boundary fields are all zero by construction: a paper journal segment is priced on
 * its own, so no trade in it can book P&L into another session — the 17:00 crossing that
 * `reconcileTrades` exists to explain cannot happen here. What the window actually needs
 * is the count, the ids, and the day's own totals.
 */
function reconciliationFor(session, allTrades) {
  const here = allTrades.filter(t => t.status === 'CLOSED' && t.sessionDate === session.sessionDate);
  const open = allTrades.filter(t => t.status === 'OPEN' && t.openSessionDate === session.sessionDate);
  const tradesGross = cents(here.reduce((n, t) => n + Number(t.gross || 0), 0));
  const tradesFees  = cents(here.reduce((n, t) => n + Number(t.fees || 0), 0));
  return {
    sessionDate:  session.sessionDate,
    tradeCount:   here.length,
    tradeIds:     here.map(t => t.id),
    openTradeIds: open.map(t => t.id),
    sessionGross: session.grossPnl,
    sessionFees:  session.fees,
    sessionNet:   session.netPnl,
    sessionLiquidationFee: 0,
    tradesGross, tradesFees, tradesNet: cents(tradesGross - tradesFees),
    grossDelta: 0, feesDelta: 0, netDelta: 0,
    outbound: { tradeIds: [], gross: 0, sides: 0 },
    inbound:  { tradeIds: [], gross: 0, sides: 0 },
    boundaryGross: 0, boundaryFees: 0, boundaryNet: 0, roundingDelta: 0,
    crossingTradeIds: [],
    balanced: true, explained: true, warning: null,
  };
}

/** Rounds money to whole cents, so sums of floats cannot drift. */
function cents(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** "Paper account reset at 1:42 PM" — one line per reset in a session, oldest first. */
function resetLines(journal, sessionDate) {
  const j = normalise(journal, null);
  return j.resets
    .filter(r => r && r.sessionDate === sessionDate)
    .map((r) => {
      const when = r.at == null ? 'an unknown time'
        : new Date(Number(r.at)).toLocaleTimeString('en-US',
            { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
      const open = Number(r.openQtyAtReset) || 0;
      const tail = open === 0 ? ''
        : ` — ${Math.abs(open)} ${open > 0 ? 'long' : 'short'} ended by it`;
      return `Paper account reset at ${when} CT${tail}`;
    });
}

/** Empties the journal, keeping only which account it belongs to. Jim's "start over". */
function startFresh(journal) {
  const j = normalise(journal, null);
  return emptyJournal(j.account);
}

module.exports = {
  JOURNAL_VERSION, RESET_CODE, PAPER_BROKER, TRADE_ID_STRIDE,
  emptyJournal, normalise, observe, priceSession, priceAll, resetLines,
  sessionsInJournal, startFresh, signedQtyOf, refusedSides, currentSegment,
};
