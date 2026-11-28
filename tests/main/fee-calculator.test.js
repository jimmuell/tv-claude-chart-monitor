'use strict';

// AMP fee model: $0.59 per contract PER SIDE, plus $2.50 for every contract AMP closes
// itself at the 15:55 CT cutoff. No daily fixed charges.
//
// The units are the whole point — the old model charged $1.24 per "trade" plus a phantom
// $4.64/day, and disagreed with AMP's statement on both counts. TVCM-49 then moved the
// rate: it was $0.60 on the 17-NOV-26 statement and $0.59 on the 23-NOV-26 one, component
// by component, and the $0.01 commission line had gone.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const fc = require(path.join(__dirname, '../../dist/main/main/fee-calculator'));
const {
  DEFAULT_FEE_CONFIG, AMP_SIDE_FEE_COMPONENTS, AMP_PER_CONTRACT_SIDE_FEE,
  SIDES_PER_ROUND_TRIP, dailyFixedFee, calculateFees, calculateNetPnl,
  contractSidesFromRoundTrips, roundTripFee, getBreakevenPoints,
} = fc;

const cents = (n) => Math.round(n * 100) / 100;

// ── The rate itself ───────────────────────────────────────────────────────
test('AMP per-side rate is its components summed', () => {
  const { exchange, clearing, cqg, nfa, commission } = AMP_SIDE_FEE_COMPONENTS;
  assert.deepStrictEqual(
    [exchange, clearing, cqg, nfa, commission],
    [0.35, 0.13, 0.10, 0.01, 0],
    'statement components changed'
  );
  assert.strictEqual(cents(AMP_PER_CONTRACT_SIDE_FEE), 0.59);
});

test('defaults are the AMP model: 0.59/side, no daily fixed charges', () => {
  assert.strictEqual(cents(DEFAULT_FEE_CONFIG.perContractSideFee), 0.59);
  assert.strictEqual(DEFAULT_FEE_CONFIG.liquidationDaily, 0);
  assert.strictEqual(DEFAULT_FEE_CONFIG.dataFeedMonthly, 0);
  assert.strictEqual(cents(dailyFixedFee(DEFAULT_FEE_CONFIG)), 0);
});

// ── The acceptance number from the prompt ─────────────────────────────────
test('666 contract-sides cost $392.94', () => {
  const fees = calculateFees(666, DEFAULT_FEE_CONFIG);
  assert.strictEqual(cents(fees.totalFees), 392.94);
  assert.strictEqual(cents(fees.variableFees), 392.94);
  assert.strictEqual(fees.contractCount, 666);
  assert.strictEqual(cents(fees.perContractRate), 0.59);
});

test('a 5-lot round trip is 10 sides and costs $5.90', () => {
  assert.strictEqual(SIDES_PER_ROUND_TRIP, 2);
  assert.strictEqual(contractSidesFromRoundTrips(1, 5), 10);
  assert.strictEqual(cents(roundTripFee(5, DEFAULT_FEE_CONFIG)), 5.90);
  assert.strictEqual(cents(roundTripFee(1, DEFAULT_FEE_CONFIG)), 1.18); // $1.18 round trip
});

test('round trips convert to sides at 1 contract each by default', () => {
  assert.strictEqual(contractSidesFromRoundTrips(333), 666);
  assert.strictEqual(contractSidesFromRoundTrips(0), 0);
});

// ── Daily fixed charges are reported but never charged ────────────────────
test('daily fixed fees are excluded from totalFees even when configured', () => {
  const cfg = { ...DEFAULT_FEE_CONFIG, liquidationDaily: 2.50, dataFeedMonthly: 45, tradingDaysPerMonth: 21 };
  const fees = calculateFees(10, cfg);
  assert.strictEqual(cents(fees.variableFees), 5.90);
  assert.strictEqual(cents(fees.totalFees), 5.90, 'daily fixed leaked into the total');
  assert.ok(fees.dailyFixed > 4.6 && fees.dailyFixed < 4.7, 'dailyFixed should still be reported');
});

test('dailyFixedFee does not divide by zero trading days', () => {
  const cfg = { ...DEFAULT_FEE_CONFIG, dataFeedMonthly: 45, tradingDaysPerMonth: 0 };
  assert.strictEqual(dailyFixedFee(cfg), 0);
});

// ── Net and breakeven ─────────────────────────────────────────────────────
test('net P&L subtracts only the variable fees', () => {
  const r = calculateNetPnl(1296.25, 666, DEFAULT_FEE_CONFIG);
  assert.strictEqual(cents(r.totalFees), 392.94);
  assert.strictEqual(cents(r.netPnl), 903.31);
});

test('breakeven points are MES dollars at $5/point, zero when green', () => {
  assert.strictEqual(getBreakevenPoints(50), 0);
  assert.strictEqual(getBreakevenPoints(0), 0);
  assert.strictEqual(getBreakevenPoints(-10), 2);
});

test('zero sides costs nothing', () => {
  assert.strictEqual(calculateFees(0, DEFAULT_FEE_CONFIG).totalFees, 0);
});

// ── The order-history engine must charge the same rate ────────────────────
test('order-history default rate has not drifted from the fee config', () => {
  const oh = require(path.join(__dirname, '../../src/shared/order-history.js'));
  assert.strictEqual(
    cents(oh.DEFAULT_PER_CONTRACT_SIDE_FEE),
    cents(DEFAULT_FEE_CONFIG.perContractSideFee),
    'src/shared/order-history.js and src/main/fee-calculator.ts disagree on the per-side rate'
  );
});

test('order-history uses the same MES point value', () => {
  const oh = require(path.join(__dirname, '../../src/shared/order-history.js'));
  assert.strictEqual(oh.MES_POINT_VALUE, 5.0);
  assert.strictEqual(getBreakevenPoints(-oh.MES_POINT_VALUE), 1);
});

// ── TVCM-49: AMP's rate fell to $0.59, and it bills a liquidation fee ─────
//
// TVCM-48 read the 23-NOV-26 statement component by component: exchange 0.35, clearing
// 0.13, CQG TRF 0.10, NFA 0.01 — $0.59, with the $0.01 commission line gone. Three
// independent days then reconciled to the cent at 0.59 and refused to at 0.60.

test('the liquidation fee is $2.50 per contract AMP closes itself', () => {
  assert.strictEqual(cents(DEFAULT_FEE_CONFIG.liquidationPerContract), 2.50);
});

// The three acceptance numbers from the prompt, each statement-proven or implied exactly.
test('2026-11-23: 91 sides and 1 liquidated contract cost $56.19', () => {
  const fees = calculateFees(91, DEFAULT_FEE_CONFIG, 1);
  assert.strictEqual(cents(fees.variableFees), 53.69);
  assert.strictEqual(cents(fees.liquidationFees), 2.50);
  assert.strictEqual(cents(fees.totalFees), 56.19);
});

test('2026-11-24: 342 sides and nothing liquidated cost $201.78', () => {
  const fees = calculateFees(342, DEFAULT_FEE_CONFIG, 0);
  assert.strictEqual(cents(fees.totalFees), 201.78);
  assert.strictEqual(cents(fees.liquidationFees), 0);
});

test('2026-11-20: 687 sides and 2 liquidated contracts cost $410.33', () => {
  const fees = calculateFees(687, DEFAULT_FEE_CONFIG, 2);
  assert.strictEqual(cents(fees.variableFees), 405.33);
  assert.strictEqual(cents(fees.liquidationFees), 5.00);
  assert.strictEqual(cents(fees.totalFees), 410.33);
});

test('the liquidation fee reaches the net, unlike the daily fixed charges', () => {
  const r = calculateNetPnl(-6085.00, 91, DEFAULT_FEE_CONFIG, 1);
  assert.strictEqual(cents(r.totalFees), 56.19);
  assert.strictEqual(cents(r.netPnl), -6141.19);
});

test('a missing or nonsense liquidation count charges nothing rather than NaN', () => {
  for (const bad of [undefined, null, -3, NaN, 'two']) {
    const fees = calculateFees(10, DEFAULT_FEE_CONFIG, bad);
    assert.strictEqual(cents(fees.totalFees), 5.90, String(bad));
  }
});

test('order-history charges the same liquidation rate as the fee config', () => {
  const oh = require(path.join(__dirname, '../../src/shared/order-history.js'));
  assert.strictEqual(
    cents(oh.DEFAULT_LIQUIDATION_PER_CONTRACT),
    cents(DEFAULT_FEE_CONFIG.liquidationPerContract),
    'src/shared/order-history.js and src/main/fee-calculator.ts disagree on the liquidation fee'
  );
});
