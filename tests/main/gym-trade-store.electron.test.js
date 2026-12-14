'use strict';

// GYM-TRADE-STORE — the SQLite half. Named *.electron.test.js because better-sqlite3 is
// built against Electron's ABI and cannot be loaded by plain node (see CLAUDE.md).

const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const { GymTradeStore, EXIT_COLUMNS, EXCURSION_COLUMNS } = require(path.join(__dirname, '../../dist/main/main/gym-trade-store.js'));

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

// ── GYM-EXIT-TYPE: the label, and the migration that must not lose rows ──

test('the exit columns are added to a table that already has rows, losing none', () => {
  const dir = tmpDir();
  // A store from before GYM-EXIT-TYPE: write rows, then drop the columns to simulate it.
  const first = new GymTradeStore(dir);
  first.save({ trades: [trade({ orderIds: ['a1', 'a2'] }), trade({ orderIds: ['b1', 'b2'] })] }, 'acct');
  first.database.exec('ALTER TABLE gym_trades DROP COLUMN exit_type');
  first.database.exec('ALTER TABLE gym_trades DROP COLUMN exit_order_type');
  first.database.exec('ALTER TABLE gym_trades DROP COLUMN exit_bracket');
  first.database.exec('ALTER TABLE gym_trades DROP COLUMN exit_source');
  first.close();

  const second = new GymTradeStore(dir);
  assert.strictEqual(second.count(), 2, 'the rows must survive the migration');
  const cols = new Set(second.database.prepare('PRAGMA table_info(gym_trades)').all().map(c => c.name));
  for (const c of ['exit_type', 'exit_order_type', 'exit_bracket', 'exit_source']) {
    assert.ok(cols.has(c), `${c} must exist`);
  }
  assert.strictEqual(second.all()[0].exit_type, null, 'and start unlabelled');
  assert.strictEqual(second.all()[0].gross_pnl, 143.75, 'with everything else intact');
  second.close();
});

test('a trade saved now is labelled from the fill it was captured with', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const priced = { trades: [trade({ orderIds: ['e1', 'c1'] })] };
  store.save(priced, 'acct', { journal: { c1: { orderType: 1, parentType: 2 } } });
  const [row] = store.all();
  assert.strictEqual(row.exit_type, 'target');
  assert.strictEqual(row.exit_order_type, 1);
  assert.strictEqual(row.exit_bracket, 1);
  assert.strictEqual(row.exit_source, 'journal');
  store.close();
});

test('an older trade is rescued from the live window, and marked as such', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const priced = { trades: [trade({ orderIds: ['e1', 'c1'] })] };
  // Saved before anything could be consulted — this is the startup backfill, and it must
  // leave the row UNLABELLED rather than writing a verdict it has no evidence for.
  store.save(priced, 'acct');
  assert.strictEqual(store.all()[0].exit_type, null,
    'no window consulted yet, so no conclusion — the 2026-12-11 bug froze 87 rows here');

  // Once the feed has read, the window answers and the row is labelled.
  const n = store.relabel(priced, 'acct', { live: { c1: { orderType: 3, parentType: null } } });
  assert.strictEqual(n, 1);
  assert.strictEqual(store.all()[0].exit_type, 'stop');
  assert.strictEqual(store.all()[0].exit_source, 'live_window');
  store.close();
});

test('a trade left NULL is labelled by relabel, from the live window', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  // Simulate a row written before this feature: clear its label.
  store.database.exec("UPDATE gym_trades SET exit_type=NULL, exit_source=NULL");
  const n = store.relabel({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct',
    { live: { c1: { orderType: 3, parentType: null } } });
  assert.strictEqual(n, 1);
  const [row] = store.all();
  assert.strictEqual(row.exit_type, 'stop');
  assert.strictEqual(row.exit_source, 'live_window');
  store.close();
});

test('re-running relabel never changes a row already labelled', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const priced = { trades: [trade({ orderIds: ['e1', 'c1'] })] };
  store.save(priced, 'acct', { journal: { c1: { orderType: 2 } } });
  assert.strictEqual(store.all()[0].exit_type, 'by_hand');
  // The live window now disagrees — the stored label must stand.
  const n = store.relabel(priced, 'acct', { live: { c1: { orderType: 1, parentType: 2 } } });
  assert.strictEqual(n, 0);
  assert.strictEqual(store.all()[0].exit_type, 'by_hand', 'evidence from fill time is not revised');
  store.close();
});

test('a closing order nobody can find stays unknown', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'gone'] })] }, 'acct',
    { journal: { other: { orderType: 1 } }, live: { another: { orderType: 2 } } });
  const [row] = store.all();
  assert.strictEqual(row.exit_type, 'unknown');
  assert.strictEqual(row.exit_order_type, null);
  assert.strictEqual(row.exit_bracket, null);
  assert.strictEqual(row.exit_source, 'none');
  store.close();
});

test('exitCounts groups by type and source', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [
    trade({ orderIds: ['a', 'm1'] }), trade({ orderIds: ['b', 'm2'] }),
    trade({ orderIds: ['c', 'l1'] }), trade({ orderIds: ['d', 'x'] }),
  ] }, 'acct', {
    journal: { m1: { orderType: 2 }, m2: { orderType: 2 }, l1: { orderType: 1, parentType: 2 } },
    // A real window that simply does not hold 'x' — which is what makes "unknown" a
    // conclusion rather than an absence of one.
    live: { somethingElse: { orderType: 2 } },
  });
  const counts = store.exitCounts();
  const find = (t) => counts.find(c => c.exit_type === t);
  assert.strictEqual(find('by_hand').trades, 2);
  assert.strictEqual(find('target').trades, 1);
  assert.strictEqual(find('unknown').trades, 1);
  store.close();
});

// ── GYM-SIDE-RULE task 2: the exit columns must match what the classifier returns ──
//
// gym-trades.js already has this test for COLUMNS, and it is what stops the INSERT drifting
// from the table. EXIT_COLUMNS, added by GYM-EXIT-TYPE, never got the equivalent — so a
// fifth exit field would have gone into the classifier and not into the schema, and the
// insert would have failed on a live write rather than in a test.

test('EXIT_COLUMNS matches the keys classifyExit returns, both ways', () => {
  const gym = require(path.join(__dirname, '../../src/shared/gym-trades.js'));
  const declared = EXIT_COLUMNS.map(([name]) => name);
  const fromClassifier = Object.keys(gym.classifyExit({ orderType: 1, parentType: 2 }));
  assert.deepStrictEqual(declared.slice().sort(), fromClassifier.slice().sort(),
    'every key the classifier produces must have a column, and vice versa');
  // An unknown exit must produce the same key set, or the insert binds a missing parameter.
  assert.deepStrictEqual(Object.keys(gym.classifyExit(null)).sort(), fromClassifier.slice().sort());
  // And every declared column must really exist in the table.
  const store = new GymTradeStore(tmpDir());
  const inTable = new Set(store.database.prepare('PRAGMA table_info(gym_trades)').all().map(c => c.name));
  for (const name of declared) assert.ok(inTable.has(name), `${name} must be a real column`);
  store.close();
});

// ── GYM-CANDLE-SNAP: the candle table ──────────────────────────────────

const gcLib = require(path.join(__dirname, '../../src/shared/gym-candles.js'));

/** `n` one-minute bars from `from`. */
function barsFrom(from, n) {
  return Array.from({ length: n }, (_, i) => ({
    time: from + i * 60, open: 7000 + i, high: 7001 + i, low: 6999 + i,
    close: 7000.5 + i, volume: 100 + i }));
}

test('a trade with no snapshot is listed, and stops being listed once it has one', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  assert.strictEqual(store.tradesWithoutCandles().length, 1);

  const all = barsFrom(1796900000 - (1796900000 % 60), 100);
  const row = gcLib.snapshotRow(key, '1', gcLib.windowFor(all, all[50].time, all[55].time));
  assert.strictEqual(store.saveCandles(row), 1);
  assert.strictEqual(store.tradesWithoutCandles().length, 0, 'it must not be offered again');
  store.close();
});

test('a snapshot is never saved twice for the same trade', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  const all = barsFrom(1796900000 - (1796900000 % 60), 100);
  const row = gcLib.snapshotRow(key, '1', gcLib.windowFor(all, all[50].time, all[55].time));
  assert.strictEqual(store.saveCandles(row), 1);
  assert.strictEqual(store.saveCandles(row), 0, 'the second write must change nothing');
  // ...not even with different bars: a snapshot is a record, not a cache.
  const other = gcLib.snapshotRow(key, '5', gcLib.windowFor(all, all[10].time, all[12].time));
  assert.strictEqual(store.saveCandles(other), 0);
  assert.strictEqual(store.candlesFor(key).timeframe, '1', 'the first one stands');
  store.close();
});

test('the bars come back out exactly as they went in', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  const all = barsFrom(1796900000 - (1796900000 % 60), 100);
  store.saveCandles(gcLib.snapshotRow(key, '1', gcLib.windowFor(all, all[50].time, all[55].time)));
  const got = store.candlesFor(key);
  assert.strictEqual(got.bar_count, 46);
  assert.strictEqual(got.partial, 0);
  assert.strictEqual(got.expected_timeframe, 1);
  assert.strictEqual(got.bars.length, 46);
  assert.deepStrictEqual(got.bars[0], {
    time: all[20].time, open: all[20].open, high: all[20].high,
    low: all[20].low, close: all[20].close, volume: all[20].volume });
  assert.strictEqual(got.first_bar_time, all[20].time);
  assert.strictEqual(got.last_bar_time, all[65].time);
  store.close();
});

test('a partial window and a non-1m timeframe are stored and flagged', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  const few = barsFrom(1796900000 - (1796900000 % 60), 12);
  store.saveCandles(gcLib.snapshotRow(key, '5', gcLib.windowFor(few, few[2].time, few[9].time)));
  const got = store.candlesFor(key);
  assert.strictEqual(got.partial, 1);
  assert.ok(got.partial_reason.length > 0);
  assert.strictEqual(got.expected_timeframe, 0, 'a 5-minute window is saved, and says so');
  assert.strictEqual(got.timeframe, '5');
  store.close();
});

test('candleCounts reports snapshots, partials and wrong timeframes', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [
    trade({ orderIds: ['a', 'b'] }),
    trade({ orderIds: ['c', 'd'], closeTime: '2026-12-09 09:00:00' }),
  ] }, 'acct');
  const keys = store.all().map(r => r.trade_key);
  const all = barsFrom(1796900000 - (1796900000 % 60), 100);
  const few = barsFrom(1796900000 - (1796900000 % 60), 12);
  store.saveCandles(gcLib.snapshotRow(keys[0], '1', gcLib.windowFor(all, all[50].time, all[55].time)));
  store.saveCandles(gcLib.snapshotRow(keys[1], '5', gcLib.windowFor(few, few[2].time, few[9].time)));
  const c = store.candleCounts();
  assert.strictEqual(c.snapshots, 2);
  assert.strictEqual(c.partial, 1);
  assert.strictEqual(c.wrongTimeframe, 1);
  assert.strictEqual(c.bars, 46 + 12);
  store.close();
});

test('candlesFor a trade with no snapshot is null, not an empty shell', () => {
  const store = new GymTradeStore(tmpDir());
  assert.strictEqual(store.candlesFor('nope'), null);
  store.close();
});

// ── GYM-CANDLE-EMPTY: an unreachable trade keeps its slot free ──────────

test('a 0-bar window writes no row, so the trade stays available for a later source', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;

  // The chart no longer reaches this trade.
  const all = barsFrom(1796900000 - (1796900000 % 60), 50);
  const w = gcLib.windowFor(all, 1796900000 - 86_400, 1796900000 - 86_000);
  assert.strictEqual(w.bars.length, 0);
  assert.strictEqual(gcLib.worthStoring(w), false);

  // The capture must not call saveCandles at all — but prove the guard end to end by
  // asserting the slot is still open afterwards.
  if (gcLib.worthStoring(w)) store.saveCandles(gcLib.snapshotRow(key, '1', w));
  assert.strictEqual(store.candleCounts().snapshots, 0, 'nothing stored');
  assert.strictEqual(store.tradesWithoutCandles().length, 1,
    'the trade is still offered, so a later task can fill it');
  store.close();
});

test('a partial window still takes its slot, marked partial', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  const few = barsFrom(1796900000 - (1796900000 % 60), 12);
  const w = gcLib.windowFor(few, few[2].time, few[9].time);
  assert.strictEqual(gcLib.worthStoring(w), true);
  store.saveCandles(gcLib.snapshotRow(key, '1', w));
  const c = store.candleCounts();
  assert.strictEqual(c.snapshots, 1);
  assert.strictEqual(c.partial, 1);
  assert.strictEqual(store.tradesWithoutCandles().length, 0);
  store.close();
});

test('no empty row can survive the cleanup query the fix ships with', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [
    trade({ orderIds: ['a', 'b'] }),
    trade({ orderIds: ['c', 'd'], closeTime: '2026-12-09 09:00:00' }),
  ] }, 'acct');
  const keys = store.all().map(r => r.trade_key);
  const all = barsFrom(1796900000 - (1796900000 % 60), 100);
  // One good row, one empty row as the old build would have written.
  store.saveCandles(gcLib.snapshotRow(keys[0], '1', gcLib.windowFor(all, all[50].time, all[55].time)));
  store.saveCandles(gcLib.snapshotRow(keys[1], '1', { bars: [], partial: true, reason: 'x' }));
  assert.strictEqual(store.candleCounts().snapshots, 2);

  const removed = store.database.prepare('DELETE FROM gym_trade_candles WHERE bar_count = 0').run().changes;
  assert.strictEqual(removed, 1);
  const after = store.candleCounts();
  assert.strictEqual(after.snapshots, 1, 'only the empty one went');
  assert.strictEqual(after.bars, 46, 'the real window is untouched');
  store.close();
});

test('empty snapshots left by an older build are cleared when the store opens', () => {
  const dir = tmpDir();
  const first = new GymTradeStore(dir);
  first.save({ trades: [
    trade({ orderIds: ['a', 'b'] }),
    trade({ orderIds: ['c', 'd'], closeTime: '2026-12-09 09:00:00' }),
  ] }, 'acct');
  const keys = first.all().map(r => r.trade_key);
  const all = barsFrom(1796900000 - (1796900000 % 60), 100);
  first.saveCandles(gcLib.snapshotRow(keys[0], '1', gcLib.windowFor(all, all[50].time, all[55].time)));
  first.saveCandles(gcLib.snapshotRow(keys[1], '1', { bars: [], partial: true, reason: 'old build' }));
  assert.strictEqual(first.candleCounts().snapshots, 2);
  first.close();

  // A restart on the fixed build sweeps the empty one and keeps the real one.
  const second = new GymTradeStore(dir);
  const c = second.candleCounts();
  assert.strictEqual(c.snapshots, 1);
  assert.strictEqual(c.bars, 46, 'the real window is untouched');
  assert.strictEqual(second.tradesWithoutCandles().length, 1, 'and that trade is offered again');
  assert.strictEqual(second.count(), 2, 'gym_trades is not affected');
  second.close();
});

// ── GYM-CONTEXT-SNAP: what TVCM was saying at the entry ────────────────

const gxLib = require(path.join(__dirname, '../../src/shared/gym-context.js'));
const msOf = (stamp) => Date.parse(stamp.replace(' ', 'T') + 'Z');

test('a context row is stored once and never written twice', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  assert.strictEqual(store.tradesWithoutContext().length, 1);

  const row = gxLib.contextRow(key, {
    entryStamp: '2026-12-09 09:30:00',
    aiRead: { verdict: 'valid_short', direction: 'short', confidence: 0.7,
              structure: 'downtrend', atMs: msOf('2026-12-09 09:25:00'), ageMinutes: 5 },
    patterns: [{ tag: 'hammer', title: 'Hammer', signal: 'bullish', endTime: 100 }],
  });
  assert.strictEqual(store.saveContext(row), 1);
  assert.strictEqual(store.saveContext(row), 0, 'the second write must change nothing');
  assert.strictEqual(store.tradesWithoutContext().length, 0);
  store.close();
});

test('the context comes back out as it went in', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  store.saveContext(gxLib.contextRow(key, {
    entryStamp: '2026-12-09 09:30:00',
    aiRead: { verdict: 'valid_short', direction: 'short', confidence: 0.7,
              structure: 'downtrend', atMs: msOf('2026-12-09 09:25:00'), ageMinutes: 5 },
    patterns: [{ tag: 'hammer', title: 'Hammer', signal: 'bullish', endTime: 100 }],
  }));
  const got = store.contextFor(key);
  assert.strictEqual(got.entry_time_of_day, '09:30:00');
  assert.strictEqual(got.minutes_since_open, 60);
  assert.strictEqual(got.ai_verdict, 'valid_short');
  assert.strictEqual(got.ai_age_minutes, 5);
  assert.strictEqual(got.pattern_count, 1);
  assert.deepStrictEqual(got.patterns[0].tag, 'hammer');
  assert.strictEqual(got.notes, null);
  store.close();
});

test('a trade with no AI read stores nulls and a note, never an invented verdict', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['e1', 'c1'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  store.saveContext(gxLib.contextRow(key, { entryStamp: '2026-12-09 09:30:00', aiRead: null, patterns: [] }));
  const got = store.contextFor(key);
  assert.strictEqual(got.ai_verdict, null);
  assert.strictEqual(got.ai_at, null);
  assert.match(got.notes, /no AI read stored before this entry/);
  assert.strictEqual(got.entry_time_of_day, '09:30:00', 'what was known is still stored');
  const c = store.contextCounts();
  assert.strictEqual(c.rows, 1);
  assert.strictEqual(c.withAi, 0);
  store.close();
});

test('contextCounts separates rows that found a read from rows that did not', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [
    trade({ orderIds: ['a', 'b'] }),
    trade({ orderIds: ['c', 'd'], closeTime: '2026-12-09 09:00:00' }),
  ] }, 'acct');
  const keys = store.all().map(r => r.trade_key);
  store.saveContext(gxLib.contextRow(keys[0], {
    entryStamp: '2026-12-09 09:30:00',
    aiRead: { verdict: 'wait', direction: null, confidence: 0.3, structure: null,
              atMs: msOf('2026-12-09 09:20:00'), ageMinutes: 10 },
    patterns: [{ tag: 'hammer', endTime: 1 }] }));
  store.saveContext(gxLib.contextRow(keys[1], { entryStamp: '2026-12-09 08:00:00' }));
  const c = store.contextCounts();
  assert.strictEqual(c.rows, 2);
  assert.strictEqual(c.withAi, 1);
  assert.strictEqual(c.withPatterns, 1);
  store.close();
});

// ── GYM-CONTEXT-MORE: patterns filled in later, never overwritten ──────

test('null patterns and an empty list are stored as different things', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [
    trade({ orderIds: ['a', 'b'] }),
    trade({ orderIds: ['c', 'd'], closeTime: '2026-12-09 09:00:00' }),
  ] }, 'acct');
  const keys = store.all().map(r => r.trade_key);
  store.saveContext(gxLib.contextRow(keys[0], { entryStamp: '2026-12-09 09:30:00', patterns: [] }));
  store.saveContext(gxLib.contextRow(keys[1], { entryStamp: '2026-12-09 08:30:00', patterns: null }));

  assert.deepStrictEqual(store.contextFor(keys[0]).patterns, [], 'looked, found none');
  assert.strictEqual(store.contextFor(keys[1]).patterns, null, 'nobody looked');
  const c = store.contextCounts();
  assert.strictEqual(c.rows, 2);
  assert.strictEqual(c.withPatterns, 0);
  assert.strictEqual(c.lookedFoundNone, 1);
  assert.strictEqual(c.neverLooked, 1);
  store.close();
});

test('a row with no patterns yet can be filled in later', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['a', 'b'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  store.saveContext(gxLib.contextRow(key, { entryStamp: '2026-12-09 09:30:00', patterns: null }));
  assert.strictEqual(store.contextsWithoutPatterns().length, 1);

  const found = [{ tag: 'hammer', title: 'Hammer', signal: 'bullish', endTime: 100 }];
  assert.strictEqual(store.setContextPatterns(key, found), 1);
  assert.deepStrictEqual(store.contextFor(key).patterns, found);
  assert.strictEqual(store.contextFor(key).pattern_count, 1);
  assert.strictEqual(store.contextsWithoutPatterns().length, 0, 'it is not offered again');
  store.close();
});

test('a stored pattern answer is never overwritten, not even by a different one', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['a', 'b'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  // "Looked and found none" is an answer, so a later pass must leave it alone.
  store.saveContext(gxLib.contextRow(key, { entryStamp: '2026-12-09 09:30:00', patterns: [] }));
  assert.strictEqual(store.contextsWithoutPatterns().length, 0);
  assert.strictEqual(store.setContextPatterns(key, [{ tag: 'hammer', endTime: 1 }]), 0);
  assert.deepStrictEqual(store.contextFor(key).patterns, []);
  store.close();
});

test('filling with null changes nothing — there is nothing to say', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['a', 'b'] })] }, 'acct');
  const key = store.all()[0].trade_key;
  store.saveContext(gxLib.contextRow(key, { entryStamp: '2026-12-09 09:30:00', patterns: null }));
  assert.strictEqual(store.setContextPatterns(key, null), 0);
  assert.strictEqual(store.contextFor(key).patterns, null);
  store.close();
});

// ── GYM-MAX-MOVE: how far price went against the trade and for it ──────

const exLib = require(path.join(__dirname, '../../src/shared/gym-excursion.js'));

/** A trade with a real candle window around it, ready to be measured. */
function tradeWithCandles(store, over) {
  store.save({ trades: [trade({ orderIds: ['x1', 'x2'], ...over })] }, 'acct');
  const key = store.all()[0].trade_key;
  const t0 = 1796900000 - (1796900000 % 60);
  const all = barsFrom(t0, 100);
  store.saveCandles(gcLib.snapshotRow(key, '1',
    gcLib.windowFor(all, all[50].time, all[55].time)));
  return { key, entrySeconds: all[50].time, exitSeconds: all[55].time };
}

test('the excursion columns exist on a table that already held rows', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const have = new Set(store.database.prepare('PRAGMA table_info(gym_trades)').all()
    .map(c => c.name));
  for (const [name] of EXCURSION_COLUMNS) {
    assert.ok(have.has(name), `${name} must be a column, added by ALTER TABLE`);
  }
  store.close();
});

test('EXCURSION_COLUMNS and excursionRow() name the same fields', () => {
  // Two lists of column names is exactly the "same rule written twice" shape that cost
  // GYM-EXIT-TYPE and GYM-BRACKET-FIX. Held against each other, they cannot drift.
  const inTable = EXCURSION_COLUMNS.map(([n]) => n).sort();
  const inRow = Object.keys(exLib.excursionRow({})).sort();
  assert.deepStrictEqual(inRow, inTable);
});

test('only a trade with candles is offered for measuring', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [
    trade({ orderIds: ['a', 'b'] }),
    trade({ orderIds: ['c', 'd'], closeTime: '2026-12-09 09:00:00' }),
  ] }, 'acct');
  assert.strictEqual(store.tradesNeedingExcursion().length, 0,
    'no snapshots yet, so there is nothing to measure');

  const key = store.all()[0].trade_key;
  const t0 = 1796900000 - (1796900000 % 60);
  const all = barsFrom(t0, 100);
  store.saveCandles(gcLib.snapshotRow(key, '1', gcLib.windowFor(all, all[50].time, all[55].time)));
  const offered = store.tradesNeedingExcursion();
  assert.strictEqual(offered.length, 1, 'only the one with bars');
  assert.strictEqual(offered[0].trade_key, key);
  assert.ok(offered[0].side && offered[0].entry_price, 'with what it takes to measure it');
  store.close();
});

test('a measured trade stops being offered and keeps its figures', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const { key, entrySeconds, exitSeconds } = tradeWithCandles(store);
  const bars = store.candlesFor(key).bars;
  const r = exLib.excursionFor(
    { side: 'long', avgEntry: 7050.5, avgExit: 7055.5, entrySeconds, exitSeconds }, bars);
  assert.strictEqual(store.setExcursion(key, exLib.excursionRow(r)), 1);
  assert.strictEqual(store.tradesNeedingExcursion().length, 0);

  const row = store.all().find(t => t.trade_key === key);
  assert.strictEqual(row.max_adverse_pts, r.maxAdversePts);
  assert.strictEqual(row.max_favorable_pts, r.maxFavorablePts);
  assert.strictEqual(row.after_exit_favorable_pts, r.afterExitFavorablePts);
  assert.strictEqual(row.max_adverse_dollars, r.maxAdverseDollars);
  store.close();
});

test('a stored measurement is never overwritten by a second pass', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const { key, entrySeconds, exitSeconds } = tradeWithCandles(store);
  const bars = store.candlesFor(key).bars;
  const first = exLib.excursionFor(
    { side: 'long', avgEntry: 7050.5, avgExit: 7055.5, entrySeconds, exitSeconds }, bars);
  store.setExcursion(key, exLib.excursionRow(first));

  // A later pass measuring differently must not revise the record.
  assert.strictEqual(store.setExcursion(key, exLib.excursionRow(
    { maxAdversePts: 999, maxFavorablePts: 999 })), 0);
  assert.strictEqual(store.all().find(t => t.trade_key === key).max_adverse_pts,
    first.maxAdversePts);
  store.close();
});

test('a zero is stored as a zero, and is then not offered again', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const { key, entrySeconds, exitSeconds } = tradeWithCandles(store);
  const bars = store.candlesFor(key).bars;
  // Entering at the window's low means price never went against the trade: a real 0,
  // which must not be mistaken for "not measured yet".
  const low = Math.min(...bars.filter(b => b.time >= entrySeconds && b.time <= exitSeconds)
    .map(b => b.low));
  const r = exLib.excursionFor(
    { side: 'long', avgEntry: low, avgExit: low + 2, entrySeconds, exitSeconds }, bars);
  assert.strictEqual(r.maxAdversePts, 0);
  store.setExcursion(key, exLib.excursionRow(r));
  assert.strictEqual(store.all().find(t => t.trade_key === key).max_adverse_pts, 0);
  assert.strictEqual(store.tradesNeedingExcursion().length, 0,
    'zero is an answer, so the trade is finished with');
  store.close();
});

test('excursionCounts separates measured from unmeasured', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const { key, entrySeconds, exitSeconds } = tradeWithCandles(store);
  store.save({ trades: [trade({ orderIds: ['z1', 'z2'], closeTime: '2026-12-09 09:00:00' })] }, 'acct');
  assert.deepStrictEqual(store.excursionCounts(), { measured: 0, unmeasured: 2, partial: 0, ranOn: 0 });

  const bars = store.candlesFor(key).bars;
  store.setExcursion(key, exLib.excursionRow(exLib.excursionFor(
    { side: 'long', avgEntry: 7050.5, avgExit: 7051, entrySeconds: entrySeconds + 20, exitSeconds },
    bars)));
  const c = store.excursionCounts();
  assert.strictEqual(c.measured, 1);
  assert.strictEqual(c.unmeasured, 1, 'the one with no candles is still unmeasured');
  assert.strictEqual(c.partial, 1, 'he entered partway through the minute');
  assert.strictEqual(c.ranOn, 1, 'and price kept going his way after the exit');
  store.close();
});

// ── GYM-SETUP-LIST: the short list of setups a trade can be tagged with ────

const SEED_NAME = 'Trend pullback (1-min)';

test("the list starts with Jim's one setup, seeded once", () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const active = store.activeSetups();
  assert.strictEqual(active.length, 1);
  assert.strictEqual(active[0].name, SEED_NAME);
  assert.match(active[0].description, /pullback entry in a strong trend/i);
  assert.strictEqual(active[0].retired_at, null, 'a fresh setup is not retired');
  assert.ok(active[0].created_at > 0);
  store.close();
});

test('opening the database again does not seed a second copy', () => {
  const dir = tmpDir();
  const first = new GymTradeStore(dir);
  first.close();
  const second = new GymTradeStore(dir);
  assert.strictEqual(second.activeSetups().length, 1, 'a restart must not duplicate the seed');
  second.close();
});

test('renaming the seeded setup does not bring the original back on restart', () => {
  // This is the guarantee an "INSERT OR IGNORE on the name" seed would miss: once Jim
  // renames it, the old name is free again and the next restart would re-insert it.
  const dir = tmpDir();
  const first = new GymTradeStore(dir);
  const id = first.activeSetups()[0].id;
  first.renameSetup(id, 'Trend pullback v2', 'My own words for it');
  first.close();

  const second = new GymTradeStore(dir);
  const active = second.activeSetups();
  assert.strictEqual(active.length, 1, 'still one setup, not two');
  assert.strictEqual(active[0].name, 'Trend pullback v2');
  assert.strictEqual(active[0].description, 'My own words for it');
  second.close();
});

test('a setup can be added and comes back in the active list', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const made = store.addSetup('Opening range break', 'Break of the 08:30-08:45 range');
  assert.ok(made && made.id > 0);
  assert.strictEqual(made.name, 'Opening range break');
  const names = store.activeSetups().map(s => s.name);
  assert.deepStrictEqual(names.sort(), [SEED_NAME, 'Opening range break'].sort());
  store.close();
});

test('a setup with no name is refused, and so is a duplicate name', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  for (const bad of ['', '   ', null, undefined]) {
    assert.strictEqual(store.addSetup(bad, 'x'), null, JSON.stringify(bad));
  }
  assert.strictEqual(store.addSetup(SEED_NAME, 'again'), null, 'one name, one setup');
  assert.strictEqual(store.activeSetups().length, 1);
  store.close();
});

test('retiring takes a setup off the list but leaves it readable by id', () => {
  // Old trades must keep saying what they were tagged with, however Jim's list changes.
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  assert.strictEqual(store.retireSetup(id), 1);
  assert.strictEqual(store.activeSetups().length, 0, 'off the list Jim picks from');

  const still = store.setupById(id);
  assert.ok(still, 'a retired setup is still resolvable');
  assert.strictEqual(still.name, SEED_NAME);
  assert.ok(still.retired_at > 0, 'and it says when it was retired');
  store.close();
});

test('a setup a trade is tagged with cannot be deleted, and says why', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.save({ trades: [trade({ orderIds: ['s1', 's2'] })] }, 'acct');
  const id = store.activeSetups()[0].id;
  // GYM-TAG-BUTTON does the tagging; here the column is set directly to build the case.
  store.database.prepare('UPDATE gym_trades SET setup_id=? WHERE trade_key=?')
    .run(id, store.all()[0].trade_key);

  const refused = store.removeSetup(id);
  assert.strictEqual(refused.removed, false);
  assert.match(refused.reason, /1 trade/i, 'the reason names how many trades use it');
  assert.ok(store.setupById(id), 'and the setup is still there');

  const spare = store.addSetup('Unused idea', 'tried it once, never tagged it');
  assert.deepStrictEqual(store.removeSetup(spare.id), { removed: true, reason: null });
  assert.strictEqual(store.setupById(spare.id), null);
  store.close();
});

test('an older gym_trades gains a null setup_id and keeps every row', () => {
  const dir = tmpDir();
  const first = new GymTradeStore(dir);
  first.save({ trades: [
    trade({ orderIds: ['a', 'b'] }),
    trade({ orderIds: ['c', 'd'], closeTime: '2026-12-09 09:00:00', net: 42 }),
  ] }, 'acct');
  // Put the database back into the shape Jim's live one is in: no setup_id at all.
  first.database.exec('ALTER TABLE gym_trades DROP COLUMN setup_id');
  first.close();

  const second = new GymTradeStore(dir);
  const rows = second.all();
  assert.strictEqual(rows.length, 2, 'the trades already saved survive the ALTER');
  assert.strictEqual(rows[0].setup_id, null, 'and are untagged, not wrongly tagged');
  assert.strictEqual(rows.find(r => r.net_pnl === 42) !== undefined, true,
    'with everything they already held');
  second.close();
});

// ── GYM-TAG-BUTTON: one click tags the trade with a setup ──────────────

/** Saves one closed trade and returns its key. */
function saveOne(store, over) {
  const before = new Set(store.all().map(r => r.trade_key));
  store.save({ trades: [trade(over)] }, 'acct');
  return store.all().map(r => r.trade_key).find(k => !before.has(k));
}

test('a tag clicked while the position is open lands on the trade that closes', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const setup = store.activeSetups()[0].id;
  assert.deepStrictEqual(store.setPendingTag(setup, { positionOpen: true, atStamp: '2026-12-09 07:30:00' }).ok, true);

  // The round trip is saved when it closes — that is the only moment a row exists.
  const key = saveOne(store, { orderIds: ['t1', 't2'] });
  const applied = store.applyPendingTag();
  assert.strictEqual(applied.trade_key, key);
  assert.strictEqual(store.all().find(r => r.trade_key === key).setup_id, setup);
  assert.strictEqual(store.pendingTag(), null, 'and the pending tag is spent');
  store.close();
});

test('no tag clicked leaves the trade untagged — null, never a guess', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['u1', 'u2'] });
  assert.strictEqual(store.applyPendingTag(), null, 'nothing to apply');
  assert.strictEqual(store.all().find(r => r.trade_key === key).setup_id, null);
  store.close();
});

test('a pending tag only reaches trades saved after it was clicked', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const setup = store.activeSetups()[0].id;
  const older = saveOne(store, { orderIds: ['o1', 'o2'],
    openTime: '2026-12-09 06:50:00', closeTime: '2026-12-09 07:10:00' });
  store.setPendingTag(setup, { positionOpen: true, atStamp: '2026-12-09 07:30:00' });
  const newer = saveOne(store, { orderIds: ['n1', 'n2'], closeTime: '2026-12-09 09:30:00' });

  store.applyPendingTag();
  const rows = store.all();
  assert.strictEqual(rows.find(r => r.trade_key === newer).setup_id, setup);
  assert.strictEqual(rows.find(r => r.trade_key === older).setup_id, null,
    'a trade that had already closed is not what he was tagging');
  store.close();
});

test('a pending tag survives a restart, because the position does', () => {
  const dir = tmpDir();
  const first = new GymTradeStore(dir);
  const setup = first.activeSetups()[0].id;
  first.setPendingTag(setup, { positionOpen: true, atStamp: '2026-12-09 07:30:00' });
  first.close();

  const second = new GymTradeStore(dir);
  const pending = second.pendingTag();
  assert.ok(pending, 'TVCM restarting must not lose what Jim already told it');
  assert.strictEqual(pending.setup_id, setup);
  const key = saveOne(second, { orderIds: ['r1', 'r2'] });
  second.applyPendingTag();
  assert.strictEqual(second.all().find(r => r.trade_key === key).setup_id, setup);
  second.close();
});

test('a retired setup cannot be chosen for a new tag', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const setup = store.activeSetups()[0].id;
  store.retireSetup(setup);
  const refused = store.setPendingTag(setup, { positionOpen: true, atStamp: '2026-12-09 07:30:00' });
  assert.strictEqual(refused.ok, false);
  assert.match(refused.reason, /retired/i);
  assert.strictEqual(store.pendingTag(), null);

  const key = saveOne(store, { orderIds: ['q1', 'q2'] });
  assert.strictEqual(store.tagTrade(key, setup).tagged, false, 'nor for a closed trade');
  store.close();
});

test('an unknown setup is refused rather than stored as a number', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  // null is NOT in this list: it is the documented "clear the choice", tested above.
  for (const bad of [999, 0, 'x', undefined, 1.5, '1']) {
    assert.strictEqual(store.setPendingTag(bad, { positionOpen: true, atStamp: '2026-12-09 07:30:00' }).ok, false, JSON.stringify(bad));
  }
  assert.strictEqual(store.pendingTag(), null, 'and nothing was written');
  store.close();
});

test('the last closed trade can be tagged, and re-tagged, if Jim forgot', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const first = store.activeSetups()[0].id;
  const second = store.addSetup('Opening range break', 'Break of the 08:30-08:45 range').id;
  saveOne(store, { orderIds: ['l1', 'l2'], closeTime: '2026-12-09 07:46:02' });
  const key = saveOne(store, { orderIds: ['l3', 'l4'], closeTime: '2026-12-09 09:30:00' });

  const last = store.lastClosedTrade();
  assert.strictEqual(last.trade_key, key, 'the most recent close, not the first');
  assert.strictEqual(last.setup_id, null);
  assert.strictEqual(last.setup_name, null);

  assert.strictEqual(store.tagTrade(key, first).tagged, true);
  assert.strictEqual(store.lastClosedTrade().setup_name, 'Trend pullback (1-min)');
  // Jim correcting his own tag is the one thing allowed to change it.
  assert.strictEqual(store.tagTrade(key, second).tagged, true);
  assert.strictEqual(store.lastClosedTrade().setup_id, second);
  assert.strictEqual(store.tagTrade(key, null).tagged, true, 'and he can take it off again');
  assert.strictEqual(store.lastClosedTrade().setup_id, null);
  store.close();
});

test('applying a pending tag never overwrites a tag Jim already set', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const first = store.activeSetups()[0].id;
  const second = store.addSetup('Opening range break', 'x').id;
  store.setPendingTag(first, { positionOpen: true, atStamp: '2026-12-09 07:30:00' });
  const key = saveOne(store, { orderIds: ['p1', 'p2'] });
  store.tagTrade(key, second);          // he tagged it by hand before the pass ran
  store.applyPendingTag();
  assert.strictEqual(store.all().find(r => r.trade_key === key).setup_id, second,
    'his own choice wins over the pending one');
  store.close();
});

test('a tagged setup is the one removeSetup refuses to delete', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const setup = store.activeSetups()[0].id;
  const key = saveOne(store, { orderIds: ['d1', 'd2'] });
  store.tagTrade(key, setup);
  assert.strictEqual(store.removeSetup(setup).removed, false,
    'tagging is what makes a setup undeletable, end to end');
  store.close();
});

// ── GYM-TAG-GUARD: a tag can only land on the trade it was clicked for ──
//
// Three rules from Chat (prompt 80): a pending tag is only settable while a position is
// open; it applies ONLY to the round trip whose entry is at or before the click and whose
// exit is after it; and one still unapplied when Jim goes flat — or when the 17:00 session
// rolls — is cleared rather than carried to a later trade.

const CLICK = '2026-12-09 07:30:00';            // mid-way through the fixture trade
const OPEN  = { positionOpen: true };

/** A trade spanning the click, so rule 2 lets the tag through. */
const spanning = (over) => ({ openTime: '2026-12-09 07:15:03',
  closeTime: '2026-12-09 07:46:02', ...over });

test('a pending tag cannot be set while flat — the last closed trade is tagged instead', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  const refused = store.setPendingTag(id, { positionOpen: false, atStamp: CLICK });
  assert.strictEqual(refused.ok, false);
  assert.match(refused.reason, /no position open/i);
  assert.strictEqual(store.pendingTag(), null);
  // Clearing is always allowed — Jim must be able to undo whatever he is holding.
  assert.strictEqual(store.setPendingTag(null, { positionOpen: false }).ok, true);
  store.close();
});

test('the tag applies to the round trip that was open when it was clicked', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  store.setPendingTag(id, { ...OPEN, atStamp: CLICK });
  const key = saveOne(store, spanning({ orderIds: ['g1', 'g2'] }));
  assert.strictEqual(store.applyPendingTag().trade_key, key);
  assert.strictEqual(store.all().find(r => r.trade_key === key).setup_id, id);
  store.close();
});

test('close and reopen: only the trade that was open at the click is tagged', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  store.setPendingTag(id, { ...OPEN, atStamp: CLICK });
  // Both round trips are saved in the same sweep; only the first spans the click.
  const mine  = saveOne(store, spanning({ orderIds: ['m1', 'm2'] }));
  const other = saveOne(store, { orderIds: ['o1', 'o2'],
    openTime: '2026-12-09 07:50:00', closeTime: '2026-12-09 08:05:00' });

  store.applyPendingTag();
  const rows = store.all();
  assert.strictEqual(rows.find(r => r.trade_key === mine).setup_id, id);
  assert.strictEqual(rows.find(r => r.trade_key === other).setup_id, null,
    'the trade he opened afterwards was never what he tagged');
  assert.strictEqual(store.pendingTag(), null, 'and the tag is spent either way');
  store.close();
});

test('a round trip that does not span the click leaves the trade untagged and spends the tag', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  store.setPendingTag(id, { ...OPEN, atStamp: CLICK });
  const later = saveOne(store, { orderIds: ['z1', 'z2'],
    openTime: '2026-12-09 09:00:00', closeTime: '2026-12-09 09:10:00' });
  assert.strictEqual(store.applyPendingTag(), null, 'nothing is tagged');
  assert.strictEqual(store.all().find(r => r.trade_key === later).setup_id, null);
  assert.strictEqual(store.pendingTag(), null, 'and it cannot reach a later trade either');
  store.close();
});

test('with no trade saved yet the pending tag is kept — the position is still open', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  store.setPendingTag(id, { ...OPEN, atStamp: CLICK });
  assert.strictEqual(store.applyPendingTag(), null);
  assert.ok(store.pendingTag(), 'nothing closed, so nothing is decided');
  store.close();
});

test('a pending tag is cleared the moment Jim goes flat with nothing to apply', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  store.setPendingTag(id, { ...OPEN, atStamp: CLICK });
  const at = store.pendingTag().set_at;
  const NOW = { nowStamp: '2026-12-09 08:00:00' };   // the same session as the click
  assert.strictEqual(store.clearStalePendingTag({ positionOpen: true, observedAt: at + 1, ...NOW }), 0,
    'while he is still in, it stands');
  assert.strictEqual(store.clearStalePendingTag({ positionOpen: false, observedAt: at + 1, ...NOW }), 1);
  assert.strictEqual(store.pendingTag(), null);
  store.close();
});

test('a broker reading taken BEFORE the click cannot clear the tag', () => {
  // The feed's state is one tick old inside the sweep. A reading that predates the click
  // cannot say Jim is flat now, and must not throw away what he just chose.
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  store.setPendingTag(id, { ...OPEN, atStamp: CLICK });
  const at = store.pendingTag().set_at;
  assert.strictEqual(store.clearStalePendingTag(
    { positionOpen: false, observedAt: at - 1, nowStamp: '2026-12-09 08:00:00' }), 0);
  assert.ok(store.pendingTag());
  store.close();
});

test('a pending tag never survives the 17:00 session roll', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  store.setPendingTag(id, { ...OPEN, atStamp: '2026-12-09 16:55:00' });
  const at = store.pendingTag().set_at;
  assert.strictEqual(store.clearStalePendingTag(
    { positionOpen: true, observedAt: at + 1, nowStamp: '2026-12-09 16:59:59' }), 0,
    'same session, still open — it stands');
  assert.strictEqual(store.clearStalePendingTag(
    { positionOpen: true, observedAt: at + 1, nowStamp: '2026-12-09 17:00:01' }), 1,
    'the session rolled, so the choice belongs to a day that is over');
  assert.strictEqual(store.pendingTag(), null);
  store.close();
});

test('nothing in the guard ever touches a tag already applied to a trade', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const id = store.activeSetups()[0].id;
  const key = saveOne(store, spanning({ orderIds: ['k1', 'k2'] }));
  store.tagTrade(key, id);
  store.setPendingTag(id, { ...OPEN, atStamp: CLICK });
  store.clearStalePendingTag({ positionOpen: false, observedAt: Date.now() + 1000 });
  store.applyPendingTag();
  assert.strictEqual(store.all().find(r => r.trade_key === key).setup_id, id,
    'his applied tag is untouched by anything the guard does');
  store.close();
});

// ── GYM-PNL-VIEW: the opening balance each paper segment started from ──
//
// TVCM has no runtime source for the account balance (GYM-PNL-CALC §7.1), so the only
// honest way to show one is to remember what the account started with and add the gross
// P&L since. Segment #0 is seeded with $1,000.00 — prompt 83 worked that figure back from
// TradingView's own closing balance across three days. A segment after a reset has no
// opening balance until Jim enters one, and until then the view says so.

test('segment 0 is seeded with the $1,000 a paper account starts at, once', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const seeded = store.openingBalanceFor(0);
  assert.strictEqual(seeded.balance, 1000);
  assert.strictEqual(seeded.source, 'seeded');
  assert.ok(seeded.set_at > 0);
  store.close();

  const again = new GymTradeStore(dir);
  assert.strictEqual(again.segmentBalances().length, 1, 'a restart must not seed a second');
  again.close();
});

test('a balance Jim entered himself survives a restart and is not re-seeded over', () => {
  const dir = tmpDir();
  const first = new GymTradeStore(dir);
  assert.strictEqual(first.setOpeningBalance(0, 2500).ok, true);
  first.close();

  const second = new GymTradeStore(dir);
  const got = second.openingBalanceFor(0);
  assert.strictEqual(got.balance, 2500);
  assert.strictEqual(got.source, 'jim', 'his figure outranks the seeded one');
  second.close();
});

test('a segment nobody has given a balance returns null with a reason, never a guess', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const after = store.openingBalanceFor(1);
  assert.strictEqual(after.balance, null);
  assert.match(after.reason, /no opening balance/i);
  assert.strictEqual(store.setOpeningBalance(1, 5000).ok, true);
  assert.strictEqual(store.openingBalanceFor(1).balance, 5000);
  assert.strictEqual(store.openingBalanceFor(1).source, 'jim');
  store.close();
});

test('a balance that is not a number is refused rather than stored', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  for (const bad of [null, undefined, '', 'x', NaN, -5]) {
    const r = store.setOpeningBalance(1, bad);
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
    assert.ok(r.reason);
  }
  assert.strictEqual(store.openingBalanceFor(1).balance, null);
  assert.strictEqual(store.setOpeningBalance(1, 0).ok, true, 'but a real zero is a balance');
  store.close();
});

test('the balances come back as a map periodPnl can read', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  store.setOpeningBalance(1, 5000);
  assert.deepStrictEqual(store.openingBalanceMap(), { 0: 1000, 1: 5000 });
  store.close();
});

// ── GYM-PSYCH-CALC: the habit flags, stored ───────────────────────────

const psychLib = require(path.join(__dirname, '../../src/shared/gym-psych.js'));

test('flags are stored against a trade and come back as they went in', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['f1', 'f2'] });
  const flags = [{ trade_key: key, flag: psychLib.EARLY_EXIT, rule_version: 1,
                   rule: 'closed by hand', measure: 17.5, cost_usd: 437.5 }];
  assert.strictEqual(store.replaceFlags([key], flags), 1);
  const got = store.flagsFor(key);
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].flag, psychLib.EARLY_EXIT);
  assert.strictEqual(got[0].cost_usd, 437.5);
  assert.strictEqual(got[0].measure, 17.5);
  assert.ok(got[0].computed_at > 0);
  store.close();
});

test('recomputing replaces a trade flags rather than doubling them', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['g1', 'g2'] });
  const one = [{ trade_key: key, flag: psychLib.EARLY_EXIT, rule_version: 1,
                 rule: 'x', measure: 5, cost_usd: 100 }];
  store.replaceFlags([key], one);
  store.replaceFlags([key], one);
  assert.strictEqual(store.flagsFor(key).length, 1, 'the same input gives the same rows');

  // A rule that no longer fires must take its flag away, not leave it behind.
  store.replaceFlags([key], []);
  assert.strictEqual(store.flagsFor(key).length, 0);
  store.close();
});

test('recomputing one trade never touches another trade flags', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const a = saveOne(store, { orderIds: ['h1', 'h2'] });
  const b = saveOne(store, { orderIds: ['h3', 'h4'], closeTime: '2026-12-09 09:00:00' });
  store.replaceFlags([a, b], [
    { trade_key: a, flag: psychLib.EARLY_EXIT, rule_version: 1, rule: 'x', measure: 5, cost_usd: 100 },
    { trade_key: b, flag: psychLib.QUICK_REENTRY, rule_version: 1, rule: 'y', measure: 2, cost_usd: 50 },
  ]);
  store.replaceFlags([a], []);
  assert.strictEqual(store.flagsFor(a).length, 0);
  assert.strictEqual(store.flagsFor(b).length, 1, "b was not in the batch, so b is untouched");
  store.close();
});

test('a flag for a trade outside the batch is refused, not quietly written', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['i1', 'i2'] });
  store.replaceFlags([key], [
    { trade_key: key, flag: psychLib.EARLY_EXIT, rule_version: 1, rule: 'x', measure: 1, cost_usd: 1 },
    { trade_key: 'someone-else', flag: psychLib.QUICK_REENTRY, rule_version: 1, rule: 'y', measure: 1, cost_usd: 9 },
  ]);
  assert.strictEqual(store.flagsFor('someone-else').length, 0);
  store.close();
});

test('the totals say how many of each habit and what each cost', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const a = saveOne(store, { orderIds: ['j1', 'j2'] });
  const b = saveOne(store, { orderIds: ['j3', 'j4'], closeTime: '2026-12-09 09:00:00' });
  store.replaceFlags([a, b], [
    { trade_key: a, flag: psychLib.EARLY_EXIT, rule_version: 1, rule: 'x', measure: 5, cost_usd: 100 },
    { trade_key: b, flag: psychLib.EARLY_EXIT, rule_version: 1, rule: 'x', measure: 4, cost_usd: 60 },
    { trade_key: b, flag: psychLib.QUICK_REENTRY, rule_version: 1, rule: 'y', measure: 2, cost_usd: 25 },
  ]);
  const totals = new Map(store.flagTotals().map(r => [r.flag, r]));
  assert.strictEqual(totals.get(psychLib.EARLY_EXIT).trades, 2);
  assert.strictEqual(totals.get(psychLib.EARLY_EXIT).cost_usd, 160);
  assert.strictEqual(totals.get(psychLib.QUICK_REENTRY).cost_usd, 25);
  store.close();
});

// ── GYM-SETUP-DETECT: the setup the app read off the chart ─────────────

const detectLib = require(path.join(__dirname, '../../src/shared/gym-setup-detect.js'));

test('a detected setup is stored and comes back with its numbers', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['s1', 's2'] });
  store.saveSetup(key, { label: detectLib.BREAKOUT, reason: 'above the 15-bar high',
                         features: { windowHigh: 7001, barsUsed: 30 },
                         rule_version: detectLib.RULE_VERSION });
  const got = store.setupFor(key);
  assert.strictEqual(got.label, detectLib.BREAKOUT);
  assert.match(got.reason, /15-bar high/);
  assert.strictEqual(got.features.windowHigh, 7001);
  assert.strictEqual(got.rule_version, detectLib.RULE_VERSION);
  assert.ok(got.detected_at > 0);
  store.close();
});

test("the app's reading never touches Jim's own tag", () => {
  // Two different opinions about one trade. Both are kept; neither overwrites the other.
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['s3', 's4'] });
  const setupId = store.activeSetups()[0].id;
  store.tagTrade(key, setupId);
  store.saveSetup(key, { label: detectLib.REVERSAL, reason: 'x', features: {},
                         rule_version: detectLib.RULE_VERSION });
  assert.strictEqual(store.all().find(t => t.trade_key === key).setup_id, setupId,
    "his tag is untouched by what the app read");
  assert.strictEqual(store.setupFor(key).label, detectLib.REVERSAL);
  store.close();
});

test('re-detecting under the same rules replaces the reading, never doubles it', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['s5', 's6'] });
  const v = detectLib.RULE_VERSION;
  store.saveSetup(key, { label: detectLib.BREAKOUT, reason: 'a', features: {}, rule_version: v });
  store.saveSetup(key, { label: detectLib.RANGE_FADE, reason: 'b', features: {}, rule_version: v });
  assert.strictEqual(store.setupCounts().reduce((n, r) => n + r.trades, 0), 1);
  assert.strictEqual(store.setupFor(key).label, detectLib.RANGE_FADE);
  store.close();
});

test('only trades with bars are offered for detection, and only once per rule version', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const v = detectLib.RULE_VERSION;
  const key = saveOne(store, { orderIds: ['s7', 's8'] });
  assert.strictEqual(store.tradesNeedingSetup(v).length, 0, 'no snapshot, nothing to read');

  const t0 = 1796900000 - (1796900000 % 60);
  const all = barsFrom(t0, 100);
  store.saveCandles(gcLib.snapshotRow(key, '1', gcLib.windowFor(all, all[50].time, all[55].time)));
  assert.strictEqual(store.tradesNeedingSetup(v).length, 1);

  store.saveSetup(key, { label: detectLib.UNCLASSIFIED, reason: 'x', features: {}, rule_version: v });
  assert.strictEqual(store.tradesNeedingSetup(v).length, 0, 'already read');
  assert.strictEqual(store.tradesNeedingSetup(v + 1).length, 1, 'but a new rule reads it again');
  store.close();
});

test('a null label is stored as a null, so "could not read it" is not a setup', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['s9', 's10'] });
  store.saveSetup(key, { label: null, reason: 'no bars saved before this entry',
                         features: { barsUsed: 0 }, rule_version: detectLib.RULE_VERSION });
  assert.strictEqual(store.setupFor(key).label, null);
  assert.match(store.setupFor(key).reason, /no bars/);
  store.close();
});

// ── GYM-TRADE-CRITIQUE: what was for the trade and against it ──────────

const critLib = require(path.join(__dirname, '../../src/shared/gym-critique.js'));

test('a critique is stored and comes back with both lists', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['c1', 'c2'] });
  store.saveCritique(key, { verdict: 'Trend pullback; made $137.85, held to target.',
    supports: ['trend pullback: gave back 54%'], against: [],
    rule_version: critLib.RULE_VERSION });
  const got = store.critiqueFor(key);
  assert.match(got.verdict, /held to target/);
  assert.deepStrictEqual(got.supports, ['trend pullback: gave back 54%']);
  assert.deepStrictEqual(got.against, [], 'an empty list stays an empty list');
  assert.strictEqual(got.rule_version, critLib.RULE_VERSION);
  store.close();
});

test('every closed trade is offered a critique, with or without candles', () => {
  // Unlike the setup reading, a critique can be written from the trade alone.
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['c3', 'c4'] });
  const v = critLib.RULE_VERSION;
  assert.strictEqual(store.tradesNeedingCritique(v).length, 1, 'no candles, still offered');
  store.saveCritique(key, { verdict: 'x', supports: [], against: [], rule_version: v });
  assert.strictEqual(store.tradesNeedingCritique(v).length, 0);
  assert.strictEqual(store.tradesNeedingCritique(v + 1).length, 1, 'new wording, read again');
  store.close();
});

test('the inputs come back in one read, with absent pieces as null not empty shells', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['c5', 'c6'] });
  const bare = store.critiqueInputsFor(key);
  assert.ok(bare.trade, 'the trade is always there');
  assert.strictEqual(bare.setup, null, 'nobody read a setup, so there is no setup');
  assert.strictEqual(bare.context, null);
  assert.deepStrictEqual(bare.flags, []);
  assert.deepStrictEqual(bare.bars, []);

  store.saveSetup(key, { label: detectLib.BREAKOUT, reason: 'above the 15-bar high',
    features: { windowHigh: 7001 }, rule_version: detectLib.RULE_VERSION });
  const withSetup = store.critiqueInputsFor(key);
  assert.strictEqual(withSetup.setup.label, detectLib.BREAKOUT);
  assert.strictEqual(withSetup.setup.features.windowHigh, 7001);
  store.close();
});

test('the critique reads the habit flags that gym-psych already wrote', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['c7', 'c8'] });
  store.replaceFlags([key], [{ trade_key: key, flag: psychLib.EARLY_EXIT, rule_version: 1,
    rule: 'closed by hand, then price ran 17.5 more points', measure: 17.5, cost_usd: 437.5 }]);
  const inputs = store.critiqueInputsFor(key);
  assert.strictEqual(inputs.flags.length, 1);
  const out = critLib.critiqueTrade(inputs);
  assert.match(out.against.join(' '), /\$437\.50/, 'and the cost reaches the critique');
  store.close();
});

test('a critique written end to end from the store reads as sentences', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['c9', 'c10'] });
  const out = critLib.critiqueTrade(store.critiqueInputsFor(key));
  store.saveCritique(key, out);
  const got = store.critiqueFor(key);
  assert.ok(got.verdict.length > 0 && got.verdict.length <= critLib.VERDICT_MAX);
  for (const line of got.supports.concat(got.against)) {
    assert.ok(!/unknown|null|undefined|NaN/i.test(line), `filler leaked: "${line}"`);
  }
  store.close();
});

// ── GYM-FLAGS-VIEW: the habit totals a period shows ───────────────────

test('flag totals and the trades behind them are filtered by rule version', () => {
  // While a rule change is being recomputed the table holds rows from both versions. A
  // screen that summed across them would show the old flag beside the new one.
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const a = saveOne(store, { orderIds: ['v1', 'v2'] });
  const b = saveOne(store, { orderIds: ['v3', 'v4'], closeTime: '2026-12-09 09:00:00' });
  store.replaceFlags([a], [{ trade_key: a, flag: 'OLD_NAME', rule_version: 1,
    rule: 'x', measure: 1, cost_usd: 99 }]);
  store.replaceFlags([b], [{ trade_key: b, flag: psychLib.QUICK_REENTRY, rule_version: 2,
    rule: 'you entered 2 minutes after a losing trade closed', measure: 2, cost_usd: 50 }]);

  const v2 = store.flagTotals(undefined, undefined, 2);
  assert.strictEqual(v2.length, 1, 'only the current rules are counted');
  assert.strictEqual(v2[0].flag, psychLib.QUICK_REENTRY);
  assert.strictEqual(v2[0].cost_usd, 50);
  assert.strictEqual(store.flagTotals().length, 2, 'unfiltered still sees both');

  const behind = store.flagTrades(psychLib.QUICK_REENTRY, undefined, undefined, 2);
  assert.strictEqual(behind.length, 1);
  assert.strictEqual(behind[0].trade_key, b);
  assert.strictEqual(behind[0].cost_usd, 50);
  assert.match(behind[0].rule, /2 minutes after/);
  store.close();
});

test('flag totals are confined to the range asked for', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const inRange = saveOne(store, { orderIds: ['w1', 'w2'], sessionDate: '2026-12-11',
    closeTime: '2026-12-11 09:00:00' });
  const outside = saveOne(store, { orderIds: ['w3', 'w4'], sessionDate: '2026-12-08',
    closeTime: '2026-12-08 09:00:00' });
  for (const [k, cost] of [[inRange, 10], [outside, 999]]) {
    store.replaceFlags([k], [{ trade_key: k, flag: psychLib.EARLY_EXIT, rule_version: 2,
      rule: 'x', measure: 1, cost_usd: cost }]);
  }
  const totals = store.flagTotals('2026-12-09', '2026-12-11', 2);
  assert.strictEqual(totals.length, 1);
  assert.strictEqual(totals[0].cost_usd, 10, 'the 12-08 trade is outside the range');
  store.close();
});

test('the flags on each trade come back keyed by trade, for the spreadsheet column', () => {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  const key = saveOne(store, { orderIds: ['x1', 'x2'], sessionDate: '2026-12-11',
    closeTime: '2026-12-11 09:00:00' });
  store.replaceFlags([key], [
    { trade_key: key, flag: psychLib.EARLY_EXIT, rule_version: 2, rule: 'a', measure: 1, cost_usd: 1 },
    { trade_key: key, flag: psychLib.QUICK_REENTRY, rule_version: 2, rule: 'b', measure: 1, cost_usd: 2 },
  ]);
  const byTrade = store.flagsByTrade('2026-12-09', '2026-12-11', 2);
  assert.deepStrictEqual(byTrade[key].sort(), [psychLib.EARLY_EXIT, psychLib.QUICK_REENTRY].sort());
  assert.strictEqual(Object.keys(byTrade).length, 1, 'only trades that have flags appear');
  store.close();
});

// ── GYM-SIGNAL-STORE: the AYN watch's two tables ─────────────────────
//
// The store is the record, not the chart. first_seen_at is written once and never again,
// because the gap between what the indicator said then and what it says now IS the result.

const gymSignal = require(path.join(__dirname, '../../src/shared/gym-signal.js'));

/** One label as the page expression hands it over. */
const label = (over) => ({
  id: 745, slot: 48, barIndex: 286, barTime: 1797253920,
  text: 'Sell@\n7080.25', style: 'ldn', yLoc: 'ab', ...over,
});
const reading = (labels) => ({
  ok: true, symbol: 'CME_MINI:MES1!', resolution: '1', labels,
});

test('a reading is recorded, and a second reading never moves first_seen_at', () => {
  const store = new GymTradeStore(tmpDir());
  const first = gymSignal.compare({ reading: reading([label()]), stored: [], seenAt: 1000 });
  assert.deepStrictEqual(store.recordSignalReading(first),
    { inserted: 1, changed: 0, touched: 1, vanished: 0 });

  // The same label, seen again a minute later, with the chart now quoting a different price.
  const stored = store.signalsFor('CME_MINI:MES1!', '1');
  const second = gymSignal.compare({
    reading: reading([label({ text: 'Sell@\n7081.5' })]), stored, seenAt: 1060,
  });
  const counts = store.recordSignalReading(second);
  assert.strictEqual(counts.inserted, 0, 'the signal is already on record');
  assert.strictEqual(counts.changed, 1);

  const row = store.signalsFor('CME_MINI:MES1!', '1')[0];
  assert.strictEqual(row.first_seen_at, 1000, 'never overwritten');
  assert.strictEqual(row.last_seen_at, 1060, 'but we know we still see it');
  assert.strictEqual(row.price, 7080.25, 'the record keeps what it said FIRST');
  const change = store.signalChanges()[0];
  assert.strictEqual(change.kind, 'PRICE_CHANGED');
  assert.strictEqual(change.old, '7080.25');
  assert.strictEqual(change.new, '7081.5');
  store.close();
});

test('a signal that leaves the chart is marked vanished, not deleted', () => {
  const store = new GymTradeStore(tmpDir());
  store.recordSignalReading(gymSignal.compare({ reading: reading([label()]), stored: [], seenAt: 1000 }));
  const gone = gymSignal.compare({
    reading: reading([]), stored: store.signalsFor('CME_MINI:MES1!', '1'), seenAt: 1060,
  });
  assert.deepStrictEqual(store.recordSignalReading(gone),
    { inserted: 0, changed: 1, touched: 0, vanished: 1 });
  const row = store.signalsFor('CME_MINI:MES1!', '1')[0];
  assert.strictEqual(row.status, 'vanished');
  assert.strictEqual(row.side, 'SELL', 'the evidence is kept exactly as recorded');
  assert.strictEqual(store.signalChanges()[0].kind, 'VANISHED');

  // And when it comes back, it is the same row with a REAPPEARED line beside it.
  const back = gymSignal.compare({
    reading: reading([label()]), stored: store.signalsFor('CME_MINI:MES1!', '1'), seenAt: 1120,
  });
  store.recordSignalReading(back);
  assert.strictEqual(store.signalsFor('CME_MINI:MES1!', '1').length, 1);
  assert.strictEqual(store.signalsFor('CME_MINI:MES1!', '1')[0].status, 'live');
  assert.strictEqual(store.signalChanges()[0].kind, 'REAPPEARED');
  store.close();
});

test('a failed read writes nothing at all', () => {
  const store = new GymTradeStore(tmpDir());
  store.recordSignalReading(gymSignal.compare({ reading: reading([label()]), stored: [], seenAt: 1000 }));
  const blind = gymSignal.compare({
    reading: { ok: false, error: 'AYN study not on this chart' },
    stored: store.signalsFor('CME_MINI:MES1!', '1'), seenAt: 1060,
  });
  assert.deepStrictEqual(store.recordSignalReading(blind),
    { inserted: 0, changed: 0, touched: 0, vanished: 0 });
  const row = store.signalsFor('CME_MINI:MES1!', '1')[0];
  assert.strictEqual(row.status, 'live', 'we could not look — that is not a disappearance');
  assert.strictEqual(store.signalChanges().length, 0);
  store.close();
});

test('the two tables survive reopening the database, like every other gym table', () => {
  const dir = tmpDir();
  const first = new GymTradeStore(dir);
  first.recordSignalReading(gymSignal.compare({ reading: reading([label()]), stored: [], seenAt: 1000 }));
  first.close();
  const again = new GymTradeStore(dir);
  assert.deepStrictEqual(again.signalCounts(), { signals: 1, live: 1, vanished: 0, changes: 0 });
  again.close();
});
