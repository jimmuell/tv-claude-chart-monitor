'use strict';

/**
 * The costly-habit totals for one period, in words (GYM-FLAGS-VIEW).
 *
 * **One module, three screens.** The Paper period tab, the spreadsheet's Habits sheet and
 * page one of the PDF all render these same rows. Three separate renderings of the same
 * totals would be three chances for them to disagree; this way they cannot.
 *
 * **Facts only.** The wording says what happened and what it cost — no motive, no feeling.
 * Jim settled on 13 December that psychology coaching is a later enhancement, and a test
 * bans the vocabulary outright.
 *
 * Every number comes from the stored flags in `gym_trade_flags`. Nothing is recalculated.
 *
 * Pure: no SQLite, no Electron.
 */

/** What each flag is called on screen and on paper. */
const LABELS = {
  EARLY_EXIT: 'Closed early — price kept going your way',
  CUT_THEN_REVERSED: 'Cut a loss that came back',
  QUICK_REENTRY: 'Quick re-entry after a loss',
  OVERSIZE: 'Larger size than usual',
};

/**
 * Moved stops cannot be measured: TVCM records the order a fill came from, never an order
 * modification, so a stop moved from -8 to -2 and a stop set at -2 are the same row. Shown
 * as a note rather than a row with a 0 beside it, which would read as "this never happened".
 */
const NOT_MEASURED_NOTE = 'Moved stops: not measured yet — TVCM does not record order changes';

/** A flag in plain words; one it has never heard of is made readable rather than dropped. */
function labelFor(flag) {
  if (LABELS[flag]) return LABELS[flag];
  const words = String(flag ?? '').toLowerCase().replace(/_/g, ' ').trim();
  return words === '' ? '' : words[0].toUpperCase() + words.slice(1);
}

/** A number, or 0 — a missing count is not a reason to render NaN. */
function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Two decimals, because a dollar cost is read to the cent. */
function round2(n) { return Math.round(num(n) * 100) / 100; }

/** "$3,800.00" — the same money wording the rest of the gym uses. */
function money(n) {
  const v = round2(n);
  const s = `$${Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  return v < 0 ? `-${s}` : s;
}

/** "1 trade", "14 trades". */
function tradesText(n) {
  return `${num(n)} trade${num(n) === 1 ? '' : 's'}`;
}

/**
 * One row per habit that happened in the period, costliest first.
 *
 * A habit that did not happen has no row at all — a zero beside a name reads as a judgement
 * that it never happens, which three days of record cannot support. A habit that happened
 * and cost nothing keeps its row, because it still happened.
 */
function habitRows(totals) {
  return (Array.isArray(totals) ? totals : [])
    .filter(t => t && t.flag)
    .map(t => ({
      flag: String(t.flag),
      label: labelFor(t.flag),
      trades: num(t.trades),
      tradesText: tradesText(t.trades),
      cost: round2(t.cost_usd ?? t.cost),
      costText: money(t.cost_usd ?? t.cost),
    }))
    .sort((a, b) => b.cost - a.cost || b.trades - a.trades);
}

/** What to say when nothing was flagged in the period. */
function emptyNote() {
  return 'No costly habits flagged in this period';
}

/** The rows' total cost, to the cent — the same number however it is displayed. */
function totalCost(rows) {
  return round2((Array.isArray(rows) ? rows : []).reduce((n, r) => n + num(r.cost), 0));
}

/** How many trades carry any flag in the period. Trades can carry more than one. */
function totalTrades(rows) {
  return (Array.isArray(rows) ? rows : []).reduce((n, r) => n + num(r.trades), 0);
}

module.exports = {
  LABELS, NOT_MEASURED_NOTE,
  labelFor, habitRows, emptyNote, totalCost, totalTrades, money, tradesText,
};
