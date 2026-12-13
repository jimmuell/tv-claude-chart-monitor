'use strict';

/**
 * The rows of the period spreadsheet (GYM-REPORT-XLSX).
 *
 * Pure: it builds cell data and nothing else — no file, no zip, no Electron. The writer
 * lives in `src/main/gym-report-xlsx.ts` and does nothing but hand these rows to the
 * library, which is what lets every sheet's shape be checked without writing a file.
 *
 * **Every number comes from `periodPnl()` or straight off a stored row.** Nothing is
 * recalculated here; a spreadsheet that totalled the days itself would be a second
 * calculation that can disagree with the screen.
 *
 * **Unknown is BLANK, never 0.** A spreadsheet is read by sorting and summing, and a zero
 * in a column of real measurements is a lie that averages. A genuine zero — price never
 * went against the trade — is still written as zero, because that is an answer.
 */

/** A money cell: a real number the spreadsheet can sum, shown to the cent. */
const MONEY = '#,##0.00';
/** A points cell — the same two decimals, without the thousands grouping. */
const POINTS = '0.00';

/** A cell nobody can fill in. Blank, so a reader never mistakes it for a measurement. */
function blank() { return { value: null }; }

/** A number cell, or blank when there is no number — `0` is a number, `null` is not. */
function num(value, format) {
  if (value === null || value === undefined || value === '') return blank();
  const n = Number(value);
  if (!Number.isFinite(n)) return blank();
  return { value: n, type: Number, format: format || MONEY };
}

/** A text cell, or blank when there is nothing to say. */
function text(value) {
  if (value === null || value === undefined || value === '') return blank();
  return { value: String(value), type: String };
}

/** A header cell — bold, so the frozen first row reads as a header. */
function head(label) { return { value: String(label), type: String, fontWeight: 'bold' }; }

/** "$425.70 · 2026-12-09 10:57 · short 10", or nothing when there was no such trade. */
function describeTrade(t) {
  if (!t) return null;
  const when = String(t.exitTime ?? '').slice(0, 16);
  return `${when} · ${t.side ?? '?'} ${t.contracts}`;
}

/**
 * Sheet 1 — every `periodPnl` figure, labelled in plain words, as label/value/note rows.
 */
function summaryRows(p) {
  const d = p.maxDrawdown || {};
  const rows = [
    [head('Period report'), head('Value'), head('Note')],
    [text('From'), text(p.from), blank()],
    [text('To'), text(p.to), blank()],
    [text('Trading days with trades'), num(p.tradedDays, '0'), text(`${p.days.length} days in the range`)],
    [blank(), blank(), blank()],
    [text('Starting balance'), num(p.startingBalance), text(p.balanceNote)],
    [text('Ending balance'), num(p.endingBalance), blank()],
    [text('Gross P&L'), num(p.grossPnl), blank()],
    [text('Fees'), num(p.fees), blank()],
    [text('Net P&L'), num(p.netPnl), blank()],
    [blank(), blank(), blank()],
    [text('Trades'), num(p.tradeCount, '0'), blank()],
    [text('Round trips'), num(p.roundTrips, '0'), blank()],
    [text('Contracts'), num(p.contracts, '0'), blank()],
    [text('Contract-sides'), num(p.contractSides, '0'), blank()],
    [blank(), blank(), blank()],
    [text('Largest win'), num(p.largestWin ? p.largestWin.netPnl : null),
      text(describeTrade(p.largestWin))],
    [text('Largest loss'), num(p.largestLoss ? p.largestLoss.netPnl : null),
      text(describeTrade(p.largestLoss))],
    [text('Biggest drop from a peak'), num(d.amount),
      text(d.amount > 0
        ? `${d.peak} at ${String(d.peakAt ?? '').slice(0, 16)} to ${d.trough} at ${String(d.troughAt ?? '').slice(0, 16)}`
        : 'it never gave anything back')],
    [text('Blow-outs / resets'), num(p.blowOuts, '0'), blank()],
  ];
  for (const r of p.resets || []) {
    rows.push([text('  reset'), num(r.balanceBefore),
      text(`${r.sessionDate}: fell to this, restarted at ${r.balanceAfter ?? 'unknown'}`)]);
  }
  rows.push([blank(), blank(), blank()]);
  // Chat's rule, in the file as well as on the screen: without it, start + net not equalling
  // end reads as a mistake rather than as how TradingView paper works.
  rows.push([text('Paper balance moves by gross P&L; fees are shown separately.'), blank(), blank()]);
  return rows;
}

/** Sheet 2 — one row per trading day in the range, quiet days included. */
function dayRows(p) {
  const rows = [[head('Trading day'), head('Trades'), head('Contracts'),
                 head('Gross'), head('Fees'), head('Net'), head('Resets')]];
  for (const d of p.days || []) {
    rows.push([
      text(d.sessionDate),
      num(d.tradeCount, '0'), num(d.contracts, '0'),
      num(d.grossPnl), num(d.fees), num(d.netPnl),
      d.resets ? num(d.resets, '0') : blank(),
    ]);
  }
  return rows;
}

/** The Trades sheet's columns, in order — one list, so headers and cells cannot drift. */
const TRADE_COLUMNS = [
  ['Entry time (CT)',    (t) => text(t.entry_time)],
  ['Exit time (CT)',     (t) => text(t.exit_time)],
  ['Side',               (t) => text(t.side)],
  ['Contracts',          (t) => num(t.contracts, '0')],
  ['Entry price',        (t) => num(t.entry_price, POINTS)],
  ['Exit price',         (t) => num(t.exit_price, POINTS)],
  ['Gross',              (t) => num(t.gross_pnl)],
  ['Fees',               (t) => num(t.fees)],
  ['Net',                (t) => num(t.net_pnl)],
  ['Exit type',          (t) => text(t.exit_type === 'unknown' ? null : t.exit_type)],
  ['Bracket',            (t) => (t.exit_bracket === null || t.exit_bracket === undefined
                                   ? blank() : text(t.exit_bracket ? 'yes' : 'no'))],
  ['Setup',              (t) => text(t.setup_name)],
  ['Max against (pts)',  (t) => num(t.max_adverse_pts, POINTS)],
  ['Max against ($)',    (t) => num(t.max_adverse_dollars)],
  ['Max for (pts)',      (t) => num(t.max_favorable_pts, POINTS)],
  ['Max for ($)',        (t) => num(t.max_favorable_dollars)],
  ['After exit (pts)',   (t) => num(t.after_exit_favorable_pts, POINTS)],
  ['After exit ($)',     (t) => num(t.after_exit_favorable_dollars)],
  ['AI read',            (t) => text(t.ai_verdict)],
  ['AI direction',       (t) => text(t.ai_direction)],
  ['AI age (min)',       (t) => num(t.ai_age_minutes, '0')],
  ['Minutes since open', (t) => num(t.minutes_since_open, '0')],
  ['Patterns before entry', (t) => text(Array.isArray(t.patterns) && t.patterns.length > 0
                                   ? t.patterns.join(', ') : null)],
  // GYM-FLAGS-VIEW: the habits flagged on this trade, in the same words as the Habits sheet.
  ['Habits flagged',     (t) => text(Array.isArray(t.habitLabels) && t.habitLabels.length > 0
                                   ? t.habitLabels.join('; ') : null)],
];

/** Sheet 3 — one row per trade, oldest first, with everything the record knows about it. */
function tradeRows(trades) {
  const rows = [TRADE_COLUMNS.map(([label]) => head(label))];
  const ordered = (Array.isArray(trades) ? trades : []).slice()
    .sort((a, b) => String(a.exit_time ?? '').localeCompare(String(b.exit_time ?? '')));
  for (const t of ordered) rows.push(TRADE_COLUMNS.map(([, cell]) => cell(t)));
  return rows;
}

/**
 * Sheet 4 — the costly habits for the period (GYM-FLAGS-VIEW). The rows come from
 * `gym-habits.js`, the same module the screen and the PDF use, so the three cannot disagree.
 */
function habitSheetRows(habits) {
  const rows = [[head('Habit'), head('Trades'), head('Total cost')]];
  for (const r of (habits && habits.rows) || []) {
    rows.push([text(r.label), num(r.trades, '0'), num(r.cost)]);
  }
  if (rows.length === 1) rows.push([text('No costly habits flagged in this period'), blank(), blank()]);
  rows.push([blank(), blank(), blank()]);
  rows.push([text((habits && habits.note) || ''), blank(), blank()]);
  return rows;
}

/** The whole workbook: four sheets and the frozen header the writer needs. */
function workbookOf(period, trades, habits) {
  return {
    sheets: ['Summary', 'By day', 'Trades', 'Habits'],
    data: [summaryRows(period), dayRows(period), tradeRows(trades), habitSheetRows(habits)],
    stickyRowsCount: 1,
  };
}

/** "TradingGYM 2026-12-09_to_2026-12-11.xlsx" — the period is in the name, not just inside. */
function fileNameFor(from, to) {
  return `TradingGYM ${from}_to_${to}.xlsx`;
}

/**
 * The same name, or "… (2).xlsx" if it is taken. **A report is never overwritten**: an
 * exported file is a record Jim may already have sent somewhere.
 */
function freeNameFor(from, to, taken) {
  const base = `TradingGYM ${from}_to_${to}`;
  let name = `${base}.xlsx`;
  for (let n = 2; taken(name) && n < 1000; n += 1) name = `${base} (${n}).xlsx`;
  return name;
}

module.exports = { summaryRows, dayRows, tradeRows, habitSheetRows, workbookOf,
                   fileNameFor, freeNameFor,
                   TRADE_COLUMNS, MONEY, POINTS };
