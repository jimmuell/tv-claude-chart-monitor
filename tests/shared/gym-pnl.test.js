'use strict';

// GYM-PNL-CALC — the money for any period: a day, a week, a month, a custom range.
//
// Two things make this harder than adding a column up. Ranges are TRADING days
// (17:00-17:00 CT), so a trade at 21:30 on Wednesday belongs to Thursday; and a paper reset
// moves the balance without being P&L, so balances cannot be chained across one by
// arithmetic. Both are places where a plausible wrong answer is easy to produce.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const pnl = require(path.join(__dirname, '../../src/shared/gym-pnl.js'));

/** One stored round trip, as gym_trades holds it. */
const t = (sessionDate, net, over) => ({
  trade_key: `${sessionDate}-${net}-${Math.random()}`,
  session_date: sessionDate, side: 'long', contracts: 5,
  entry_time: `${sessionDate} 09:00:00`, exit_time: `${sessionDate} 09:30:00`,
  gross_pnl: net + 5.9, fees: 5.9, net_pnl: net, ended_by_reset: 0, ...over,
});

// ── The shape of an answer ────────────────────────────────────────────

test('one day totals the money, the contracts and the round trips', () => {
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11', trades: [
    t('2026-12-11', 100), t('2026-12-11', -40, { side: 'short', contracts: 10 }),
  ] });
  assert.strictEqual(r.tradeCount, 2);
  assert.strictEqual(r.roundTrips, 2);
  assert.strictEqual(r.contracts, 15);
  assert.strictEqual(r.contractSides, 30, 'a round trip of 5 is ten contract-sides');
  assert.strictEqual(r.netPnl, 60);
  assert.strictEqual(r.fees, 11.8);
  assert.strictEqual(r.grossPnl, 71.8);
  assert.strictEqual(r.days.length, 1);
});

test('a trade is counted in the session it closed in, never the calendar day', () => {
  // 21:34 on the 10th is already the 11th's trading session. The range is 11th only.
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11', trades: [
    t('2026-12-11', 250, { exit_time: '2026-12-10 21:34:53' }),
    t('2026-12-10', 999, { exit_time: '2026-12-10 10:36:50' }),
  ] });
  assert.strictEqual(r.tradeCount, 1);
  assert.strictEqual(r.netPnl, 250, 'the 10th-session trade is outside the range');
});

test('a week spanning a weekend lists every trading day, traded or not', () => {
  const r = pnl.periodPnl({ from: '2026-12-07', to: '2026-12-13', trades: [
    t('2026-12-09', 100), t('2026-12-11', 50),
  ] });
  assert.strictEqual(r.days.length, 7, 'every day in the range gets a row');
  assert.deepStrictEqual(r.days.map(d => d.sessionDate),
    ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10',
     '2026-12-11', '2026-12-12', '2026-12-13']);
  const quiet = r.days.filter(d => !d.traded);
  assert.strictEqual(quiet.length, 5, 'the untraded days are marked, not dropped');
  for (const d of quiet) assert.strictEqual(d.netPnl, 0, 'and contribute nothing');
  assert.strictEqual(r.tradedDays, 2);
  assert.strictEqual(r.netPnl, 150);
});

test('an empty range answers with zeros and no trades, not with nulls', () => {
  const r = pnl.periodPnl({ from: '2026-12-06', to: '2026-12-07', trades: [] });
  assert.strictEqual(r.tradeCount, 0);
  assert.strictEqual(r.netPnl, 0);
  assert.strictEqual(r.grossPnl, 0);
  assert.strictEqual(r.tradedDays, 0);
  assert.strictEqual(r.largestWin, null, 'there is no largest win, which is not zero');
  assert.strictEqual(r.largestLoss, null);
  assert.strictEqual(r.maxDrawdown.amount, 0);
  assert.strictEqual(r.days.length, 2);
});

// ── Largest win and loss ──────────────────────────────────────────────

test('the largest win and loss are named trades, not bare numbers', () => {
  const r = pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11', trades: [
    t('2026-12-09', 120), t('2026-12-10', -155.9, { side: 'short' }), t('2026-12-11', 400),
    t('2026-12-11', -20),
  ] });
  assert.strictEqual(r.largestWin.netPnl, 400);
  assert.strictEqual(r.largestWin.sessionDate, '2026-12-11');
  assert.strictEqual(r.largestLoss.netPnl, -155.9);
  assert.strictEqual(r.largestLoss.side, 'short');
});

test('an all-losing range still has a largest win of null, not the least bad loss', () => {
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11', trades: [
    t('2026-12-11', -10), t('2026-12-11', -90),
  ] });
  assert.strictEqual(r.largestWin, null);
  assert.strictEqual(r.largestLoss.netPnl, -90);
});

// ── Drawdown ──────────────────────────────────────────────────────────

test('the drawdown is the biggest peak-to-trough drop, not the worst trade', () => {
  // +100, +200 (peak 300), then -50, -120, -30 (trough 100): the drop is 200.
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11', trades: [
    t('2026-12-11', 100, { exit_time: '2026-12-11 09:00:00' }),
    t('2026-12-11', 200, { exit_time: '2026-12-11 10:00:00' }),
    t('2026-12-11', -50, { exit_time: '2026-12-11 11:00:00' }),
    t('2026-12-11', -120, { exit_time: '2026-12-11 12:00:00' }),
    t('2026-12-11', -30, { exit_time: '2026-12-11 13:00:00' }),
  ] });
  assert.strictEqual(r.maxDrawdown.amount, 200, 'the run of losses, not the single -120');
  assert.strictEqual(r.maxDrawdown.peakAt, '2026-12-11 10:00:00');
  assert.strictEqual(r.maxDrawdown.troughAt, '2026-12-11 13:00:00');
});

test('a drawdown is measured in trade order across the whole range', () => {
  const r = pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11', trades: [
    t('2026-12-09', 500, { exit_time: '2026-12-09 10:00:00' }),
    t('2026-12-10', -300, { exit_time: '2026-12-10 10:00:00' }),
    t('2026-12-11', -100, { exit_time: '2026-12-11 10:00:00' }),
    t('2026-12-11', 50, { exit_time: '2026-12-11 11:00:00' }),
  ] });
  assert.strictEqual(r.maxDrawdown.amount, 400, 'it does not restart each day');
  assert.strictEqual(r.netPnl, 150);
});

test('a range that only ever goes up has no drawdown', () => {
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11', trades: [
    t('2026-12-11', 10, { exit_time: '2026-12-11 09:00:00' }),
    t('2026-12-11', 20, { exit_time: '2026-12-11 10:00:00' }),
  ] });
  assert.strictEqual(r.maxDrawdown.amount, 0);
});

// ── Balances and resets ───────────────────────────────────────────────

test('a range starts at the segment opening balance plus the gross made before it', () => {
  // The real shape: segment 0 opened at $1,000 and nothing traded before 12-09, so the
  // 3-day range starts at exactly $1,000 and ends $4,261.25 higher. Prompt 83 worked that
  // $1,000 back from TradingView's own closing balance, which is why it is the seed.
  const trades = [
    t('2026-12-09', 1467.31, { gross_pnl: 1653.75, fees: 186.44 }),
    t('2026-12-10',  623.99, { gross_pnl:  838.75, fees: 214.76 }),
    t('2026-12-11', 1456.05, { gross_pnl: 1768.75, fees: 312.70 }),
  ];
  const r = pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11', trades,
    openingBalances: { 0: 1000 } });
  assert.strictEqual(r.startingBalance, 1000);
  assert.strictEqual(r.endingBalance, 5261.25);
  assert.strictEqual(r.grossPnl, 4261.25);
  assert.strictEqual(r.netPnl, 3547.35);
  assert.strictEqual(r.balanceBasis, 'gross');
  assert.strictEqual(r.balanceNote, null);
});

test('a later range starts where the earlier trading left the balance', () => {
  const trades = [
    t('2026-12-09', 1467.31, { gross_pnl: 1653.75, fees: 186.44 }),
    t('2026-12-10',  623.99, { gross_pnl:  838.75, fees: 214.76 }),
    t('2026-12-11', 1456.05, { gross_pnl: 1768.75, fees: 312.70 }),
  ];
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11', trades,
    openingBalances: { 0: 1000 } });
  assert.strictEqual(r.startingBalance, 3492.50,
    "TradingView's own opening balance for that session");
  assert.strictEqual(r.endingBalance, 5261.25);
});

test('a segment with no opening balance gives null balances and asks for one', () => {
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [t('2026-12-11', 100, { paper_segment: 1 })],
    openingBalances: { 0: 1000 } });
  assert.strictEqual(r.startingBalance, null);
  assert.strictEqual(r.endingBalance, null);
  assert.match(r.balanceNote, /enter the starting balance/i);
  assert.strictEqual(r.netPnl, 100, 'the money it does know is still reported');
});

test('a range crossing a reset uses each side own segment opening balance', () => {
  const trades = [
    t('2026-12-10', -800, { gross_pnl: -794.1, paper_segment: 0 }),
    t('2026-12-11', 100, { gross_pnl: 105.9, paper_segment: 1 }),
  ];
  const r = pnl.periodPnl({ from: '2026-12-10', to: '2026-12-11', trades,
    openingBalances: { 0: 1000, 1: 5000 },
    resets: [{ at: 1, sessionDate: '2026-12-10', balanceBefore: 205.9, balanceAfter: 5000 }] });
  assert.strictEqual(r.startingBalance, 1000, 'where segment 0 stood at the range start');
  assert.strictEqual(r.endingBalance, 5105.90, 'segment 1 opened at 5,000 and made 105.90');
  assert.strictEqual(r.blowOuts, 1);
  assert.strictEqual(r.balanceNote, null, 'a reset no longer makes the balance unknowable');
});

test('the starting balance is worked back using GROSS, because that is what moves it', () => {
  // TradingView's paper account charges no commission, so its balance moves by GROSS P&L.
  // TVCM's fees are what the same trading would have cost for real; subtracting them would
  // produce a starting balance that never existed. Checked against the real 11 December
  // export: it opened the session at 3,492.50 and closed at 5,261.25, a gross move of
  // 1,768.75, while the net after TVCM's $0.59/side was 1,456.05.
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [t('2026-12-11', 1456.05, { gross_pnl: 1768.75, fees: 312.70 })],
    endBalance: { sessionDate: '2026-12-11', balance: 5261.25 } });
  assert.strictEqual(r.endingBalance, 5261.25);
  assert.strictEqual(r.startingBalance, 3492.50, "TradingView's own opening balance");
  assert.strictEqual(r.balanceBasis, 'gross');
  assert.strictEqual(r.netPnl, 1456.05, 'and the net is still reported beside it');
  assert.strictEqual(r.balanceNote, null);
});

test('with no balance to start from, both balances are null and it says why', () => {
  const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [t('2026-12-11', 100)] });
  assert.strictEqual(r.endingBalance, null);
  assert.strictEqual(r.startingBalance, null);
  assert.match(r.balanceNote, /no balance/i);
  assert.strictEqual(r.netPnl, 100, 'the money it DOES know is still reported');
});

test('a balance of null is no balance — not a balance of zero', () => {
  // The paper journal's lastBalance is null until TradingView reports one, and Number(null)
  // is 0, which is finite. The live check caught this reporting an ending balance of $0.00
  // and a starting balance of minus the whole range's profit, both stated as fact. The same
  // trap cost prompt 73 a day's snapshots and prompt 77 an excursion.
  for (const bad of [null, undefined, '', 'x', NaN]) {
    const r = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
      trades: [t('2026-12-11', 100)],
      endBalance: { sessionDate: '2026-12-11', balance: bad } });
    assert.strictEqual(r.endingBalance, null, JSON.stringify(bad));
    assert.strictEqual(r.startingBalance, null, JSON.stringify(bad));
    assert.match(r.balanceNote, /no balance/i);
  }
  // A real zero balance IS a balance — a blown account reads as zero and must say so.
  const broke = pnl.periodPnl({ from: '2026-12-11', to: '2026-12-11',
    trades: [t('2026-12-11', -100)],
    endBalance: { sessionDate: '2026-12-11', balance: 0 } });
  assert.strictEqual(broke.endingBalance, 0);
  assert.strictEqual(broke.startingBalance, 94.1, 'gross (-94.10), not net (-100)');
});

test('a balance from a different day cannot end this range', () => {
  const r = pnl.periodPnl({ from: '2026-12-09', to: '2026-12-09',
    trades: [t('2026-12-09', 100)],
    endBalance: { sessionDate: '2026-12-11', balance: 5261.25 } });
  assert.strictEqual(r.endingBalance, null);
  assert.match(r.balanceNote, /2026-12-11/, 'it names the day the balance belongs to');
});

test('a reset inside the range is reported with the balance it hit, never hidden', () => {
  const r = pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11',
    trades: [t('2026-12-10', -800)],
    resets: [{ at: 1, sessionDate: '2026-12-10', balanceBefore: 42.5, balanceAfter: 5000,
               lostFillCount: 6, openQtyAtReset: -10 },
             { at: 2, sessionDate: '2026-12-08', balanceBefore: 10, balanceAfter: 5000 }] });
  assert.strictEqual(r.resets.length, 1, 'only the one inside the range');
  assert.strictEqual(r.resets[0].balanceBefore, 42.5);
  assert.strictEqual(r.resets[0].balanceAfter, 5000);
  assert.strictEqual(r.blowOuts, 1);
  assert.strictEqual(r.days.find(d => d.sessionDate === '2026-12-10').resets, 1);
});

test('balances are NOT chained across a reset by arithmetic', () => {
  // A reset moves the balance without being P&L. Subtracting the range's net from the end
  // would produce a confident, wrong starting balance.
  const r = pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11',
    trades: [t('2026-12-10', -800), t('2026-12-11', 100)],
    resets: [{ at: 1, sessionDate: '2026-12-10', balanceBefore: 42.5, balanceAfter: 5000 }],
    endBalance: { sessionDate: '2026-12-11', balance: 5100 } });
  assert.strictEqual(r.endingBalance, 5100, 'the end is still known — it was measured');
  assert.strictEqual(r.startingBalance, null);
  assert.match(r.balanceNote, /reset/i);
});

test('the money either side of a reset is kept apart as segments, not merged', () => {
  const r = pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11',
    trades: [t('2026-12-10', -800, { paper_segment: 0 }),
             t('2026-12-10', 60, { paper_segment: 1 }),
             t('2026-12-11', 100, { paper_segment: 1 })],
    resets: [{ at: 1, sessionDate: '2026-12-10', balanceBefore: 42.5, balanceAfter: 5000 }] });
  assert.strictEqual(r.netPnl, -640, 'the total still totals everything');
  assert.strictEqual(r.segments.length, 2);
  assert.strictEqual(r.segments[0].netPnl, -800);
  assert.strictEqual(r.segments[1].netPnl, 160);
  assert.strictEqual(r.segments[0].tradeCount, 1);
  assert.strictEqual(r.segments[1].tradeCount, 2);
});

test('a reset with no balance recorded is still reported, with nulls and a note', () => {
  const r = pnl.periodPnl({ from: '2026-12-10', to: '2026-12-10', trades: [],
    resets: [{ at: 1, sessionDate: '2026-12-10', balanceBefore: null, balanceAfter: null }] });
  assert.strictEqual(r.blowOuts, 1);
  assert.strictEqual(r.resets[0].balanceBefore, null);
  assert.match(r.resets[0].note, /balance/i);
});

// ── Refusals ──────────────────────────────────────────────────────────

test('a range the wrong way round, or unreadable, is refused rather than guessed', () => {
  for (const bad of [{ from: '2026-12-11', to: '2026-12-09' }, { from: 'x', to: '2026-12-11' },
                     { from: null, to: null }]) {
    const r = pnl.periodPnl({ ...bad, trades: [] });
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
    assert.ok(r.error, 'and it says what was wrong');
  }
  assert.strictEqual(pnl.periodPnl({ from: '2026-12-09', to: '2026-12-11', trades: [] }).ok, true);
});
