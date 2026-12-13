'use strict';

// GYM-REPORT-XLSX — the rows that go into the spreadsheet.
//
// Pure, so the shape of every sheet can be checked without writing a file. The one rule
// that matters most: a thing nobody measured is BLANK, never 0. A spreadsheet is read by
// sorting and summing, and a zero in a column of real numbers is a lie that averages.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const rep = require(path.join(__dirname, '../../src/shared/gym-report-rows.js'));
const pnl = require(path.join(__dirname, '../../src/shared/gym-pnl.js'));

const trade = (session, gross, fees, over) => ({
  trade_key: `${session}-${gross}`, session_date: session, side: 'long', contracts: 5,
  entry_time: `${session} 09:00:00`, exit_time: `${session} 09:30:00`,
  entry_price: 7000, exit_price: 7010,
  gross_pnl: gross, fees, net_pnl: Math.round((gross - fees) * 100) / 100,
  exit_type: 'target', exit_bracket: 1, setup_name: 'Trend pullback (1-min)',
  max_adverse_pts: 3, max_favorable_pts: 5, after_exit_favorable_pts: 0,
  max_adverse_dollars: 15, max_favorable_dollars: 25, after_exit_favorable_dollars: 0,
  ai_verdict: 'valid_long', ai_direction: 'long', ai_age_minutes: 1,
  minutes_since_open: 30, patterns: ['Bullish Engulfing@08:59'],
  ...over,
});

const THREE = [
  trade('2026-12-09', 1653.75, 186.44),
  trade('2026-12-10',  838.75, 214.76),
  trade('2026-12-11', 1768.75, 312.70),
];
const period = () => pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11',
  trades: THREE, openingBalances: { 0: 1000 } });

/** The value of a cell, whatever shape the writer wants it in. */
const val = (cell) => (cell === null || cell === undefined ? null
  : (typeof cell === 'object' ? cell.value ?? null : cell));

test('the workbook has the four sheets, in the order a reader wants them', () => {
  // GYM-FLAGS-VIEW added Habits as the fourth; the first three keep their order.
  const wb = rep.workbookOf(period(), THREE, { rows: [], totalCost: 0, note: '' });
  assert.deepStrictEqual(wb.sheets, ['Summary', 'By day', 'Trades', 'Habits']);
  assert.strictEqual(wb.data.length, 4);
});

test('By day has one row per trading day plus a header', () => {
  const p = period();
  const wb = rep.workbookOf(p, THREE);
  const days = wb.data[1];
  assert.strictEqual(days.length, p.days.length + 1, 'header plus every day in the range');
  assert.deepStrictEqual(days[0].map(val).slice(0, 3), ['Trading day', 'Trades', 'Contracts']);
  assert.strictEqual(val(days[1][0]), '2026-12-09');
});

test('Trades has one row per trade plus a header, newest trade last', () => {
  const wb = rep.workbookOf(period(), THREE);
  const rows = wb.data[2];
  assert.strictEqual(rows.length, THREE.length + 1);
  assert.strictEqual(val(rows[1][0]), '2026-12-09 09:00:00');
  assert.strictEqual(val(rows[3][0]), '2026-12-11 09:00:00');
});

test('the Summary totals equal the sum of the By day rows, to the cent', () => {
  // Two tables of the same money in one file is the classic way a report lies. They are
  // computed from one periodPnl, and this holds them against each other anyway.
  const wb = rep.workbookOf(period(), THREE);
  const summary = new Map(wb.data[0].map(r => [val(r[0]), val(r[1])]));
  const days = wb.data[1].slice(1);
  const col = (i) => days.reduce((n, r) => n + (Number(val(r[i])) || 0), 0);
  assert.strictEqual(Math.round(col(3) * 100) / 100, summary.get('Gross P&L'));
  assert.strictEqual(Math.round(col(4) * 100) / 100, summary.get('Fees'));
  assert.strictEqual(Math.round(col(5) * 100) / 100, summary.get('Net P&L'));
  assert.strictEqual(col(1), summary.get('Trades'));
});

test('the Summary carries the line that stops the balances reading as a mistake', () => {
  const wb = rep.workbookOf(period(), THREE);
  const text = wb.data[0].map(r => r.map(val).join(' ')).join('\n');
  assert.match(text, /Paper balance moves by gross P&L; fees are shown separately\./);
  assert.match(text, /Starting balance/);
  assert.match(text, /Ending balance/);
});

test('every periodPnl figure reaches the Summary', () => {
  const wb = rep.workbookOf(period(), THREE);
  const labels = wb.data[0].map(r => val(r[0]));
  for (const want of ['From', 'To', 'Starting balance', 'Ending balance', 'Gross P&L', 'Fees',
                      'Net P&L', 'Trades', 'Round trips', 'Contracts', 'Contract-sides',
                      'Largest win', 'Largest loss', 'Biggest drop from a peak',
                      'Blow-outs / resets']) {
    assert.ok(labels.includes(want), `Summary must carry "${want}"`);
  }
});

// ── Unknown is blank, never zero ──────────────────────────────────────

test('a trade nobody measured leaves those cells BLANK, not zero', () => {
  const bare = trade('2026-12-11', 100, 5.9, {
    exit_type: null, exit_bracket: null, setup_name: null,
    max_adverse_pts: null, max_favorable_pts: null, after_exit_favorable_pts: null,
    max_adverse_dollars: null, max_favorable_dollars: null, after_exit_favorable_dollars: null,
    ai_verdict: null, ai_age_minutes: null, minutes_since_open: null, patterns: null,
  });
  const wb = rep.workbookOf(pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [bare], openingBalances: { 0: 1000 } }), [bare]);
  const head = wb.data[2][0].map(val);
  const row = wb.data[2][1];
  for (const label of ['Max against (pts)', 'Max for ($)', 'After exit (pts)',
                       'AI read', 'Minutes since open', 'Setup', 'Exit type']) {
    const i = head.indexOf(label);
    assert.ok(i >= 0, `the sheet must have a "${label}" column`);
    assert.strictEqual(val(row[i]), null, `${label} must be blank, not 0 or "unknown"`);
  }
  // What IS known is still there.
  assert.strictEqual(val(row[head.indexOf('Net')]), 94.1);
});

test('a real zero is written as zero, because it is an answer', () => {
  const flat = trade('2026-12-11', 100, 5.9, { max_adverse_pts: 0, max_adverse_dollars: 0 });
  const wb = rep.workbookOf(pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [flat], openingBalances: { 0: 1000 } }), [flat]);
  const head = wb.data[2][0].map(val);
  assert.strictEqual(val(wb.data[2][1][head.indexOf('Max against (pts)')]), 0);
});

test('an unknown balance is blank on the Summary, never $0.00', () => {
  const t1 = trade('2026-12-11', 100, 5.9, { paper_segment: 1 });
  const wb = rep.workbookOf(pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [t1], openingBalances: { 0: 1000 } }), [t1]);
  const summary = new Map(wb.data[0].map(r => [val(r[0]), val(r[1])]));
  assert.strictEqual(summary.get('Starting balance'), null);
  assert.strictEqual(summary.get('Ending balance'), null);
});

// ── The cells are numbers, not text ───────────────────────────────────

test('money and counts are real numbers with a format, not strings', () => {
  const wb = rep.workbookOf(period(), THREE);
  const summary = wb.data[0];
  const gross = summary.find(r => val(r[0]) === 'Gross P&L');
  assert.strictEqual(typeof gross[1].value, 'number', 'a spreadsheet must be able to sum it');
  assert.strictEqual(gross[1].type, Number);
  assert.match(String(gross[1].format), /0\.00/);

  const day = wb.data[1][1];
  assert.strictEqual(typeof day[3].value, 'number');
  assert.strictEqual(day[3].type, Number);
});

test('every sheet starts with a bold header row that can be frozen', () => {
  const wb = rep.workbookOf(period(), THREE);
  for (const sheet of [wb.data[1], wb.data[2]]) {
    for (const cell of sheet[0]) assert.strictEqual(cell.fontWeight, 'bold');
  }
  assert.strictEqual(wb.stickyRowsCount, 1);
});

test('the file name says which period it holds and is safe on disk', () => {
  assert.strictEqual(rep.fileNameFor('2026-12-09', '2026-12-11'),
    'TradingGYM 2026-12-09_to_2026-12-11.xlsx');
});

test('a name already taken gets a suffix rather than overwriting a report', () => {
  const taken = new Set(['TradingGYM 2026-12-09_to_2026-12-11.xlsx',
                         'TradingGYM 2026-12-09_to_2026-12-11 (2).xlsx']);
  assert.strictEqual(rep.freeNameFor('2026-12-09', '2026-12-11', (n) => taken.has(n)),
    'TradingGYM 2026-12-09_to_2026-12-11 (3).xlsx');
  assert.strictEqual(rep.freeNameFor('2026-12-09', '2026-12-11', () => false),
    'TradingGYM 2026-12-09_to_2026-12-11.xlsx');
});
