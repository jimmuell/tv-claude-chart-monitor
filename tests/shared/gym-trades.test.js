'use strict';

// GYM-TRADE-STORE — selecting and keying the closed paper trades that get written down.
// The SQLite half is tested under Electron (gym-trade-store.electron.test.js); everything
// that decides WHAT gets stored lives here, where plain `npm test` can run it.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const gym = require(path.join(__dirname, '../../src/shared/gym-trades.js'));

/** A closed round trip shaped exactly as paper-journal's priceAll emits one. */
function trade(over) {
  return {
    id: 1, status: 'CLOSED', direction: 'long', sessionDate: '2026-12-09',
    openSessionDate: '2026-12-09', crossesBoundary: false,
    openTime: '2026-12-09 07:15:03', closeTime: '2026-12-09 07:46:02',
    entryQty: 5, exitQty: 5, avgEntry: 7246.5, avgExit: 7252.25,
    maxPositionSize: 5, contractSides: 10, gross: 143.75, fees: 5.9, net: 137.85,
    orderIds: ['3914422717', '3914569439'], fillCount: 2,
    paperSegment: 0, endedByReset: false,
    ...over,
  };
}

// ── Only finished trades are written down ───────────────────────────────

test('an open trade is not stored — it has no result yet to store', () => {
  const rows = gym.rowsFrom({ trades: [trade({ status: 'OPEN', closeTime: null })] }, '7151291');
  assert.deepStrictEqual(rows, []);
});

test('a closed trade becomes exactly one row', () => {
  const rows = gym.rowsFrom({ trades: [trade()] }, '7151291');
  assert.strictEqual(rows.length, 1);
  const r = rows[0];
  assert.strictEqual(r.side, 'long');
  assert.strictEqual(r.contracts, 5);
  assert.strictEqual(r.entry_time, '2026-12-09 07:15:03');
  assert.strictEqual(r.entry_price, 7246.5);
  assert.strictEqual(r.exit_time, '2026-12-09 07:46:02');
  assert.strictEqual(r.exit_price, 7252.25);
  assert.strictEqual(r.gross_pnl, 143.75);
  assert.strictEqual(r.fees, 5.9);
  assert.strictEqual(r.net_pnl, 137.85);
  assert.strictEqual(r.session_date, '2026-12-09');
  assert.strictEqual(r.account, '7151291');
  assert.strictEqual(r.paper_segment, 0);
});

test('a mixture stores the closed ones and leaves the open one alone', () => {
  const rows = gym.rowsFrom({ trades: [
    trade({ orderIds: ['a1', 'a2'] }),
    trade({ status: 'OPEN', closeTime: null, orderIds: ['b1'] }),
    trade({ orderIds: ['c1', 'c2'] }),
  ] }, 'acct');
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual(rows.map(r => r.trade_key), ['acct|0|a1-a2', 'acct|0|c1-c2']);
});

// ── The key is stable, which is what stops duplicates ───────────────────

test('the key survives priceAll renumbering its trades', () => {
  // priceAll numbers 1..n on every call, so `id` renumbers the moment a fill arrives.
  const a = gym.tradeKey(trade({ id: 1 }), '7151291', 0);
  const b = gym.tradeKey(trade({ id: 47 }), '7151291', 0);
  assert.strictEqual(a, b);
});

test('the same trade priced twice yields the same key, so it cannot be stored twice', () => {
  const once  = gym.rowsFrom({ trades: [trade()] }, '7151291');
  const twice = gym.rowsFrom({ trades: [trade()] }, '7151291');
  assert.strictEqual(once[0].trade_key, twice[0].trade_key);
});

test('one call cannot emit the same key twice', () => {
  const rows = gym.rowsFrom({ trades: [trade(), trade()] }, '7151291');
  assert.strictEqual(rows.length, 1, 'the duplicate is collapsed before the table sees it');
});

test('different trades get different keys', () => {
  const keys = new Set([
    gym.tradeKey(trade({ orderIds: ['1', '2'] }), 'a', 0),
    gym.tradeKey(trade({ orderIds: ['3', '4'] }), 'a', 0),
    gym.tradeKey(trade({ orderIds: ['1', '2'] }), 'b', 0),   // different account
    gym.tradeKey(trade({ orderIds: ['1', '2'] }), 'a', 1),   // different segment
  ]);
  assert.strictEqual(keys.size, 4);
});

test('a journal with no order ids still gets a stable key from the trade itself', () => {
  const t = trade({ orderIds: [] });
  const k1 = gym.tradeKey(t, 'a', 0);
  const k2 = gym.tradeKey({ ...t, id: 99 }, 'a', 0);
  assert.strictEqual(k1, k2);
  assert.ok(k1.includes('2026-12-09 07:46:02'), `got ${k1}`);
  // And two genuinely different trades still differ.
  assert.notStrictEqual(k1, gym.tradeKey({ ...t, avgExit: 7260 }, 'a', 0));
});

// ── A reset starts a segment, it does not erase one ─────────────────────

test('a reset cannot make a new trade collide with one from before it', () => {
  // TradingView restarts its own numbering after a paper reset, so the segment is in the
  // key: the first trade of segment 1 must never overwrite the first of segment 0.
  const before = gym.toRow(trade({ paperSegment: 0, orderIds: ['x1', 'x2'] }), 'acct', 0);
  const after  = gym.toRow(trade({ paperSegment: 1, orderIds: ['x1', 'x2'] }), 'acct', 1);
  assert.notStrictEqual(before.trade_key, after.trade_key);
  assert.strictEqual(before.paper_segment, 0);
  assert.strictEqual(after.paper_segment, 1);
});

test('a trade that ended in a reset is recorded as such, and still stored', () => {
  const rows = gym.rowsFrom({ trades: [trade({ endedByReset: true })] }, 'acct');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].ended_by_reset, 1);
});

// ── Rubbish in ──────────────────────────────────────────────────────────

test('nothing to price gives nothing to store, and never a throw', () => {
  for (const bad of [null, undefined, {}, { trades: null }, { trades: [] }, { trades: [null] }]) {
    assert.deepStrictEqual(gym.rowsFrom(bad, 'acct'), [], JSON.stringify(bad));
  }
});

test('the column list and a row agree, so the insert cannot drift from the table', () => {
  const row = gym.toRow(trade(), 'acct', 0);
  assert.deepStrictEqual(Object.keys(row).sort(), gym.COLUMNS.slice().sort());
});

// ── GYM-EXIT-TYPE: how the trade ended ─────────────────────────────────
//
// The label is the ORDER TYPE of the closing execution — Market means Jim pressed the
// button, Stop means the stop did it, Limit means price reached his target. "unknown" is
// a real answer: 78 of 158 executions were already past TradingView's 100-order window
// when this was built, and a guess dressed as a label is worse than an honest blank.

const withIds = (ids, over) => trade({ orderIds: ids, ...over });

test('a market close is by hand', () => {
  const out = gym.classifyExit({ orderType: 2, parentType: null });
  assert.strictEqual(out.exit_type, 'by_hand');
  assert.strictEqual(out.exit_order_type, 2);
  assert.strictEqual(out.exit_bracket, 0);
  assert.strictEqual(out.exit_source, 'journal');
});

test('a stop close is a stop, whether plain or stop-limit', () => {
  for (const t of [3, 4]) {
    assert.strictEqual(gym.classifyExit({ orderType: t }).exit_type, 'stop', `type ${t}`);
  }
});

test('a limit close is a target, and a position-attached one is a bracket', () => {
  const plain = gym.classifyExit({ orderType: 1, parentType: null });
  assert.strictEqual(plain.exit_type, 'target');
  assert.strictEqual(plain.exit_bracket, 0);
  const bracket = gym.classifyExit({ orderType: 1, parentType: 2 });
  assert.strictEqual(bracket.exit_type, 'target');
  assert.strictEqual(bracket.exit_bracket, 1, 'parentType 2 means attached to the position');
});

test('no order data is unknown, with no bracket claim and no source', () => {
  for (const bad of [null, undefined, {}, { orderType: null }, { orderType: 'market' }]) {
    const out = gym.classifyExit(bad);
    assert.strictEqual(out.exit_type, 'unknown', JSON.stringify(bad));
    assert.strictEqual(out.exit_order_type, null);
    assert.strictEqual(out.exit_bracket, null, 'an unknown exit must not claim it was a bracket');
    assert.strictEqual(out.exit_source, 'none');
  }
});

test('an order type nobody has seen is unknown, not quietly bucketed', () => {
  const out = gym.classifyExit({ orderType: 9 });
  assert.strictEqual(out.exit_type, 'unknown');
  assert.strictEqual(out.exit_order_type, 9, 'the raw number is still kept for the audit');
});

test('the closing order is the last one the trade touched', () => {
  assert.strictEqual(gym.closingOrderId(withIds(['a', 'b', 'c'])), 'c');
  assert.strictEqual(gym.closingOrderId(withIds(['only'])), 'only');
  assert.strictEqual(gym.closingOrderId(withIds([])), null);
  assert.strictEqual(gym.closingOrderId(null), null);
});

test('the journal index holds only fills that actually carry a type', () => {
  const index = gym.orderFieldsFromJournal({ fills: [
    { execution: { orderId: 'new', orderType: 1, parentType: 2 } },
    { execution: { orderId: 'old' } },                       // captured before the feature
    { execution: { orderId: 'nulltype', orderType: null } },
    { execution: { orderId: null, orderType: 2 } },
  ] });
  assert.deepStrictEqual(Object.keys(index), ['new']);
  assert.deepStrictEqual(index.new, { orderType: 1, parentType: 2 });
  assert.deepStrictEqual(gym.orderFieldsFromJournal(null), {});
});

test('the journal is preferred, and the live window rescues what it cannot answer', () => {
  const journal = { c1: { orderType: 2, parentType: null } };
  const live    = { c1: { orderType: 1, parentType: 2 }, c2: { orderType: 3, parentType: null } };

  const fromJournal = gym.exitFor(withIds(['e1', 'c1']), journal, live);
  assert.strictEqual(fromJournal.exit_type, 'by_hand');
  assert.strictEqual(fromJournal.exit_source, 'journal', 'what was stored at fill time wins');

  const rescued = gym.exitFor(withIds(['e2', 'c2']), journal, live);
  assert.strictEqual(rescued.exit_type, 'stop');
  assert.strictEqual(rescued.exit_source, 'live_window', 'this is the 100-order window being used');

  const gone = gym.exitFor(withIds(['e3', 'c3']), journal, live);
  assert.strictEqual(gone.exit_type, 'unknown');
  assert.strictEqual(gone.exit_source, 'none');
});

test("today's twelve exits label the way the probe read them by hand", () => {
  // GYM-EXIT-PROBE classified 2026-12-11's exits from the same two fields. Same inputs,
  // same answers — this is the probe's table turned into an assertion.
  const live = {
    m1: { orderType: 2, parentType: null }, m2: { orderType: 2, parentType: null },
    m3: { orderType: 2, parentType: null }, m4: { orderType: 2, parentType: null },
    m5: { orderType: 2, parentType: null },
    l1: { orderType: 1, parentType: null }, l2: { orderType: 1, parentType: null },
    l3: { orderType: 1, parentType: null },
    b1: { orderType: 1, parentType: 2 }, b2: { orderType: 1, parentType: 2 },
    b3: { orderType: 1, parentType: 2 }, b4: { orderType: 1, parentType: 2 },
  };
  const labels = Object.keys(live).map(id => gym.exitFor(withIds(['open', id]), null, live));
  const byType = labels.reduce((m, l) => { m[l.exit_type] = (m[l.exit_type] || 0) + 1; return m; }, {});
  assert.deepStrictEqual(byType, { by_hand: 5, target: 7 });
  assert.strictEqual(labels.filter(l => l.exit_bracket === 1).length, 4);
  assert.strictEqual(labels.filter(l => l.exit_type === 'stop').length, 0,
    'no stop exits that morning, and none must be invented');
});

test('with nothing consulted a trade is left UNLABELLED, not called unknown', () => {
  // The 2026-12-11 bug: the startup backfill ran before the live feed's first read, both
  // indexes were empty, and all 87 rows were written "unknown". A label is never revised,
  // so that froze every one of them wrong. "Unknown" is a conclusion — it means a window
  // was looked at and did not hold the order — so with no window there is no conclusion.
  assert.strictEqual(gym.exitFor(withIds(['e', 'c']), null, null), null);
  assert.strictEqual(gym.exitFor(withIds(['e', 'c']), {}, {}), null);
  assert.strictEqual(gym.exitFor(withIds(['e', 'c']), {}, null), null);
});

test('with a window that genuinely lacks the order, unknown IS the answer', () => {
  const out = gym.exitFor(withIds(['e', 'gone']), null, { somethingElse: { orderType: 2 } });
  assert.strictEqual(out.exit_type, 'unknown');
  assert.strictEqual(out.exit_source, 'none');
});

test('a trade with no closing order id is never labelled from a window it is not in', () => {
  assert.strictEqual(gym.exitFor(withIds([]), null, { a: { orderType: 2 } }), null);
});
