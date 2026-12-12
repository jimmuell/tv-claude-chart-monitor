'use strict';

// GYM-REPORT-PDF — the page the PDF is printed from.
//
// Tested as HTML rather than as a PDF: the numbers, the wording and the "—" for unknown are
// all decided here, and a PDF is only this page put on paper. Printed on white, so the page
// is light even though the app is dark.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const html = require(path.join(__dirname, '../../src/shared/gym-report-html.js'));
const pnl  = require(path.join(__dirname, '../../src/shared/gym-pnl.js'));

const trade = (session, gross, fees, over) => ({
  trade_key: `${session}-${gross}`, session_date: session, side: 'long', contracts: 5,
  entry_time: `${session} 09:00:00`, exit_time: `${session} 09:30:00`,
  entry_price: 7000, exit_price: 7010,
  gross_pnl: gross, fees, net_pnl: Math.round((gross - fees) * 100) / 100,
  exit_type: 'target', setup_name: 'Trend pullback (1-min)',
  max_adverse_dollars: 15, max_favorable_dollars: 25, after_exit_favorable_dollars: 0,
  ...over,
});

const THREE = [
  trade('2026-12-09', 1653.75, 186.44),
  trade('2026-12-10',  838.75, 214.76),
  trade('2026-12-11', 1768.75, 312.70),
];
const period = () => pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11',
  trades: THREE, openingBalances: { 0: 1000 } });
const page = (p, t) => html.periodReportHtml(p ?? period(), t ?? THREE,
  { generatedAt: '2026-12-12 12:45:00' });

test('the page says what it is and which period it covers', () => {
  const h = page();
  assert.match(h, /TradingGYM/);
  assert.match(h, /Paper period/i);
  assert.match(h, /2026-12-09/);
  assert.match(h, /2026-12-11/);
  assert.match(h, /<!DOCTYPE html>/i);
});

test('every money figure on the page is the one periodPnl computed', () => {
  const p = period();
  const h = page(p);
  for (const want of ['$1,000.00', '$5,261.25', '$4,261.25', '$713.90', '$3,547.35']) {
    assert.ok(h.includes(want), `the page must show ${want}`);
  }
  // A real $0.00 is allowed and tested below; what must not appear is a null read as zero.
  assert.ok(!/Starting balance[\s\S]{0,120}\$0\.00/.test(h), 'no balance invented as zero');
});

test('the counts and the extremes are on page one', () => {
  const h = page();
  assert.match(h, /Trades<\/span><span class="v">3<\/span>/);
  assert.match(h, /Contracts<\/span><span class="v">15<\/span>/);
  assert.match(h, /Largest win/);
  assert.match(h, /Largest loss/);
  assert.match(h, /Biggest drop from a peak/);
  assert.match(h, /Blow-outs/);
});

test('the line that stops the balances reading as a mistake is printed', () => {
  assert.match(page(), /Paper balance moves by gross P&amp;L; fees are shown separately\./);
});

test('a by-day row exists for every trading day, and a trade row for every trade', () => {
  const p = period();
  const h = page(p);
  for (const d of p.days) assert.ok(h.includes(d.sessionDate), `${d.sessionDate} must appear`);
  const rows = (h.match(/<tr class="trade">/g) || []).length;
  assert.strictEqual(rows, THREE.length);
});

test('the footer carries when it was generated, for page numbers to sit beside', () => {
  assert.match(page(), /2026-12-12 12:45:00/);
});

// ── Unknown shows a dash, never a zero ────────────────────────────────

test('a trade nobody measured shows "—", never 0', () => {
  const bare = trade('2026-12-11', 100, 5.9, {
    exit_type: null, setup_name: null,
    max_adverse_dollars: null, max_favorable_dollars: null, after_exit_favorable_dollars: null,
  });
  const h = page(pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [bare], openingBalances: { 0: 1000 } }), [bare]);
  const row = /<tr class="trade">([\s\S]*?)<\/tr>/.exec(h)[1];
  const cells = row.match(/<td[^>]*>([\s\S]*?)<\/td>/g).map(c => c.replace(/<[^>]*>/g, '').trim());
  assert.strictEqual(cells.filter(c => c === '—').length, 5,
    'exit type, setup, and all three excursion columns');
  assert.ok(!cells.includes('$0.00'), 'an unmeasured excursion must not read as zero');
  assert.ok(cells.some(c => c.includes('94.10')), 'what IS known is still printed');
});

test('a real zero is printed as a zero, because it is an answer', () => {
  const flat = trade('2026-12-11', 100, 5.9, { after_exit_favorable_dollars: 0 });
  const h = page(pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [flat], openingBalances: { 0: 1000 } }), [flat]);
  const row = /<tr class="trade">([\s\S]*?)<\/tr>/.exec(h)[1];
  assert.ok(row.includes('$0.00'), 'price going nowhere after the exit is a measurement');
});

test('an unknown balance prints a dash, not $0.00', () => {
  const t1 = trade('2026-12-11', 100, 5.9, { paper_segment: 1 });
  const h = page(pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [t1], openingBalances: { 0: 1000 } }), [t1]);
  assert.match(h, /Starting balance[\s\S]{0,120}—/);
  assert.match(h, /enter the starting balance/i);
});

// ── Printed on paper ──────────────────────────────────────────────────

test('the page is light, so it is readable on white paper', () => {
  const h = page();
  assert.match(h, /@page/, 'it must set a page size and margins for printing');
  assert.ok(!/#1e222d|#262b3d/.test(h), "the app's dark theme must not reach the paper");
  assert.match(h, /color:\s*#(1|2|3)/i, 'dark text');
});

test('the tables start on page two, leaving page one as the summary', () => {
  const h = page();
  assert.match(h, /<div class="pagebreak"><\/div>\s*<h2>By trading day<\/h2>/);
  assert.match(h, /\.pagebreak[\s\S]{0,80}page-break-before:\s*always/);
});

test('the tables break across pages without losing their headers', () => {
  const h = page();
  assert.match(h, /thead[\s\S]{0,200}display:\s*table-header-group/);
  assert.match(h, /page-break-inside:\s*avoid|break-inside:\s*avoid/);
});

test('anything Jim typed is escaped, so a setup name cannot break the page', () => {
  const nasty = trade('2026-12-11', 100, 5.9, { setup_name: '<script>x</script> & "co"' });
  const h = page(pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [nasty], openingBalances: { 0: 1000 } }), [nasty]);
  assert.ok(!h.includes('<script>x</script>'), 'a setup name is text, never markup');
  assert.ok(h.includes('&lt;script&gt;'));
  assert.ok(h.includes('&amp;'));
});

test('the file name says which period it holds', () => {
  assert.strictEqual(html.pdfNameFor('2026-12-09', '2026-12-11'),
    'TradingGYM 2026-12-09_to_2026-12-11.pdf');
});
