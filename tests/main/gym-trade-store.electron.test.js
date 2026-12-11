'use strict';

// GYM-TRADE-STORE — the SQLite half. Named *.electron.test.js because better-sqlite3 is
// built against Electron's ABI and cannot be loaded by plain node (see CLAUDE.md).

const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const { GymTradeStore } = require(path.join(__dirname, '../../dist/main/main/gym-trade-store.js'));

/** A throwaway userData directory, so no test ever touches Jim's own database. */
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gym-trade-store-'));
}

/** A closed round trip shaped as paper-journal's priceAll emits one. */
function trade(over) {
  return {
    id: 1, status: 'CLOSED', direction: 'long', sessionDate: '2026-12-09',
    crossesBoundary: false,
    openTime: '2026-12-09 07:15:03', closeTime: '2026-12-09 07:46:02',
    entryQty: 5, exitQty: 5, avgEntry: 7246.5, avgExit: 7252.25,
    contractSides: 10, gross: 143.75, fees: 5.9, net: 137.85,
    orderIds: ['3914422717', '3914569439'], fillCount: 2,
    paperSegment: 0, endedByReset: false,
    ...over,
  };
}

test('the table is created on construction', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const row = store.database
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='gym_trades'").get();
  assert.ok(row, 'gym_trades must exist as soon as the store does');
  assert.strictEqual(store.count(), 0);
  store.close();
});

test('backfill stores every closed trade priceAll knows about', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const added = store.save({ trades: [
    trade({ orderIds: ['a1', 'a2'] }),
    trade({ orderIds: ['b1', 'b2'], closeTime: '2026-12-09 08:14:55', gross: 100, net: 94.1 }),
  ] }, '7151291');
  assert.strictEqual(added, 2);
  assert.strictEqual(store.count(), 2);
  const rows = store.all();
  assert.strictEqual(rows[0].side, 'long');
  assert.strictEqual(rows[0].contracts, 5);
  assert.strictEqual(rows[0].gross_pnl, 143.75);
  assert.strictEqual(rows[0].account, '7151291');
  assert.ok(rows[0].stored_at > 0);
  store.close();
});

test('running the backfill again adds nothing — the same trade is never stored twice', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const priced = { trades: [trade({ orderIds: ['a1', 'a2'] }), trade({ orderIds: ['b1', 'b2'] })] };
  assert.strictEqual(store.save(priced, 'acct'), 2);
  assert.strictEqual(store.save(priced, 'acct'), 0, 'the second run must add no rows');
  assert.strictEqual(store.save(priced, 'acct'), 0);
  assert.strictEqual(store.count(), 2);
  store.close();
});

test('it survives a restart: a new store over the same file keeps the rows', () => {
  const dir = tmpDir();
  const first = new GymTradeStore(dir);
  first.save({ trades: [trade({ orderIds: ['a1', 'a2'] })] }, 'acct');
  first.close();
  const second = new GymTradeStore(dir);
  assert.strictEqual(second.count(), 1, 'the record is permanent, not per-session');
  assert.strictEqual(second.save({ trades: [trade({ orderIds: ['a1', 'a2'] })] }, 'acct'), 0);
  second.close();
});

test('new fills add only the newly closed trades', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['a1', 'a2'] })] }, 'acct');
  // The journal is re-priced and now holds the old trade plus a new one.
  const added = store.save({ trades: [
    trade({ orderIds: ['a1', 'a2'] }),
    trade({ orderIds: ['c1', 'c2'], closeTime: '2026-12-09 09:00:00' }),
  ] }, 'acct');
  assert.strictEqual(added, 1);
  assert.strictEqual(store.count(), 2);
  store.close();
});

test('an open trade is never stored', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const added = store.save({ trades: [
    trade({ status: 'OPEN', closeTime: null, orderIds: ['o1'] }),
  ] }, 'acct');
  assert.strictEqual(added, 0);
  assert.strictEqual(store.count(), 0);
  // ...and is stored once it closes.
  store.save({ trades: [trade({ orderIds: ['o1', 'o2'] })] }, 'acct');
  assert.strictEqual(store.count(), 1);
  store.close();
});

test('a paper reset keeps every earlier row and adds the new segment beside it', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [
    trade({ paperSegment: 0, orderIds: ['x1', 'x2'] }),
    trade({ paperSegment: 0, orderIds: ['x3', 'x4'], closeTime: '2026-12-09 09:00:00' }),
  ] }, 'acct');
  assert.strictEqual(store.count(), 2);

  // After a reset the journal re-prices from segment 1, and TradingView restarts its own
  // numbering — so a new trade can arrive carrying ids the old segment already used.
  const added = store.save({ trades: [
    trade({ paperSegment: 1, orderIds: ['x1', 'x2'], gross: -50, net: -55.9 }),
  ] }, 'acct');
  assert.strictEqual(added, 1, 'the reset trade is new, not a duplicate');
  assert.strictEqual(store.count(), 3, 'and nothing from before the reset was lost');
  const segs = store.all().map(r => r.paper_segment).sort();
  assert.deepStrictEqual(segs, [0, 0, 1]);
  const survivors = store.all().filter(r => r.paper_segment === 0);
  assert.strictEqual(survivors.length, 2);
  assert.strictEqual(survivors[0].gross_pnl, 143.75, 'untouched by anything that came after');
  store.close();
});

test('per-session totals come back out of the table as they went in', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [
    trade({ orderIds: ['a1', 'a2'], sessionDate: '2026-12-09', gross: 143.75, fees: 5.9, net: 137.85 }),
    trade({ orderIds: ['b1', 'b2'], sessionDate: '2026-12-09', gross: 100, fees: 5.9, net: 94.1 }),
    trade({ orderIds: ['c1', 'c2'], sessionDate: '2026-12-10', gross: -25, fees: 5.9, net: -30.9 }),
  ] }, 'acct');
  const by = store.bySession();
  assert.deepStrictEqual(by.map(r => r.session_date), ['2026-12-09', '2026-12-10']);
  assert.strictEqual(by[0].trades, 2);
  assert.strictEqual(by[0].gross, 243.75);
  assert.strictEqual(by[1].gross, -25);
  store.close();
});

test('nothing to save is not an error', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  for (const bad of [null, undefined, {}, { trades: [] }]) {
    assert.strictEqual(store.save(bad, 'acct'), 0);
  }
  store.close();
});
