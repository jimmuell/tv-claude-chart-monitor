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

module.exports = { COLUMNS, tradeKey, isClosed, toRow, rowsFrom, round2 };
