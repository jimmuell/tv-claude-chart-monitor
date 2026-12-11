'use strict';

/**
 * Turning a priced paper round trip into the permanent record TradingGYM reads from.
 *
 * Today TVCM keeps nothing per trade: `paper-journal.js priceAll()` re-prices the whole
 * journal on every read and the round trips exist only for as long as that call. Every
 * TradingGYM feature after this one — setup tags, candle snapshots, reports, the
 * ready-for-live scorecard — needs one durable row per closed trade to hang off.
 *
 * TVCM-68 settled that `priceAll` is the right source: its round trips reconciled
 * one-to-one with TradingView's own balance history across 64 closes, matching on
 * direction, size, average entry, average exit and realized P&L to the cent. So this does
 * not re-derive anything. It selects, keys and flattens.
 *
 * Three rules decide whether the record can be trusted:
 *
 *   1. **Only CLOSED trades.** An open position has no exit and no realized result; a row
 *      written for one would have to be rewritten later, and a record that changes is not
 *      a record.
 *   2. **The key comes from the trade, not from a counter.** `priceAll` numbers its trades
 *      1..n on every call, so an id would renumber the moment a fill arrives or a reset
 *      happens. The key is built from the order ids the fills carry, which TradingView
 *      assigns and never reuses.
 *   3. **A reset starts a new segment, it does not erase one.** The paper segment is part
 *      of the key, so trades from before a reset keep their rows and nothing from after
 *      can collide with them.
 *
 * Pure: no SQLite, no Electron, no I/O. The store does the writing.
 */

/** The fields a stored row carries, in the order the table declares them. */
const COLUMNS = [
  'trade_key', 'account', 'paper_segment', 'session_date', 'side', 'contracts',
  'entry_time', 'entry_price', 'exit_time', 'exit_price',
  'gross_pnl', 'fees', 'net_pnl', 'crosses_boundary', 'ended_by_reset', 'fill_count',
];

/** Two decimals, so a price or a dollar figure stores the way it was priced. */
function round2(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

/**
 * The key that identifies one closed trade for ever.
 *
 * Built from TradingView's own order ids where they exist — it assigns them and does not
 * reuse them — and from the trade's own shape when they do not, so a journal without
 * order ids still gets a stable key rather than none.
 */
function tradeKey(trade, account, segment) {
  const t = trade || {};
  const seg = segment === null || segment === undefined ? (t.paperSegment ?? 0) : segment;
  const head = `${account || ''}|${seg}`;
  const ids = Array.isArray(t.orderIds) ? t.orderIds.filter(Boolean).map(String) : [];
  if (ids.length > 0) return `${head}|${ids.join('-')}`;
  return `${head}|${t.openTime || ''}|${t.closeTime || ''}|${t.direction || ''}` +
         `|${t.exitQty || 0}|${round2(t.avgEntry)}|${round2(t.avgExit)}`;
}

/** Whether this round trip is finished, and so may be written down. */
function isClosed(trade) {
  return !!trade && trade.status === 'CLOSED' && !!trade.closeTime;
}

/** One priced round trip flattened into the row the table stores. */
function toRow(trade, account, segment) {
  const t = trade || {};
  const seg = segment === null || segment === undefined ? (t.paperSegment ?? 0) : segment;
  return {
    trade_key:        tradeKey(t, account, seg),
    account:          account === null || account === undefined ? '' : String(account),
    paper_segment:    Number(seg) || 0,
    session_date:     t.sessionDate || null,
    side:             t.direction || null,
    contracts:        Number(t.exitQty) || 0,
    entry_time:       t.openTime || null,
    entry_price:      round2(t.avgEntry),
    exit_time:        t.closeTime || null,
    exit_price:       round2(t.avgExit),
    gross_pnl:        round2(t.gross),
    fees:             round2(t.fees),
    net_pnl:          round2(t.net),
    crosses_boundary: t.crossesBoundary ? 1 : 0,
    ended_by_reset:   t.endedByReset ? 1 : 0,
    fill_count:       Number(t.fillCount) || 0,
  };
}

/**
 * Every closed round trip in a `priceAll` result, as rows ready to store.
 *
 * Open trades are dropped, and duplicate keys inside one call are collapsed — the same
 * trade cannot be written twice even before the table's own uniqueness is consulted.
 */
function rowsFrom(priced, account) {
  const trades = (priced && Array.isArray(priced.trades)) ? priced.trades : [];
  const seen = new Set();
  const rows = [];
  for (const t of trades) {
    if (!isClosed(t)) continue;
    const row = toRow(t, account, t.paperSegment);
    if (seen.has(row.trade_key)) continue;
    seen.add(row.trade_key);
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// GYM-EXIT-TYPE — how the trade ended
// ---------------------------------------------------------------------------

/**
 * The four answers, and they are the only four. "unknown" is a real answer and is used
 * whenever the closing order cannot be found: GYM-EXIT-PROBE measured that 78 of 158
 * executions were already past TradingView's 100-order window, and a guess dressed as a
 * label is worse than an honest blank.
 */
const EXIT_TYPES = ['by_hand', 'stop', 'target', 'unknown'];

/** Where a label's evidence came from. */
const EXIT_SOURCES = ['journal', 'live_window', 'none'];

/**
 * How a trade ended, from the ORDER TYPE of its closing execution.
 *
 * Market means Jim pressed the button himself; Stop and StopLimit mean the stop did it;
 * Limit means price reached his target. `parentType === 2` says the order was attached to
 * the position — a bracket leg — which is recorded beside the type rather than folded into
 * it, because "target" and "bracket target" are the same outcome reached two ways.
 */
function classifyExit(fields, source) {
  const f = fields || {};
  const type = typeof f.orderType === 'number' ? f.orderType : null;
  // With the order in hand, an absent parentType means it was NOT attached to the
  // position — a real "not a bracket", not an absence of knowledge. Null is reserved for
  // the case where the order itself could not be found.
  const bracket = f.parentType === 2 ? 1 : 0;
  let exitType = 'unknown';
  if (type === 2) exitType = 'by_hand';
  else if (type === 3 || type === 4) exitType = 'stop';
  else if (type === 1) exitType = 'target';
  return {
    exit_type: exitType,
    exit_order_type: type,
    exit_bracket: exitType === 'unknown' ? null : bracket,
    exit_source: exitType === 'unknown' ? 'none' : (source || 'journal'),
  };
}

/** The order that closed the trade — always the last one it touched (measured 87 of 87). */
function closingOrderId(trade) {
  const ids = trade && Array.isArray(trade.orderIds) ? trade.orderIds.filter(Boolean) : [];
  return ids.length ? String(ids[ids.length - 1]) : null;
}

/**
 * orderId -> the order fields GYM-EXIT-CAPTURE stored on the fill, built from a paper
 * journal. Only fills that actually carry a type are indexed, so a fill written before
 * the capture existed does not masquerade as an answer.
 */
function orderFieldsFromJournal(journal) {
  const index = {};
  const fills = journal && Array.isArray(journal.fills) ? journal.fills : [];
  for (const f of fills) {
    const e = f && f.execution;
    if (!e || e.orderId === null || e.orderId === undefined) continue;
    if (typeof e.orderType !== 'number') continue;
    index[String(e.orderId)] = {
      orderType: e.orderType,
      parentType: typeof e.parentType === 'number' ? e.parentType : null,
    };
  }
  return index;
}

/**
 * The label for one trade, preferring what was stored on the fill and falling back to what
 * TradingView can still see. Returns `unknown` rather than guessing when neither answers.
 */
function exitFor(trade, journalIndex, liveIndex) {
  const id = closingOrderId(trade);
  const stored = id && journalIndex ? journalIndex[id] : null;
  if (stored) return classifyExit(stored, 'journal');
  const live = id && liveIndex ? liveIndex[id] : null;
  if (live) return classifyExit(live, 'live_window');
  // NOTHING was consulted, so nothing is known yet — and "unknown" is a conclusion, not a
  // shrug. Returning null leaves the row unlabelled so a later pass can still answer it.
  //
  // This is not hypothetical: on 2026-12-11 the startup backfill ran before the live feed
  // had made its first read, both indexes were empty, and all 87 rows were written
  // "unknown". Because a label is never revised, that froze every one of them wrong.
  // A trade is only unknown once a live window has been looked at and did not hold it.
  if (!id || !hasEntries(liveIndex)) return null;
  return classifyExit(null);
}

/** Whether an index was actually supplied with something in it. */
function hasEntries(index) {
  return !!index && typeof index === 'object' && Object.keys(index).length > 0;
}

module.exports = {
  COLUMNS, tradeKey, isClosed, toRow, rowsFrom, round2,
  EXIT_TYPES, EXIT_SOURCES, classifyExit, closingOrderId, orderFieldsFromJournal, exitFor, hasEntries,
};
