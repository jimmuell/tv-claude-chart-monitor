'use strict';

// GYM-PNL-VIEW — the surface the P&L window reads period money through.
// Named *.electron.test.js because it drives a real SQLite store.

const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const { GymTradeStore } = require(path.join(__dirname, '../../dist/main/main/gym-trade-store.js'));
const { createPnlApi }  = require(path.join(__dirname, '../../dist/main/main/gym-pnl-api.js'));

const trade = (session, gross, fees, over) => ({
  id: 1, status: 'CLOSED', direction: 'long', sessionDate: session, crossesBoundary: false,
  openTime: `${session} 09:00:00`, closeTime: `${session} 09:30:00`,
  entryQty: 5, exitQty: 5, avgEntry: 7000, avgExit: 7010,
  contractSides: 10, gross, fees, net: Math.round((gross - fees) * 100) / 100,
  orderIds: [`${session}-${gross}-a`, `${session}-${gross}-b`], fillCount: 2,
  paperSegment: 0, endedByReset: false, ...over,
});

function wired() {
  const store = new GymTradeStore(fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pnl-api-')));
  const api = createPnlApi({ store: () => store, resets: () => [] });
  return { store, api };
}

test('one call hands the window every figure for a range', () => {
  const { store, api } = wired();
  store.save({ trades: [
    trade('2026-12-09', 1653.75, 186.44),
    trade('2026-12-10',  838.75, 214.76),
    trade('2026-12-11', 1768.75, 312.70),
  ] }, 'acct');

  const r = api.period('2026-12-09', '2026-12-11');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.grossPnl, 4261.25);
  assert.strictEqual(r.fees, 713.90);
  assert.strictEqual(r.netPnl, 3547.35);
  assert.strictEqual(r.startingBalance, 1000, 'the seeded opening balance');
  assert.strictEqual(r.endingBalance, 5261.25);
  assert.strictEqual(r.balanceBasis, 'gross');
  assert.strictEqual(r.days.length, 3);
  store.close();
});

test('a range the window asks for backwards is refused, not guessed at', () => {
  const { store, api } = wired();
  const r = api.period('2026-12-11', '2026-12-09');
  assert.strictEqual(r.ok, false);
  assert.ok(r.error);
  store.close();
});

test('Jim can set a segment balance and the next read uses it', () => {
  const { store, api } = wired();
  store.save({ trades: [trade('2026-12-11', 100, 5.9)] }, 'acct');
  assert.strictEqual(api.period('2026-12-11', '2026-12-11').startingBalance, 1000);

  assert.strictEqual(api.setBalance(0, 2500).ok, true);
  assert.strictEqual(api.period('2026-12-11', '2026-12-11').startingBalance, 2500);
  assert.strictEqual(api.balances()[0].source, 'jim');
  store.close();
});

test('a segment with no balance leaves the window with nulls and a sentence to show', () => {
  const { store, api } = wired();
  store.save({ trades: [trade('2026-12-11', 100, 5.9, { paperSegment: 1 })] }, 'acct');
  const r = api.period('2026-12-11', '2026-12-11');
  assert.strictEqual(r.startingBalance, null);
  assert.match(r.balanceNote, /enter the starting balance/i);
  assert.strictEqual(r.netPnl, 94.1, 'and the money it does know is still there');
  store.close();
});

test('a balance that is not an amount, or a segment that is not one, is refused', () => {
  const { store, api } = wired();
  assert.strictEqual(api.setBalance(0, 'x').ok, false);
  assert.strictEqual(api.setBalance(-1, 100).ok, false);
  assert.strictEqual(api.setBalance('two', 100).ok, false);
  assert.strictEqual(api.period('2026-12-11', '2026-12-11').startingBalance, 1000,
    'nothing was overwritten');
  store.close();
});

test('with no record open every call answers instead of throwing', () => {
  const api = createPnlApi({ store: () => null, resets: () => [] });
  assert.strictEqual(api.period('2026-12-09', '2026-12-11').ok, false);
  assert.deepStrictEqual(api.balances(), []);
  assert.strictEqual(api.setBalance(0, 100).ok, false);
});

test('the window is told which trading day it is, by the 17:00 rule', () => {
  const store = new GymTradeStore(fs.mkdtempSync(path.join(os.tmpdir(), 'gym-pnl-api-')));
  const clock = { ms: Date.parse('2026-12-11T20:00:00Z') };      // 14:00 CT Friday
  const api = createPnlApi({ store: () => store, resets: () => [], now: () => clock.ms });
  assert.strictEqual(api.today(), '2026-12-11');
  clock.ms = Date.parse('2026-12-11T23:30:00Z');                  // 17:30 CT — rolled
  assert.strictEqual(api.today(), '2026-12-12', 'the day turns at 17:00, not midnight');
  store.close();
});

test('the window gets the habit rows already worded, for one range', () => {
  const { store, api } = wired();
  store.save({ trades: [trade('2026-12-11', 100, 5.9)] }, 'acct');
  const key = store.all()[0].trade_key;
  store.replaceFlags([key], [{ trade_key: key, flag: 'EARLY_EXIT',
    rule_version: require(path.join(__dirname, '../../src/shared/gym-psych.js')).RULE_VERSION,
    rule: 'you closed by hand, then price ran 12.5 more points your way', measure: 12.5,
    cost_usd: 312.5 }]);

  const h = api.habits('2026-12-11', '2026-12-11');
  assert.strictEqual(h.rows.length, 1);
  assert.strictEqual(h.rows[0].label, 'Closed early — price kept going your way');
  assert.strictEqual(h.rows[0].costText, '$312.50');
  assert.strictEqual(h.totalCost, 312.5);
  assert.match(h.note, /Moved stops: not measured yet/);

  const behind = api.habitTrades('EARLY_EXIT', '2026-12-11', '2026-12-11');
  assert.strictEqual(behind.length, 1);
  assert.strictEqual(behind[0].cost_usd, 312.5);
  store.close();
});

test('a range with no flags gives no rows and still gives the note', () => {
  const { store, api } = wired();
  store.save({ trades: [trade('2026-12-11', 100, 5.9)] }, 'acct');
  const h = api.habits('2026-12-11', '2026-12-11');
  assert.deepStrictEqual(h.rows, []);
  assert.strictEqual(h.totalCost, 0);
  assert.match(h.note, /not measured yet/);
  store.close();
});

test('with no record open the habits answer instead of throwing', () => {
  const api = createPnlApi({ store: () => null, resets: () => [] });
  assert.deepStrictEqual(api.habits('2026-12-09', '2026-12-11').rows, []);
  assert.deepStrictEqual(api.habitTrades('EARLY_EXIT', '2026-12-09', '2026-12-11'), []);
});

// GYM-SHELL-COUNT: the panel's day line counts with this, and the Paper period tab counts
// the same rows — one source of truth, so the two screens cannot disagree.

test("one day's trade count is the same number the period report adds up", () => {
  const { store, api } = wired();
  store.save({ trades: [
    trade('2026-12-10', 100, 5.9, { orderIds: ['a1', 'a2'] }),
    trade('2026-12-11', 200, 5.9, { orderIds: ['b1', 'b2'] }),
    trade('2026-12-11', 300, 11.8, { orderIds: ['c1', 'c2'], entryQty: 10, exitQty: 10,
                                     contractSides: 20 }),
  ] }, 'acct');

  const day = api.dayTrades('2026-12-11');
  assert.strictEqual(day.sessionDate, '2026-12-11');
  assert.strictEqual(day.trades, 2, 'two trades, not the 30 contract-sides they carried');
  assert.strictEqual(day.trades, api.period('2026-12-11', '2026-12-11').tradeCount);
  assert.strictEqual(api.dayTrades('2026-12-12').trades, 0, 'a quiet day really is none');
  store.close();
});

test('a day that is not a date, or a record not open yet, reads as unknown not zero', () => {
  const { store, api } = wired();
  for (const bad of [null, undefined, '', 'yesterday', '2026-13-45x']) {
    assert.strictEqual(api.dayTrades(bad).trades, null, String(bad));
  }
  const closed = createPnlApi({ store: () => null, resets: () => [] });
  assert.strictEqual(closed.dayTrades('2026-12-11').trades, null);
  store.close();
});
