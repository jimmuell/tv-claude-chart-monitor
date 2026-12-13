'use strict';

/**
 * The page the period PDF is printed from (GYM-REPORT-PDF).
 *
 * Pure: it returns an HTML string and nothing else. Electron's own `printToPDF` puts it on
 * paper — no new dependency — which means everything worth testing (the numbers, the
 * wording, the "—" for unknown) is testable as text in milliseconds.
 *
 * **Light, because paper is white.** TVCM is a dark app; a dark report would come out of a
 * printer as a black rectangle. The app's theme tokens deliberately do not appear here.
 *
 * **Unknown shows "—", never 0** — the same rule as the spreadsheet, for the same reason: a
 * zero among real measurements is a lie that averages. A genuine zero still prints as zero.
 *
 * Every figure comes from `periodPnl()` and the stored rows. Nothing is recalculated.
 */

/** Text that can safely go in a page — a setup name Jim typed is text, never markup. */
function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** "$1,234.56", "-$12.34", or an em dash when nobody knows. A real 0 prints as $0.00. */
function money(n) {
  if (n === null || n === undefined || n === '' || !Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  const s = `$${Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  return v < 0 ? `-${s}` : s;
}

/** A plain count, or an em dash. Zero is a count. */
function count(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  return String(Number(n));
}

/** Whatever text there is, or an em dash — never an empty cell to be read as nothing. */
function orDash(text) {
  return text === null || text === undefined || text === '' ? '—' : esc(text);
}

/** "2026-12-11 14:46" — already Chicago, so nothing is converted. */
function when(stamp) {
  return String(stamp ?? '').slice(0, 16);
}

/** One label/value line of the summary block. */
function line(label, value, note) {
  return `<div class="row"><span class="k">${esc(label)}</span>`
    + `<span class="v">${value}</span>`
    + `<span class="n">${note ? esc(note) : ''}</span></div>`;
}

/** "2026-12-09 10:57 · short 10", or nothing when there was no such trade. */
function describe(t) {
  return t ? `${when(t.exitTime)} · ${t.side ?? '?'} ${t.contracts}` : 'none';
}

/** Page one: what the period was, what it made, and the two trades that defined it. */
function summaryBlock(p) {
  const d = p.maxDrawdown || {};
  const resets = (p.resets || []).map(r =>
    line('  reset', money(r.balanceBefore),
      `${r.sessionDate}: fell to this, restarted at ${money(r.balanceAfter)}`)).join('');
  return `
  <section class="summary">
    ${line('Starting balance', money(p.startingBalance), p.balanceNote || '')}
    ${line('Ending balance', money(p.endingBalance), '')}
    ${line('Gross P&L', money(p.grossPnl), '')}
    ${line('Fees', money(p.fees), '')}
    ${line('Net P&L', `<b>${money(p.netPnl)}</b>`, '')}
    <p class="basis">Paper balance moves by gross P&amp;L; fees are shown separately.</p>
    ${line('Trades', count(p.tradeCount), `${count(p.roundTrips)} round trips`)}
    ${line('Contracts', count(p.contracts), `${count(p.contractSides)} contract-sides`)}
    ${line('Trading days with trades', count(p.tradedDays), `${p.days.length} days in the range`)}
    ${line('Largest win', money(p.largestWin ? p.largestWin.netPnl : null), describe(p.largestWin))}
    ${line('Largest loss', money(p.largestLoss ? p.largestLoss.netPnl : null), describe(p.largestLoss))}
    ${line('Biggest drop from a peak', money(d.amount),
       d.amount > 0 ? `${money(d.peak)} at ${when(d.peakAt)} to ${money(d.trough)} at ${when(d.troughAt)}`
                    : 'it never gave anything back')}
    ${line('Blow-outs / resets', count(p.blowOuts), '')}
    ${resets}
  </section>`;
}

/**
 * The costly habits block on page one (GYM-FLAGS-VIEW). Rows from `gym-habits.js`, the same
 * module the screen and the spreadsheet use.
 */
function habitsBlock(habits) {
  const rows = (habits && habits.rows) || [];
  const lines = rows.length === 0
    ? '<div class="row"><span class="k">No costly habits flagged in this period</span>'
      + '<span class="v"></span><span class="n"></span></div>'
    : rows.map(r => `<div class="row"><span class="k">${esc(r.label)}</span>`
        + `<span class="v">${esc(r.costText)}</span>`
        + `<span class="n">${esc(r.tradesText)}</span></div>`).join('');
  return `
  <h2 class="tight">Costly habits</h2>
  <section class="summary">${lines}
    <p class="basis">${esc((habits && habits.note) || '')}</p>
  </section>`;
}

/** The by-day table — one row per trading day in the range, quiet days included. */
function dayTable(p) {
  const rows = (p.days || []).map(d => `
      <tr${d.traded ? '' : ' class="quiet"'}>
        <td>${esc(d.sessionDate)}${d.resets ? ` · reset ×${d.resets}` : ''}</td>
        <td class="r">${d.traded ? count(d.tradeCount) : '—'}</td>
        <td class="r">${d.traded ? count(d.contracts) : '—'}</td>
        <td class="r">${d.traded ? money(d.grossPnl) : '—'}</td>
        <td class="r">${d.traded ? money(d.fees) : '—'}</td>
        <td class="r">${d.traded ? money(d.netPnl) : '—'}</td>
      </tr>`).join('');
  // The prompt's layout: page one is the summary, the tables start on page two. It costs a
  // half-empty first page and buys a cover page someone can hand over on its own.
  return `
  <div class="pagebreak"></div>
  <h2>By trading day</h2>
  <table>
    <thead><tr><th>Trading day</th><th class="r">Trades</th><th class="r">Contracts</th>
      <th class="r">Gross</th><th class="r">Fees</th><th class="r">Net</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

/** Every trade in the period, oldest first, with how far it went against him and for him. */
function tradeTable(trades) {
  const ordered = (Array.isArray(trades) ? trades : []).slice()
    .sort((a, b) => String(a.exit_time ?? '').localeCompare(String(b.exit_time ?? '')));
  const rows = ordered.map(t => `
      <tr class="trade">
        <td>${esc(when(t.entry_time))}</td>
        <td>${esc(when(t.exit_time))}</td>
        <td>${orDash(t.side)}</td>
        <td class="r">${count(t.contracts)}</td>
        <td class="r">${t.entry_price ?? '—'}</td>
        <td class="r">${t.exit_price ?? '—'}</td>
        <td class="r ${Number(t.net_pnl) < 0 ? 'neg' : 'pos'}">${money(t.net_pnl)}</td>
        <td>${orDash(t.exit_type === 'unknown' ? null : t.exit_type)}</td>
        <td>${orDash(t.setup_name)}</td>
        <td class="r">${money(t.max_adverse_dollars)}</td>
        <td class="r">${money(t.max_favorable_dollars)}</td>
        <td class="r">${money(t.after_exit_favorable_dollars)}</td>
      </tr>`).join('');
  return `
  <h2>Trades</h2>
  <table>
    <thead><tr><th>Entry</th><th>Exit</th><th>Side</th><th class="r">Qty</th>
      <th class="r">In</th><th class="r">Out</th><th class="r">Net</th>
      <th>Exit type</th><th>Setup</th>
      <th class="r">Against</th><th class="r">For</th><th class="r">After exit</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

/** The whole printable page: title, summary, by-day table, trades table, footer. */
function periodReportHtml(period, trades, options) {
  const p = period || {};
  const generatedAt = (options && options.generatedAt) || '';
  const habits = (options && options.habits) || null;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>TradingGYM ${esc(p.from)} to ${esc(p.to)}</title>
<style>
  @page { size: Letter landscape; margin: 14mm 12mm 16mm; }
  html, body { background: #ffffff; color: #1a1a1a; }
  body { font: 11px/1.45 -apple-system, "Helvetica Neue", Arial, sans-serif; margin: 0; }
  h1 { font-size: 19px; margin: 0 0 2px; }
  h2 { font-size: 13px; margin: 18px 0 6px; page-break-after: avoid; }
  h2.tight { margin-top: 14px; }
  .sub { color: #555; font-size: 11px; margin: 0 0 14px; }
  .summary { border-top: 1px solid #333; padding-top: 8px; }
  .row { display: flex; gap: 10px; padding: 3px 0; border-bottom: 1px solid #e3e3e3; }
  .row .k { flex: 0 0 200px; color: #333; }
  .row .v { flex: 0 0 120px; text-align: right; font-variant-numeric: tabular-nums; }
  .row .n { flex: 1; color: #666; }
  .basis { margin: 8px 0 12px; color: #555; font-style: italic; }
  table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; break-inside: avoid; }
  th { text-align: left; font-size: 9px; text-transform: uppercase; letter-spacing: 0.4px;
       color: #444; border-bottom: 1px solid #333; padding: 4px 6px; }
  td { padding: 3px 6px; border-bottom: 1px solid #ececec; font-variant-numeric: tabular-nums; }
  td.r, th.r { text-align: right; }
  tr.quiet td { color: #999; }
  .neg { color: #b00020; }
  .pos { color: #0a6b3d; }
  .pagebreak { page-break-before: always; break-before: page; }
  .foot { margin-top: 16px; color: #666; font-size: 9px; }
</style></head>
<body>
  <h1>TradingGYM — Paper period ${esc(p.from)} to ${esc(p.to)}</h1>
  <p class="sub">Paper trading record · generated ${esc(generatedAt)} CT</p>
  ${summaryBlock(p)}
  ${habitsBlock(habits)}
  ${dayTable(p)}
  ${tradeTable(trades)}
  <p class="foot">Generated ${esc(generatedAt)} CT from TVCM's own trade record.
     Every figure comes from the same calculation as the Paper period screen.</p>
</body></html>`;
}

/** "TradingGYM 2026-12-09_to_2026-12-11.pdf" — the period is in the name. */
function pdfNameFor(from, to) {
  return `TradingGYM ${from}_to_${to}.pdf`;
}

/** The same name, or "… (2).pdf" if taken. A printed report is never overwritten. */
function freePdfNameFor(from, to, taken) {
  const base = `TradingGYM ${from}_to_${to}`;
  let name = `${base}.pdf`;
  for (let n = 2; taken(name) && n < 1000; n += 1) name = `${base} (${n}).pdf`;
  return name;
}

module.exports = { periodReportHtml, habitsBlock, pdfNameFor, freePdfNameFor,
                   esc, money, count };
