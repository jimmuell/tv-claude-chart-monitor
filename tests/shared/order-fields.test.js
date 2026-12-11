'use strict';

// GYM-EXIT-CAPTURE — carrying each paper fill's order back with it.
//
// The whole point is that this cannot be done later: ordersHistory() keeps 100 rows and
// paper-fills.json has only ever stored orderId, so an order not captured at fill time is
// gone. These tests cover the four cases that decide whether the capture is trustworthy —
// order live, order only in history, order missing, and the decoded enum numbering having
// moved under us.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const of = require(path.join(__dirname, '../../src/shared/order-fields.js'));

/** An execution as allExecutions() returns one — orderId and nothing else useful. */
const exec = (over) => ({
  id: '2829519214', orderId: '3927639185', symbol: 'CME_MINI:MESZ2026',
  side: -1, qty: 5, price: 7121.25, time: 1797006680000,
  commission: null, pointValue: 5, ...over,
});

/** An order as orders()/ordersHistory() returns one. */
const order = (over) => ({
  id: '3927639185', symbol: 'CME_MINI:MESZ2026', side: -1, qty: 5,
  type: 2, status: 2, avgPrice: 7121.25, ...over,
});

// ── The four lookup cases ───────────────────────────────────────────────

test('an order still in orders() is found and copied onto the fill', () => {
  const [row] = of.attachOrderFields([exec()], [order({ type: 2, status: 2 })], []);
  assert.strictEqual(row.orderType, 2);
  assert.strictEqual(row.orderStatus, 2);
  assert.strictEqual(row.parentType, null);
  assert.strictEqual(row.orderTypeSuspect, undefined);
  // and nothing the execution already carried is lost
  assert.strictEqual(row.price, 7121.25);
  assert.strictEqual(row.orderId, '3927639185');
});

test('an order only in ordersHistory() is found there', () => {
  const [row] = of.attachOrderFields([exec()], [], [order({ type: 1, limitPrice: 7123 })]);
  assert.strictEqual(row.orderType, 1);
  assert.strictEqual(row.limitPrice, 7123);
});

test('a missing order leaves the fields null and never throws', () => {
  const [row] = of.attachOrderFields([exec({ orderId: 'nope' })], [order()], [order()]);
  for (const f of of.ORDER_FIELDS) assert.strictEqual(row[f], null, f);
  assert.strictEqual(row.price, 7121.25, 'the execution itself survives intact');
});

test('a bracket exit keeps its parentType, which is what makes it a bracket', () => {
  // Real shape from the probe: a take-profit attached to the position.
  const [row] = of.attachOrderFields([exec()], [order({
    type: 1, status: 2, limitPrice: 7046.25, parentId: 'CME_MINI:MESZ2026', parentType: 2,
  })], []);
  assert.strictEqual(row.orderType, 1);
  assert.strictEqual(row.parentType, 2);
  assert.strictEqual(row.limitPrice, 7046.25);
});

test('orders() wins when the same id is in both lists', () => {
  const [row] = of.attachOrderFields([exec()],
    [order({ status: 2, avgPrice: 7121.25 })],
    [order({ status: 1 })]);
  assert.strictEqual(row.orderStatus, 2, 'the live copy is the current one');
});

// ── The invariant that proves the decoded numbering still holds ─────────

test('a limit order with no limit price is flagged, not believed', () => {
  const [row] = of.attachOrderFields([exec()], [order({ type: 1, limitPrice: undefined })], []);
  assert.strictEqual(row.orderTypeSuspect, true);
  assert.strictEqual(row.orderType, 1, 'the raw value is still stored, exactly as it arrived');
  assert.strictEqual(row.limitPrice, null);
  assert.deepStrictEqual(of.suspectRows([row]).length, 1);
});

test('a stop order with no stop price is flagged', () => {
  for (const type of [3, 4]) {
    const [row] = of.attachOrderFields([exec()], [order({ type })], []);
    assert.strictEqual(row.orderTypeSuspect, true, `type ${type}`);
    assert.strictEqual(row.orderType, type);
  }
});

test('a market order carrying a price limit is flagged — that is not a market order', () => {
  const [row] = of.attachOrderFields([exec()], [order({ type: 2, limitPrice: 7000 })], []);
  assert.strictEqual(row.orderTypeSuspect, true);
});

test('the orders seen in the wild all pass the invariant', () => {
  // The three real shapes GYM-EXIT-PROBE measured, which must never be flagged.
  const rows = of.attachOrderFields(
    [exec({ orderId: 'm' }), exec({ orderId: 'l' }), exec({ orderId: 's' })],
    [
      order({ id: 'm', type: 2, status: 2, avgPrice: 7121.25 }),
      order({ id: 'l', type: 1, status: 2, limitPrice: 7046.25, parentType: 2 }),
      order({ id: 's', type: 3, status: 2, stopPrice: 7088.5, avgPrice: 7090 }),
    ], []);
  assert.strictEqual(of.suspectRows(rows).length, 0);
  assert.deepStrictEqual(rows.map(r => r.orderType), [2, 1, 3]);
});

// ── Shape and safety ────────────────────────────────────────────────────

test('rubbish in gives nothing out, and never a throw', () => {
  assert.deepStrictEqual(of.attachOrderFields(null, null, null), []);
  assert.deepStrictEqual(of.attachOrderFields([], [order()], []), []);
  assert.deepStrictEqual(of.attachOrderFields([null, undefined], [], []), []);
  const [row] = of.attachOrderFields([exec({ orderId: null })], [order()], []);
  assert.strictEqual(row.orderType, null);
  // Orders with no id must not become a key of "undefined" that everything matches.
  const [row2] = of.attachOrderFields([exec({ orderId: 'x' })], [{ type: 1 }], []);
  assert.strictEqual(row2.orderType, null);
});

test('the execution is copied, not mutated — the journal keeps what it was given', () => {
  const original = exec();
  const [row] = of.attachOrderFields([original], [order()], []);
  assert.strictEqual(original.orderType, undefined, 'the input is untouched');
  assert.notStrictEqual(row, original);
});

test('orderFieldsOf pulls exactly the stored fields, defaulting to null', () => {
  const [row] = of.attachOrderFields([exec()], [order({ type: 1, limitPrice: 7123 })], []);
  assert.deepStrictEqual(of.orderFieldsOf(row),
    { orderType: 1, orderStatus: 2, parentType: null, limitPrice: 7123, stopPrice: null });
  assert.deepStrictEqual(of.orderFieldsOf({}),
    { orderType: null, orderStatus: null, parentType: null, limitPrice: null, stopPrice: null });
  assert.deepStrictEqual(of.orderFieldsOf(null),
    { orderType: null, orderStatus: null, parentType: null, limitPrice: null, stopPrice: null });
});

// ── The page runs this exact source, not a copy of it ───────────────────

test('the injected source is the same function the tests just exercised', () => {
  assert.ok(of.ATTACH_ORDER_FIELDS_FN.startsWith('function attachOrderFields'));
  // Compile the string the page will run and put it through the same case.
  // Safe, and the same pattern price-poll.test.js uses: the only thing interpolated is a
  // function's own toString() from our own module — no caller input reaches it, and this
  // is test-only code. Compiling it is the point: it proves the page gets working source.
  const fromSource = new Function(`${of.ATTACH_ORDER_FIELDS_FN}; return attachOrderFields;`)();
  const [row] = fromSource([exec()], [order({ type: 1, limitPrice: 7123 })], []);
  assert.strictEqual(row.orderType, 1);
  assert.strictEqual(row.limitPrice, 7123);
  // No closure over module scope: it must not reference anything outside itself.
  assert.ok(!/ORDER_TYPE_NAMES|ORDER_FIELDS|require\(/.test(of.ATTACH_ORDER_FIELDS_FN),
    'a reference to module scope would throw once injected into the page');
});

// ── The journal carries the fields through without knowing about them ───

test('a new fill stores the captured order fields; old fills are left alone', () => {
  const journalLib = require(path.join(__dirname, '../../src/shared/paper-journal.js'));
  const withFields = of.attachOrderFields([exec({ id: 'new1' })],
    [order({ type: 1, status: 2, limitPrice: 7123, parentType: 2 })], []);

  // A journal that already holds a fill captured BEFORE this feature existed.
  const before = {
    version: 1, mode: 'paper', account: '7151291',
    segments: [{ index: 0 }],
    fills: [{ execId: 'old1', segment: 0, firstSeenAt: 1, execution: exec({ id: 'old1' }) }],
    resets: [], lastBalance: null,
  };
  const out = journalLib.observe(before, {
    at: 1797006680000, paperMode: true, brokerId: 'paper', account: '7151291',
    executionsAvailable: true,
    executions: [exec({ id: 'old1' }), ...withFields],
  });
  const stored = out.journal.fills.find(f => f.execId === 'new1');
  assert.ok(stored, 'the new fill is journaled');
  assert.strictEqual(stored.execution.orderType, 1);
  assert.strictEqual(stored.execution.parentType, 2);
  assert.strictEqual(stored.execution.limitPrice, 7123);

  const old = out.journal.fills.find(f => f.execId === 'old1');
  assert.strictEqual(old.execution.orderType, undefined,
    'a fill written before the capture existed is not rewritten');
  assert.strictEqual(old.firstSeenAt, 1, 'and keeps everything it had');
});

// ── GYM-BRACKET-FIX: the order index, and the precedence that broke it ──
//
// Measured live on 2026-12-11: every bracket order appears in BOTH orders() and
// ordersHistory(), and the history copy has parentType stripped — 13 of 33 live orders
// carry one, 0 of 100 history rows do. So an index that lets history win reports every
// bracket as "not a bracket", which is exactly what exit_bracket did.

test('an order in both lists keeps the LIVE copy, which is the one with the bracket link', () => {
  const live = [order({ id: 'b1', type: 1, limitPrice: 7046.25, parentType: 2 })];
  const stale = [order({ id: 'b1', type: 1, limitPrice: 7046.25 })];   // history: no parentType
  const index = of.buildOrderTypeIndex(live, stale);
  assert.deepStrictEqual(index.b1, { orderType: 1, parentType: 2 },
    'history must never overwrite a live order that knows its parent');
});

test('an order only in history is still indexed, just without a parent', () => {
  const index = of.buildOrderTypeIndex([], [order({ id: 'h1', type: 2 })]);
  assert.deepStrictEqual(index.h1, { orderType: 2, parentType: null });
});

test('the real 2026-12-11 shape: five brackets, each in both lists', () => {
  const ids = ['3926886270', '3926917655', '3927132962', '3927261315', '3927394356'];
  const live = ids.map(id => order({ id, type: 1, limitPrice: 7046.25, parentType: 2 }));
  const stale = ids.map(id => order({ id, type: 1, limitPrice: 7046.25 }));
  const index = of.buildOrderTypeIndex(live, stale);
  for (const id of ids) {
    assert.strictEqual(index[id].parentType, 2, `${id} must still know it was a bracket`);
  }
});

test('orders without a usable type are left out of the index entirely', () => {
  const index = of.buildOrderTypeIndex(
    [order({ id: 'ok', type: 2 }), order({ id: 'notype', type: undefined }), null],
    [{ id: null, type: 1 }]);
  assert.deepStrictEqual(Object.keys(index), ['ok']);
});

test('the index builder is injectable too — the page runs this exact source', () => {
  assert.ok(of.BUILD_ORDER_TYPE_INDEX_FN.startsWith('function buildOrderTypeIndex'));
  assert.ok(!/ORDER_FIELDS|require\(/.test(of.BUILD_ORDER_TYPE_INDEX_FN),
    'module scope would throw once injected into the page');
});

test('rubbish in gives an empty index, never a throw', () => {
  assert.deepStrictEqual(of.buildOrderTypeIndex(null, null), {});
  assert.deepStrictEqual(of.buildOrderTypeIndex(undefined, undefined), {});
});
