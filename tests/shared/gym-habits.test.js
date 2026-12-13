'use strict';

// GYM-FLAGS-VIEW — the costly-habit totals, in words, for one period.
//
// One module produces these rows for all three places Jim looks: the Paper period tab, the
// spreadsheet and the PDF. That is deliberate — three renderings of the same totals is three
// chances for them to disagree, and the acceptance for this task is that they cannot.
//
// Facts only. No motive, no emotional wording: Jim settled on 13 December that psychology
// coaching is a later enhancement.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const habits = require(path.join(__dirname, '../../src/shared/gym-habits.js'));
const psych  = require(path.join(__dirname, '../../src/shared/gym-psych.js'));

const totals = [
  { flag: 'EARLY_EXIT', trades: 14, cost_usd: 3800 },
  { flag: 'QUICK_REENTRY', trades: 22, cost_usd: 1212.13 },
  { flag: 'CUT_THEN_REVERSED', trades: 5, cost_usd: 373.25 },
];

test('every flag has wording, and it is the wording Jim agreed to', () => {
  assert.strictEqual(habits.labelFor('EARLY_EXIT'), 'Closed early — price kept going your way');
  assert.strictEqual(habits.labelFor('CUT_THEN_REVERSED'), 'Cut a loss that came back');
  assert.strictEqual(habits.labelFor('QUICK_REENTRY'), 'Quick re-entry after a loss');
  assert.strictEqual(habits.labelFor('OVERSIZE'), 'Larger size than usual');
  for (const f of psych.FLAGS) assert.ok(habits.labelFor(f), `${f} has no wording`);
});

test('no wording anywhere suggests a motive or a feeling', () => {
  const words = psych.FLAGS.map(f => habits.labelFor(f)).join(' ')
    + ' ' + habits.NOT_MEASURED_NOTE;
  for (const banned of ['revenge', 'tilt', 'greedy', 'greed', 'fear', 'afraid', 'panic',
                        'emotional', 'discipline', 'should', 'mistake', 'bad']) {
    assert.ok(!new RegExp(`\\b${banned}`, 'i').test(words), `"${banned}" in: ${words}`);
  }
});

test('the rows carry the count and the cost, biggest cost first', () => {
  const rows = habits.habitRows(totals);
  assert.deepStrictEqual(rows.map(r => r.flag),
    ['EARLY_EXIT', 'QUICK_REENTRY', 'CUT_THEN_REVERSED']);
  assert.strictEqual(rows[0].label, 'Closed early — price kept going your way');
  assert.strictEqual(rows[0].trades, 14);
  assert.strictEqual(rows[0].cost, 3800);
  assert.strictEqual(rows[0].costText, '$3,800.00');
});

test('a flag with nothing in the period is left out, not shown as a zero', () => {
  const rows = habits.habitRows(totals);
  assert.ok(!rows.some(r => r.flag === 'OVERSIZE'), 'no row for a habit that did not happen');
});

test('an empty period gives no rows and says so, rather than four zeros', () => {
  const r = habits.habitRows([]);
  assert.deepStrictEqual(r, []);
  assert.match(habits.emptyNote(), /no .*habit|nothing/i);
});

test('the total is the sum of the rows, to the cent', () => {
  const rows = habits.habitRows(totals);
  assert.strictEqual(habits.totalCost(rows), 5385.38);
  assert.strictEqual(habits.totalCost(rows),
    Math.round(totals.reduce((n, t) => n + t.cost_usd, 0) * 100) / 100);
  assert.strictEqual(habits.totalTrades(rows), 41);
});

test('moved stops are reported as not measured, not as zero', () => {
  assert.match(habits.NOT_MEASURED_NOTE, /moved stops/i);
  assert.match(habits.NOT_MEASURED_NOTE, /not measured/i);
  assert.ok(!habits.habitRows(totals).some(r => /moved/i.test(r.label)),
    'it is a note, never a row with a 0 beside it');
});

test('a flag the module has never heard of still gets a row, readable', () => {
  // A new rule added later must not vanish from the screen because nobody added wording.
  const rows = habits.habitRows([{ flag: 'SOME_NEW_RULE', trades: 2, cost_usd: 10 }]);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].label, 'Some new rule');
  assert.ok(!/_/.test(rows[0].label));
});

test('rows that cost nothing are kept — the habit still happened', () => {
  const rows = habits.habitRows([{ flag: 'QUICK_REENTRY', trades: 3, cost_usd: 0 }]);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].cost, 0);
  assert.strictEqual(rows[0].costText, '$0.00');
});

test('junk in the totals is skipped rather than rendered as NaN', () => {
  const rows = habits.habitRows([{ flag: null, trades: 1, cost_usd: 5 },
                                 { flag: 'EARLY_EXIT', trades: null, cost_usd: null }]);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].trades, 0);
  assert.strictEqual(rows[0].cost, 0);
  for (const r of rows) assert.ok(!/NaN|null|undefined/.test(`${r.label}${r.costText}`));
});

test('one trade reads as one trade', () => {
  const rows = habits.habitRows([{ flag: 'OVERSIZE', trades: 1, cost_usd: 12 }]);
  assert.strictEqual(rows[0].tradesText, '1 trade');
  assert.strictEqual(habits.habitRows(totals)[0].tradesText, '14 trades');
});

// ── The three places Jim looks must agree ─────────────────────────────

const rep  = require(path.join(__dirname, '../../src/shared/gym-report-rows.js'));
const pnl  = require(path.join(__dirname, '../../src/shared/gym-pnl.js'));
const url  = require('url');

const block = () => {
  const rows = habits.habitRows(totals);
  return { rows, totalCost: habits.totalCost(rows), note: habits.NOT_MEASURED_NOTE };
};
const val = (cell) => (cell === null || cell === undefined ? null
  : (typeof cell === 'object' ? cell.value ?? null : cell));

test('the spreadsheet Habits sheet carries the same rows and totals as the block', () => {
  const sheet = rep.habitSheetRows(block());
  assert.deepStrictEqual(sheet[0].map(val), ['Habit', 'Trades', 'Total cost']);
  const body = sheet.slice(1).filter(r => val(r[0]) && val(r[1]) !== null);
  assert.strictEqual(body.length, block().rows.length);
  assert.strictEqual(val(body[0][0]), 'Closed early — price kept going your way');
  assert.strictEqual(val(body[0][1]), 14);
  assert.strictEqual(val(body[0][2]), 3800);
  const summed = body.reduce((n, r) => n + Number(val(r[2])), 0);
  assert.strictEqual(Math.round(summed * 100) / 100, block().totalCost);
});

test('the workbook has a Habits sheet, after the three it already had', () => {
  const p = pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11', trades: [],
    openingBalances: { 0: 1000 } });
  const wb = rep.workbookOf(p, [], block());
  assert.deepStrictEqual(wb.sheets, ['Summary', 'By day', 'Trades', 'Habits']);
  assert.strictEqual(wb.data.length, 4);
});

test('the Trades sheet has a habits column, blank when a trade has none', () => {
  const p = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11', trades: [],
    openingBalances: { 0: 1000 } });
  const trade = (over) => ({ trade_key: 'k', session_date: '2026-12-11', side: 'long',
    contracts: 5, entry_time: '2026-12-11 09:00:00', exit_time: '2026-12-11 09:30:00',
    gross_pnl: 100, fees: 5.9, net_pnl: 94.1, ...over });
  const wb = rep.workbookOf(p, [trade({ habitLabels: ['Closed early — price kept going your way'] }),
    trade({ trade_key: 'k2', exit_time: '2026-12-11 10:00:00' })], block());
  const head = wb.data[2][0].map(val);
  const i = head.indexOf('Habits flagged');
  assert.ok(i >= 0, 'the Trades sheet must have a habits column');
  assert.match(String(val(wb.data[2][1][i])), /Closed early/);
  assert.strictEqual(val(wb.data[2][2][i]), null, 'no habits means blank, never "none"');
});

test('the PDF block carries the same rows and totals as the screen block', async () => {
  const html = require(path.join(__dirname, '../../src/shared/gym-report-html.js'));
  const out = html.habitsBlock(block());
  for (const r of block().rows) {
    assert.ok(out.includes(r.label.replace(/&/g, '&amp;')), `missing: ${r.label}`);
    assert.ok(out.includes(r.costText), `missing cost: ${r.costText}`);
    assert.ok(out.includes(r.tradesText), `missing count: ${r.tradesText}`);
  }
  assert.match(out, /Costly habits/);
  assert.match(out, /Moved stops/);
});

test('an empty period says the same thing in the sheet and on the page', async () => {
  const html = require(path.join(__dirname, '../../src/shared/gym-report-html.js'));
  const none = { rows: [], totalCost: 0, note: habits.NOT_MEASURED_NOTE };
  const sheet = rep.habitSheetRows(none).map(r => r.map(val).join(' ')).join('\n');
  assert.match(sheet, /No costly habits flagged in this period/);
  assert.match(html.habitsBlock(none), /No costly habits flagged in this period/);
  // and neither invents a row of zeros
  assert.ok(!/\$0\.00/.test(html.habitsBlock(none)));
});

test('every cost in the spreadsheet is a real number, not text', () => {
  const sheet = rep.habitSheetRows(block());
  const body = sheet.slice(1).filter(r => val(r[1]) !== null);
  for (const r of body) {
    assert.strictEqual(typeof r[2].value, 'number', 'a spreadsheet must be able to sum it');
    assert.strictEqual(r[2].type, Number);
  }
});
