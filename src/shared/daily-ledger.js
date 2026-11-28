'use strict';

/**
 * What each completed trading session was worth — written down once, and reconciled
 * against AMP's own cash movement the next morning.
 *
 * TVCM-48's finding in one sentence: TVCM priced 2026-11-20, 11-23 and 11-24 to AMP's
 * own realized gross **to the cent** and then threw all three away, because
 * `pnl-merge.js` hard-wires past days to the CSV export and the newest export ends
 * 11-13. The whole of that report was a reconciliation TVCM already had the numbers for
 * and discarded every five seconds.
 *
 * The alternative considered and rejected was raising the 500-row history window. That
 * buys days, not permanence: the history is already 1,651 rows and grows ~100-150 a day,
 * so 500 rows is about four sessions and even 2,000 would be two and a half weeks — all
 * of it re-read and re-priced every five seconds, and all of it lost eventually. It also
 * fixes nothing about the window's EDGE, which is the actual fault (TVCM-49 Task 2).
 *
 * So: at the roll, write the completed session down. Next morning, when AMP's opening
 * balance is recorded, compute `opening(next) − opening(day)` and compare.
 *
 * The rule that makes the ledger worth trusting is the **refusal**. A session is only
 * recorded as PRICED when the feed saw it from its FIRST row. Anything else is recorded
 * as "not priced", with the reason attached — which is what 11-19 deserved, and what
 * would have made that fault loud on the Friday instead of silent until the Wednesday.
 * A figure nobody can stand behind is not stored as though it were one.
 *
 * Pure: no Electron, no filesystem, no CDP, no clock of its own.
 */

/** What is known about a day. */
const STATUS = {
  /** TVCM priced it and AMP agrees to the cent. */
  OK:           'ok',
  /** TVCM priced it and AMP does not agree — the one case worth a person's attention. */
  DIFFERS:      'differs',
  /** TVCM could not see the whole session, so it has no figure and does not invent one. */
  NOT_PRICED:   'not-priced',
  /** TVCM priced it; AMP has not rolled the next morning's balance yet. */
  AWAITING_AMP: 'awaiting-amp',
  /** Nothing traded. A complete answer, not a gap. */
  NO_TRADING:   'no-trading',
};

/** Raised when TVCM's net and AMP's cash movement disagree by more than a rounding cent. */
const DIFFERS_CODE = 'TVCM-LEDGER-DIFFERS';

/**
 * How far the two may sit apart before it means something. Both sides round to cents and
 * a session is a sum of many of them, so a few cents is arithmetic. Five is Jim's figure.
 */
const DIFFERENCE_TOLERANCE = 0.05;

/** The reason a session on the edge of a cut-short history has no figure. */
const OUT_OF_WINDOW_REASON = "not priced — out of TradingView's window";

/** Rounds money to whole cents, so sums of floats cannot drift off the statement. */
function toCents(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** A number, or null for anything that is not one — never 0, which would be a claim. */
function money(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? toCents(n) : null;
}

/**
 * One ledger record for one session.
 *
 * `pricedFromFirstRow` is the caller's assertion that the source saw this session whole.
 * It is not inferred here, because only the reader knows where its window began.
 */
function entryFor(input) {
  const i = input || {};
  const session = i.session || null;
  const sessionDate = String(i.sessionDate || (session && session.sessionDate) || '');
  const base = {
    sessionDate,
    savedAt: i.savedAt == null ? null : Number(i.savedAt),
    source:  i.source || null,
    ampNet: null, ampFromSession: null, ampToSession: null, ampSpans: null,
    difference: null, code: null,
  };

  // Nothing traded. Complete, and worth saying so rather than leaving a hole that looks
  // like the same hole an unpriceable session leaves.
  if (!session || Number(session.contractSides || 0) === 0) {
    return {
      ...base, priced: true, status: STATUS.NO_TRADING, reason: null,
      grossPnl: 0, fees: 0, netPnl: 0, contractSides: 0,
      liquidatedContracts: 0, liquidationFee: 0,
      openPositionAtEnd: 0, tradeCount: 0,
    };
  }

  if (!i.pricedFromFirstRow) {
    return {
      ...base, priced: false, status: STATUS.NOT_PRICED,
      reason: i.reason || OUT_OF_WINDOW_REASON,
      // Deliberately null, not the figure the source offered. Storing a fragment as a
      // total is exactly how 11-19 went out ~$465 light with no warning.
      grossPnl: null, fees: null, netPnl: null, contractSides: null,
      liquidatedContracts: null, liquidationFee: null,
      openPositionAtEnd: null, tradeCount: null,
    };
  }

  return {
    ...base, priced: true, status: STATUS.AWAITING_AMP, reason: null,
    grossPnl:            money(session.grossPnl),
    fees:                money(session.fees),
    netPnl:              money(session.netPnl),
    contractSides:       Number(session.contractSides) || 0,
    liquidatedContracts: Number(session.liquidatedContracts) || 0,
    liquidationFee:      money(session.liquidationFee) || 0,
    openPositionAtEnd:   Number(session.openPositionAtEnd) || 0,
    tradeCount:          Number(session.tradeCount) || 0,
  };
}

/**
 * AMP's own net for a session: the next morning's opening balance less this one's.
 *
 * The next KNOWN opening is used, not the next calendar session, because weekends have no
 * entry and a missed morning leaves none either. When the two are more than one session
 * apart the figure covers every session between them, so the span is reported — a figure
 * that silently covered two days would read as one day being wrong by the other.
 */
function ampNetFor(openings, sessionDate) {
  const all = openings && typeof openings === 'object' ? openings : {};
  const known = Object.keys(all)
    .filter(d => money(all[d]) !== null)
    .sort();
  const from = money(all[sessionDate]);
  if (from === null) {
    return { ampNet: null, fromSession: sessionDate, toSession: null, spans: null,
             spansOneSession: false,
             reason: `no opening balance is recorded for ${sessionDate}` };
  }
  const next = known.find(d => d > sessionDate);
  if (!next) {
    return { ampNet: null, fromSession: sessionDate, toSession: null, spans: null,
             spansOneSession: false,
             reason: `no opening balance after ${sessionDate} — AMP has not rolled it yet` };
  }
  // Every session date that shares this one cash movement, this one included.
  const spans = [sessionDate, next];
  return {
    ampNet: toCents(money(all[next]) - from),
    fromSession: sessionDate,
    toSession: next,
    spans,
    spansOneSession: isNextSession(sessionDate, next),
    reason: null,
  };
}

/**
 * True when two session dates are adjacent as far as AMP is concerned — nothing but
 * weekend between them. A Friday session and the following Monday's are adjacent;
 * a Monday and a Wednesday are not, and a figure spanning them covers Tuesday too.
 */
function isNextSession(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return false;
  const days = Math.round((b - a) / 86_400_000);
  if (days === 1) return true;
  // Saturday and Sunday sessions do not exist, so a gap over a weekend still adjacent.
  const weekday = new Date(a).getUTCDay();     // 5 = Friday session date
  return days <= 3 && weekday === 5;
}

/** Adds AMP's own figure to an entry and decides whether the two agree. */
function reconcile(entry, amp) {
  const e = { ...(entry || {}) };
  const a = amp || {};
  e.ampNet         = money(a.ampNet);
  e.ampFromSession = a.fromSession || e.sessionDate || null;
  e.ampToSession   = a.toSession || null;
  e.ampSpans       = a.spans || null;

  // A day TVCM could not price has nothing to compare, so there is nothing to disagree
  // about. Flagging it would teach Jim that the flag means "a day is missing" rather
  // than "a day is wrong", and then the one that matters gets ignored.
  if (!e.priced) {
    e.difference = null;
    e.code = null;
    e.status = STATUS.NOT_PRICED;
    return e;
  }
  if (e.ampNet === null) {
    e.difference = null;
    e.code = null;
    e.status = STATUS.AWAITING_AMP;
    e.reason = e.reason || a.reason || null;
    return e;
  }
  e.difference = toCents(Number(e.netPnl) - e.ampNet);
  const agrees = Math.abs(e.difference) <= DIFFERENCE_TOLERANCE;
  e.status = agrees ? STATUS.OK : STATUS.DIFFERS;
  e.code   = agrees ? null : DIFFERS_CODE;
  return e;
}

/**
 * The same check when ONE cash movement covers several sessions — which is what a missed
 * morning leaves behind. AMP moved its balance once across 11-22 and 11-23; comparing
 * either day against that figure alone would show a difference that is only the other day.
 */
function reconcileSpan(entries, amp) {
  const rows = (entries || []).filter(Boolean);
  const a = amp || {};
  const ampNet = money(a.ampNet);
  const allPriced = rows.length > 0 && rows.every(r => r.priced);
  if (!allPriced || ampNet === null) {
    return { sessionDates: rows.map(r => r.sessionDate), tvcmNet: null, ampNet,
             difference: null, status: allPriced ? STATUS.AWAITING_AMP : STATUS.NOT_PRICED,
             code: null };
  }
  const tvcmNet = toCents(rows.reduce((n, r) => n + Number(r.netPnl || 0), 0));
  const difference = toCents(tvcmNet - ampNet);
  const agrees = Math.abs(difference) <= DIFFERENCE_TOLERANCE;
  return {
    sessionDates: rows.map(r => r.sessionDate),
    tvcmNet, ampNet, difference,
    status: agrees ? STATUS.OK : STATUS.DIFFERS,
    code:   agrees ? null : DIFFERS_CODE,
  };
}

/**
 * The Past-days list: the ledger for every day it holds, the export for the rest.
 *
 * The ledger wins where it has a day — including when its answer is "I could not price
 * this", because the ledger is the only thing that knows the window was cut. The export
 * still owns every day the ledger lacks, which is every day before the ledger existed.
 */
function mergeDayList(ledgerEntries, exportList) {
  const byDate = new Map();
  for (const row of (exportList || []).filter(Boolean)) {
    byDate.set(row.sessionDate, { ...row, ampNet: null, ledgerDifference: null,
                                  ledgerStatus: null, ledgerNote: null, ledgerSource: 'csv' });
  }
  for (const e of (ledgerEntries || []).filter(Boolean)) {
    byDate.set(e.sessionDate, {
      sessionDate:       e.sessionDate,
      netPnl:            e.priced ? e.netPnl : null,
      grossPnl:          e.priced ? e.grossPnl : null,
      fees:              e.priced ? e.fees : null,
      contractSides:     e.priced ? (e.contractSides || 0) : null,
      tradeCount:        e.priced ? (e.tradeCount || 0) : null,
      openPositionAtEnd: e.priced ? (e.openPositionAtEnd || 0) : null,
      ampNet:            e.ampNet == null ? null : e.ampNet,
      ledgerDifference:  e.difference == null ? null : e.difference,
      ledgerStatus:      e.status,
      ledgerNote:        entryText(e),
      ledgerSource:      e.source || 'ledger',
    });
  }
  return Array.from(byDate.values()).sort((a, b) => (a.sessionDate < b.sessionDate ? 1 : -1));
}

/** One plain-English line about a day, for the window, the log and the report. */
function entryText(entry) {
  const e = entry || {};
  const amount = (n) => (Number(n) < 0 ? '-' : '+') + '$' + Math.abs(Number(n)).toFixed(2);
  switch (e.status) {
    case STATUS.OK:
      return `${amount(e.netPnl)} — matches AMP to the cent`;
    case STATUS.DIFFERS:
      return `${amount(e.netPnl)} but AMP says ${amount(e.ampNet)} — out by ${amount(e.difference)}`;
    case STATUS.NOT_PRICED:
      return e.reason || OUT_OF_WINDOW_REASON;
    case STATUS.AWAITING_AMP:
      return `${e.netPnl == null ? '' : amount(e.netPnl) + ' — '}waiting for AMP to roll its balance`;
    case STATUS.NO_TRADING:
      return 'no trading — the market did not trade this session';
    default:
      return '';
  }
}

module.exports = {
  STATUS, DIFFERS_CODE, DIFFERENCE_TOLERANCE, OUT_OF_WINDOW_REASON,
  entryFor, ampNetFor, isNextSession, reconcile, reconcileSpan, mergeDayList, entryText,
};
