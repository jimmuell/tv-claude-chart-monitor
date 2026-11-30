'use strict';

// The live order feed: broker gating, shape detection and the conversion from
// TradingView executions to the engine's fills.
//
// Every payload here is SYNTHETIC and paper-shaped — the field names and value
// encodings are the ones TVCM-25 measured on the paper broker, but no real trade
// row is in this file. The AMP shape is unproven, which is exactly why
// detectExecutionShape() exists and is tested hard.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const lf = require(path.join(__dirname, '../../src/shared/live-feed.js'));
const { analyseFills } = require(path.join(__dirname, '../../src/shared/order-history.js'));
// TVCM-54 drives the whole path — feed, merge, menu bar — from one real AMP payload.
const { mergePnl, mergedToImportState } = require(path.join(__dirname, '../../src/shared/pnl-merge.js'));
const { trayTitle } = require(path.join(__dirname, '../../src/shared/tray-title.js'));
const { brokerAvailability, detectExecutionShape, executionsToFills,
        analyseExecutions, liveFeedExpression,
        REQUIRED_EXECUTION_FIELDS } = lf;

/** One synthetic execution in the shape the paper broker returns. */
function exec(over = {}) {
  return {
    id: '2688261817', orderId: '3720527804', symbol: 'CME_MINI:MES1!',
    price: 7734.5, qty: 5, side: -1,
    time: Date.parse('2026-10-26T15:07:25Z'),   // 10:07:25 CT
    commission: null, currencyRate: 1, pointValue: 5,
    ...over,
  };
}

// ── Broker gating ─────────────────────────────────────────────────────────
// Off = live, reads only when _brokerId is "amp". On = paper, only when "paper".

test('live mode reads the AMP account and nothing else', () => {
  const a = brokerAvailability('amp', false);
  assert.strictEqual(a.available, true);
  assert.strictEqual(a.state, 'ok');
  assert.strictEqual(a.errorCode, null);
  assert.strictEqual(a.warn, false);
});

test('paper mode reads the paper account and nothing else', () => {
  const a = brokerAvailability('paper', true);
  assert.strictEqual(a.available, true);
  assert.strictEqual(a.state, 'ok');
  assert.strictEqual(a.warn, false);
});

test('replay is "not available", not an error — no code and no warning marker', () => {
  for (const paper of [false, true]) {
    const a = brokerAvailability('replaybroker', paper);
    assert.strictEqual(a.available, false, 'replay must never be read');
    assert.strictEqual(a.state, 'replay');
    assert.strictEqual(a.errorCode, null, 'replay is a normal state, not a fault');
    assert.strictEqual(a.warn, false, 'replay must not put a warning in the menu bar');
    assert.match(a.reason, /replay/i);
  }
});

test('an account that does not match the toggle warns, and says which way to switch', () => {
  const live = brokerAvailability('paper', false);   // toggle off, TradingView on paper
  assert.strictEqual(live.available, false);
  assert.strictEqual(live.state, 'mismatch');
  assert.strictEqual(live.errorCode, 'TVCM-LF-ACCOUNT-MISMATCH');
  assert.strictEqual(live.warn, true);
  assert.match(live.switchHint, /paper mode on|switch TradingView to.*AMP/i);

  const paper = brokerAvailability('amp', true);     // toggle on, TradingView on AMP
  assert.strictEqual(paper.available, false);
  assert.strictEqual(paper.state, 'mismatch');
  assert.strictEqual(paper.errorCode, 'TVCM-LF-ACCOUNT-MISMATCH');
  assert.strictEqual(paper.warn, true);
  assert.match(paper.switchHint, /paper mode off|switch TradingView to.*paper/i);
});

test('an unrecognised broker id does nothing and warns', () => {
  for (const id of ['tradestation', 'DUMMY', 'amp_live', '']) {
    const a = brokerAvailability(id, false);
    assert.strictEqual(a.available, false, `must not read broker ${JSON.stringify(id)}`);
    assert.strictEqual(a.state, id === '' ? 'absent' : 'unknown');
    assert.strictEqual(a.errorCode, id === '' ? 'TVCM-LF-NO-BROKER' : 'TVCM-LF-UNKNOWN-BROKER');
    assert.strictEqual(a.warn, true);
  }
});

test('a missing broker id is never read as "probably fine"', () => {
  for (const id of [null, undefined]) {
    const a = brokerAvailability(id, false);
    assert.strictEqual(a.available, false);
    assert.strictEqual(a.errorCode, 'TVCM-LF-NO-BROKER');
    assert.strictEqual(a.warn, true);
  }
});

// ── Shape detection ───────────────────────────────────────────────────────
// The AMP adapter is unproven. If it does not look like what we measured, the
// feed must say "can't read this TradingView version" rather than guess.

test('the paper shape we measured is accepted', () => {
  const r = detectExecutionShape([exec(), exec({ id: '2', orderId: '2' })]);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.missing, []);
  assert.deepStrictEqual(r.badTypes, []);
});

test('every field the conversion depends on is required', () => {
  assert.deepStrictEqual(REQUIRED_EXECUTION_FIELDS.slice().sort(),
    ['id', 'orderId', 'price', 'qty', 'side', 'symbol', 'time']);
  for (const field of REQUIRED_EXECUTION_FIELDS) {
    const bad = exec();
    delete bad[field];
    const r = detectExecutionShape([bad]);
    assert.strictEqual(r.ok, false, `a payload with no ${field} must be refused`);
    assert.ok(r.missing.includes(field), `${field} should be reported missing: ${JSON.stringify(r.missing)}`);
  }
});

test('a field of the wrong type is refused as loudly as a missing one', () => {
  const r = detectExecutionShape([exec({ price: '7734.5', qty: '5', time: '2026-10-26' })]);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.badTypes.slice().sort(), ['price', 'qty', 'time']);
});

test('an empty list is a shape we cannot judge, not a broken one', () => {
  const r = detectExecutionShape([]);
  assert.strictEqual(r.ok, true, 'no executions is a normal flat day, not a bad version');
  assert.strictEqual(r.sampled, 0);
});

test('something that is not an array at all is refused', () => {
  for (const v of [null, undefined, {}, 'nope', 7]) {
    const r = detectExecutionShape(v);
    assert.strictEqual(r.ok, false, `${JSON.stringify(v)} must be refused`);
    assert.strictEqual(r.notAnArray, true);
  }
});

test('pointValue is noted when absent but does not fail the shape', () => {
  const noPv = exec(); delete noPv.pointValue;
  const r = detectExecutionShape([noPv]);
  assert.strictEqual(r.ok, true, 'the fee model supplies a point value, so this is survivable');
  assert.strictEqual(r.pointValueMissing, true);
});

// ── Conversion to engine fills ────────────────────────────────────────────

test('an execution becomes a fill the engine already knows how to price', () => {
  const { fills, skipped } = executionsToFills([exec()]);
  assert.deepStrictEqual(skipped, []);
  assert.strictEqual(fills.length, 1);
  assert.deepStrictEqual(fills[0], {
    orderId:     '3720527804',
    symbol:      'CME_MINI:MES1!',
    side:        'Sell',
    qty:         5,
    price:       7734.5,
    fillTime:    '2026-10-26 10:07:25',
    sessionDate: '2026-10-26',
    status:      'Filled',
    orderType:   '',
    source:      'live-feed',
    line:        0,
  });
});

test('side is decoded the way TradingView encodes it, and nothing else is guessed', () => {
  assert.strictEqual(executionsToFills([exec({ side: 1 })]).fills[0].side, 'Buy');
  assert.strictEqual(executionsToFills([exec({ side: -1 })]).fills[0].side, 'Sell');
  const odd = executionsToFills([exec({ side: 0 })]);
  assert.strictEqual(odd.fills.length, 0, 'an unknown side must never be guessed as Buy');
  assert.strictEqual(odd.skipped[0].reason.startsWith('TVCM-LF-BAD-EXECUTION'), true);
});

test('a fill after 17:00 CT belongs to the next session, exactly as the CSV path says', () => {
  // 2026-11-08 17:00:20 CT -> session 2026-11-09
  const late = exec({ time: Date.parse('2026-11-08T23:00:20Z') });
  const f = executionsToFills([late]).fills[0];
  assert.strictEqual(f.fillTime, '2026-11-08 17:00:20');
  assert.strictEqual(f.sessionDate, '2026-11-09');
});

test('several executions of one order become the single fill the CSV would have shown', () => {
  // A 5-lot that filled 2 then 3, which the CSV reports as one row: qty 5 at the
  // weighted average, timed when the order finished.
  const { fills } = executionsToFills([
    exec({ id: 'x1', orderId: 'O1', side: 1, qty: 2, price: 7000, time: Date.parse('2026-11-12T15:00:00Z') }),
    exec({ id: 'x2', orderId: 'O1', side: 1, qty: 3, price: 7010, time: Date.parse('2026-11-12T15:00:05Z') }),
  ]);
  assert.strictEqual(fills.length, 1, 'partial fills of one order must not become two orders');
  assert.strictEqual(fills[0].qty, 5);
  assert.strictEqual(fills[0].price, 7006);            // (2*7000 + 3*7010) / 5
  assert.strictEqual(fills[0].fillTime, '2026-11-12 09:00:05', 'timed when the order finished');
  assert.strictEqual(fills[0].executionCount, undefined, 'the fill shape stays exactly the CSV shape');
});

test('a partial fill on each side of one order keeps them apart', () => {
  const { fills, skipped } = executionsToFills([
    exec({ id: 'x1', orderId: 'O1', side: 1,  qty: 2, price: 7000 }),
    exec({ id: 'x2', orderId: 'O1', side: -1, qty: 3, price: 7010 }),
  ]);
  assert.strictEqual(fills.length, 0, 'one order cannot be both bought and sold');
  assert.strictEqual(skipped.length, 1);
  assert.match(skipped[0].reason, /TVCM-LF-BAD-EXECUTION.*side/i);
});

test('a duplicate execution id is counted once, however often it is polled', () => {
  const { fills } = executionsToFills([exec({ id: 'dup' }), exec({ id: 'dup' })]);
  assert.strictEqual(fills.length, 1);
  assert.strictEqual(fills[0].qty, 5, 'a repeated execution doubled the quantity');
});

test('an unusable execution is dropped with a reason, and the rest still convert', () => {
  const { fills, skipped } = executionsToFills([
    exec({ id: 'good', orderId: 'G' }),
    exec({ id: 'bad', orderId: 'B', qty: 0 }),
    exec({ id: 'bad2', orderId: 'B2', price: NaN }),
    exec({ id: 'bad3', orderId: 'B3', time: -1 }),
  ]);
  assert.strictEqual(fills.length, 1);
  assert.strictEqual(fills[0].orderId, 'G');
  assert.strictEqual(skipped.length, 3, JSON.stringify(skipped));
});

test('an empty execution list converts to no fills and no complaints', () => {
  assert.deepStrictEqual(executionsToFills([]), { fills: [], skipped: [] });
});

// ── Through the engine ────────────────────────────────────────────────────

test('a round trip through the real engine prices exactly as the CSV path does', () => {
  const r = analyseExecutions([
    exec({ id: 'a', orderId: 'A', side: 1,  qty: 1, price: 7000, time: Date.parse('2026-11-12T15:00:00Z') }),
    exec({ id: 'b', orderId: 'B', side: -1, qty: 1, price: 7010, time: Date.parse('2026-11-12T16:00:00Z') }),
  ]);
  assert.strictEqual(r.sessions.length, 1);
  const s = r.sessions[0];
  assert.strictEqual(s.sessionDate, '2026-11-12');
  assert.strictEqual(s.grossPnl, 50);        // 10 pts x 1 x $5
  assert.strictEqual(s.contractSides, 2);
  assert.strictEqual(s.fees, 1.18);          // $0.59 per contract per side
  assert.strictEqual(s.netPnl, 48.82);
});

test('paper commissions are null, so fees still come from the rate and never from the feed', () => {
  const r = analyseExecutions([
    exec({ id: 'a', orderId: 'A', side: 1,  qty: 2, price: 7000, commission: null, time: Date.parse('2026-11-12T15:00:00Z') }),
    exec({ id: 'b', orderId: 'B', side: -1, qty: 2, price: 7000, commission: null, time: Date.parse('2026-11-12T16:00:00Z') }),
  ]);
  assert.strictEqual(r.sessions[0].fees, 2.36, '4 contract-sides x $0.59');
  assert.strictEqual(r.sessions[0].netPnl, -2.36);
});

test('the fee rate is configurable, so it cannot drift from the fee calculator', () => {
  const r = analyseExecutions([
    exec({ id: 'a', orderId: 'A', side: 1,  qty: 1, price: 7000, time: Date.parse('2026-11-12T15:00:00Z') }),
    exec({ id: 'b', orderId: 'B', side: -1, qty: 1, price: 7000, time: Date.parse('2026-11-12T16:00:00Z') }),
  ], { perContractSideFee: 1.00 });
  assert.strictEqual(r.sessions[0].fees, 2.00);
});

test('no executions yields no sessions rather than a fabricated flat day', () => {
  const r = analyseExecutions([]);
  assert.deepStrictEqual(r.sessions, []);
  assert.strictEqual(r.warning, 'TVCM-OH-NO-ROWS');
});

// ── The page expression ───────────────────────────────────────────────────

test('the read expression checks the broker in the same expression as the read', () => {
  const expr = liveFeedExpression();
  assert.ok(expr.includes('_brokerId'), 'the gate must be in the expression');
  assert.ok(expr.includes('allExecutions'), 'it must read allExecutions, not ordersHistory');
  const gateAt = expr.indexOf('_brokerId');
  const readAt = expr.indexOf('allExecutions');
  assert.ok(gateAt < readAt, 'the gate must be read before the executions, in one round trip');
});

test('the read expression calls nothing that could place, change or cancel an order', () => {
  const expr = liveFeedExpression();
  for (const forbidden of ['placeOrder', 'modifyOrder', 'cancelOrder', 'cancelOrders',
                           'closePosition', 'closeIndividualPosition', 'reversePosition',
                           'editPositionBrackets', 'previewOrder', '.click(']) {
    assert.ok(!expr.includes(forbidden), `the feed expression must never contain ${forbidden}`);
  }
});

test('the read expression returns a string, because deep objects break CDP transfer', () => {
  assert.ok(liveFeedExpression().includes('JSON.stringify'),
    'TVCM-25 hit "Object reference chain is too long" returning live broker objects by value');
});

// ── AMP reads orders(), not allExecutions() (TVCM-29) ─────────────────────
// TVCM-28 found allExecutions() is ALWAYS empty on AMP. 46 real fills sat in
// orders() for fourteen hours while the feed reported itself healthy. These fix
// the source per broker, and every payload below is synthetic.

const { feedSourceFor, ordersToFills, detectOrderShape, fillsFromPayload,
        analyseFeed, crossCheck, sumBrokerProfit, sumOpenQty,
        REQUIRED_ORDER_FIELDS, HISTORY_LIMIT } = lf;

/** One synthetic AMP order, in the shape orders() returns. */
function order(over = {}) {
  const { statusTime, ...rest } = over;
  return {
    id: '336625414', symbol: 'CME_MINI:MESZ2026',
    side: -1, qty: 5, filledQty: 5, avgPrice: 7598.5,
    cqgStatus: 'Filled', status: 2,
    statusTime: statusTime === undefined ? '2026-11-15T23:10:00.575Z' : statusTime, // 17:10:00 CT
    ...rest,
  };
}

test('the source is chosen by broker, because the two do not agree', () => {
  assert.strictEqual(feedSourceFor('amp'), 'orders');
  assert.strictEqual(feedSourceFor('paper'), 'executions');
});

test('an AMP order becomes the same fill the CSV row would have produced', () => {
  const { fills, skipped } = ordersToFills([order()]);
  assert.deepStrictEqual(skipped, []);
  assert.deepStrictEqual(fills[0], {
    orderId: '336625414', symbol: 'CME_MINI:MESZ2026', side: 'Sell',
    qty: 5, price: 7598.5,
    fillTime: '2026-11-15 17:10:00', sessionDate: '2026-11-16',
    // clientOrderId joined the shape in TVCM-54 and a CSV row carries it as null too, so
    // the two paths still describe a trade identically. This order has none.
    status: 'Filled', orderType: '', clientOrderId: null, source: 'live-feed', line: 0,
  });
});

test('RULE 2 holds: a Cancelled order that filled part of its size still counts', () => {
  // Jim's own AMP history contains exactly this: qty 5, filledQty 2, Cancelled.
  const { fills } = ordersToFills([order({ id: '333202840', qty: 5, filledQty: 2, cqgStatus: 'Cancelled', status: 1 })]);
  assert.strictEqual(fills.length, 1, 'filtering on status would throw away 2 real contracts');
  assert.strictEqual(fills[0].qty, 2, 'the FILLED quantity is the one that counts');
});

test('an order that filled nothing is skipped silently, not reported as bad', () => {
  const { fills, skipped } = ordersToFills([order({ filledQty: 0, cqgStatus: 'Cancelled' })]);
  assert.deepStrictEqual(fills, []);
  assert.deepStrictEqual(skipped, [], 'a working or cancelled order is normal, not an error');
});

test('fill time comes from extra.status_utc_time and never from when_utc_time', () => {
  const f = ordersToFills([order({ when_utc_time: 688454553 })]).fills[0];
  assert.strictEqual(f.fillTime, '2026-11-15 17:10:00');
  const bad = ordersToFills([order({ statusTime: null, when_utc_time: 688454553 })]);
  assert.strictEqual(bad.fills.length, 0, 'no usable stamp means no fill, never a guess from when_utc_time');
  assert.match(bad.skipped[0].reason, /TVCM-LF-BAD-ORDER.*time/i);
});

test('a fill after 17:00 CT belongs to the next session', () => {
  assert.strictEqual(ordersToFills([order({ statusTime: '2026-11-15T23:10:00.575Z' })]).fills[0].sessionDate, '2026-11-16');
  assert.strictEqual(ordersToFills([order({ statusTime: '2026-11-16T06:19:39.602Z' })]).fills[0].sessionDate, '2026-11-16');
  assert.strictEqual(ordersToFills([order({ statusTime: '2026-11-16T20:00:00.000Z' })]).fills[0].sessionDate, '2026-11-16');
});

test('sides are decoded, and an unknown side is never guessed', () => {
  assert.strictEqual(ordersToFills([order({ side: 1 })]).fills[0].side, 'Buy');
  assert.strictEqual(ordersToFills([order({ side: -1 })]).fills[0].side, 'Sell');
  const odd = ordersToFills([order({ side: 0 })]);
  assert.strictEqual(odd.fills.length, 0);
  assert.match(odd.skipped[0].reason, /TVCM-LF-BAD-ORDER/);
});

test('the same order id is counted once, however many collections it arrives in', () => {
  const { fills } = ordersToFills([order(), order()]);
  assert.strictEqual(fills.length, 1);
  assert.strictEqual(fills[0].qty, 5, 'a repeated order doubled the quantity');
});

test('holes in the array do not crash the conversion — the TVCM-27 bug', () => {
  const withHoles = [order({ id: 'A' }), null, undefined, order({ id: 'B' })];
  assert.doesNotThrow(() => ordersToFills(withHoles));
  assert.strictEqual(ordersToFills(withHoles).fills.length, 2);
  assert.doesNotThrow(() => executionsToFills([exec({ id: 'x' }), null, undefined]));
  assert.strictEqual(executionsToFills([exec({ id: 'x' }), null, undefined]).fills.length, 1);
});

test('an unusable price or quantity is dropped with a reason, the rest survive', () => {
  const { fills, skipped } = ordersToFills([
    order({ id: 'ok' }),
    order({ id: 'noprice', avgPrice: 0 }),
    order({ id: 'nan', avgPrice: NaN }),
    order({ id: 'noid', id: '' }),
  ]);
  assert.strictEqual(fills.length, 1);
  assert.strictEqual(fills[0].orderId, 'ok');
  assert.strictEqual(skipped.length, 3, JSON.stringify(skipped));
});

// ── Shape detection for orders ────────────────────────────────────────────

test('the AMP order shape we measured is accepted', () => {
  const r = detectOrderShape([order()]);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.missing, []);
});

test('every field the order conversion depends on is required', () => {
  assert.deepStrictEqual(REQUIRED_ORDER_FIELDS.slice().sort(),
    ['avgPrice', 'filledQty', 'id', 'side', 'statusTime']);
  for (const field of REQUIRED_ORDER_FIELDS) {
    const bad = order(); delete bad[field];
    const r = detectOrderShape([bad]);
    assert.strictEqual(r.ok, false, `a payload with no ${field} must be refused`);
    assert.ok(r.missing.includes(field));
  }
});

test('a shape judged on no rows is reported as empty, not quietly "OK"', () => {
  // This is what let the AMP blindness go unnoticed for fourteen hours.
  for (const r of [detectOrderShape([]), detectExecutionShape([])]) {
    assert.strictEqual(r.ok, true, 'an empty list is not a BROKEN shape');
    assert.strictEqual(r.empty, true, 'but it must never be reported as a shape that passed');
    assert.strictEqual(r.sampled, 0);
  }
  assert.strictEqual(detectOrderShape([order()]).empty, false);
});

// ── Picking the source from a whole payload ───────────────────────────────

test('on AMP the fills come from orders() unioned with ordersHistory()', () => {
  const p = {
    brokerId: 'amp',
    executions: [],
    orders: [order({ id: 'NEW', statusTime: '2026-11-15T23:10:00.575Z' })],
    ordersHistory: [order({ id: 'OLD', statusTime: '2026-11-10T20:00:00.000Z' })],
  };
  const r = fillsFromPayload(p);
  assert.strictEqual(r.source, 'orders');
  assert.strictEqual(r.fills.length, 2);
  assert.deepStrictEqual(r.fills.map(f => f.orderId).sort(), ['NEW', 'OLD']);
});

test('an order in both collections is counted once', () => {
  const r = fillsFromPayload({ brokerId: 'amp', orders: [order({ id: 'SAME' })], ordersHistory: [order({ id: 'SAME' })] });
  assert.strictEqual(r.fills.length, 1);
});

test('on paper the fills still come from allExecutions(), untouched', () => {
  const r = fillsFromPayload({ brokerId: 'paper', executions: [exec()], orders: [], ordersHistory: [] });
  assert.strictEqual(r.source, 'executions');
  assert.strictEqual(r.fills.length, 1);
  assert.strictEqual(r.fills[0].orderId, '3720527804');
});

test('a paper payload ignores any orders that happen to be present', () => {
  const r = fillsFromPayload({ brokerId: 'paper', executions: [], orders: [order()], ordersHistory: [] });
  assert.strictEqual(r.fills.length, 0, 'mixing the two sources is how a number gets double counted');
});

test('missing collections are survivable, not a crash', () => {
  for (const p of [{ brokerId: 'amp' }, { brokerId: 'paper' }, { brokerId: 'amp', orders: null, ordersHistory: null }]) {
    assert.doesNotThrow(() => fillsFromPayload(p));
    assert.deepStrictEqual(fillsFromPayload(p).fills, []);
  }
});

test('analyseFeed prices an AMP payload through the real engine', () => {
  const r = analyseFeed({
    brokerId: 'amp',
    orders: [
      order({ id: 'A', side: 1,  qty: 1, filledQty: 1, avgPrice: 7000, statusTime: '2026-11-15T23:30:00.000Z' }),
      order({ id: 'B', side: -1, qty: 1, filledQty: 1, avgPrice: 7010, statusTime: '2026-11-16T00:30:00.000Z' }),
    ],
  }, { perContractSideFee: 0.60 });
  assert.strictEqual(r.source, 'orders');
  assert.strictEqual(r.result.sessions.length, 1);
  const s = r.result.sessions[0];
  assert.strictEqual(s.sessionDate, '2026-11-16');
  assert.strictEqual(s.grossPnl, 50);
  assert.strictEqual(s.fees, 1.20);
  assert.strictEqual(s.netPnl, 48.80);
});

// ── The page expression ───────────────────────────────────────────────────

test('the expression reads orders and ordersHistory as well as executions', () => {
  const e = liveFeedExpression();
  // Named rather than literal-call, because the expression reads them through one
  // hole-guarding helper. Dropping a collection still fails this.
  for (const needed of ["'orders'", "'ordersHistory'", "'allExecutions'", "'positions'", 'status_utc_time']) {
    assert.ok(e.includes(needed), `the expression must read ${needed}`);
  }
  assert.ok(!e.includes('when_utc_time'), 'when_utc_time is not an epoch and must never be read');
});

test('the expression still calls nothing that could place, change or cancel an order', () => {
  const e = liveFeedExpression();
  for (const forbidden of ['placeOrder', 'modifyOrder', 'cancelOrder', 'cancelOrders',
                           'closePosition', 'closeIndividualPosition', 'reversePosition',
                           'editPositionBrackets', 'previewOrder', '.click(']) {
    assert.ok(!e.includes(forbidden), `the feed expression must never contain ${forbidden}`);
  }
});

test('the expression bounds how much history it ships back', () => {
  assert.ok(HISTORY_LIMIT > 0 && HISTORY_LIMIT <= 2000, `HISTORY_LIMIT=${HISTORY_LIMIT}`);
  assert.ok(liveFeedExpression().includes(String(HISTORY_LIMIT)),
    'the cap must be applied in the page, not after 1356 rows have crossed the wire');
});

// ── Never silently blind, and never falsely loud (TVCM-29 / TVCM-33) ─────
// TVCM-29 cross-checked the engine against positions()[*].profit. TVCM-31 found
// that field absent, then frozen across a closed round trip, then drifting — so
// the ⚠ it raised was false, and a ⚠ that is always on is a ⚠ that gets ignored.
//
// The cross-check is now INFORMATIONAL: it still reports, it never warns.
// BLIND still warns, on evidence that does not touch `profit` at all.

/** A cross-check input with everything agreeing; override one thing per test. */
function cc(over = {}) {
  return { fillCount: 46, engineGross: 302.50, brokerProfit: 302.50,
           openQty: 0, positionsAvailable: true,
           rawRowsThisSession: 46, otherCollectionRows: 0, ...over };
}

test('agreeing numbers raise nothing', () => {
  const r = crossCheck(cc());
  assert.strictEqual(r.state, 'ok');
  assert.strictEqual(r.code, null);
  assert.strictEqual(r.warn, false);
  assert.strictEqual(r.delta, 0);
});

test('a difference is reported but NEVER warns — the broker figure is not trustworthy', () => {
  const r = crossCheck(cc({ engineGross: 250 }));
  assert.strictEqual(r.state, 'differs');
  assert.strictEqual(r.warn, false, 'TVCM-31: this ⚠ was false and sat on the menu bar for hours');
  assert.strictEqual(r.code, null, 'an informational note must not carry an error code');
  assert.strictEqual(r.delta, -52.5);
  assert.ok(r.message.includes('250') && r.message.includes('302.5'), r.message);
});

test('a cent of difference is not even worth reporting', () => {
  assert.strictEqual(crossCheck(cc({ engineGross: 302.51 })).state, 'ok');
  assert.strictEqual(crossCheck(cc({ engineGross: 302.49 })).state, 'ok');
  assert.strictEqual(crossCheck(cc({ engineGross: 302.52 })).state, 'differs');
});

test('the message says the broker figure is the unreliable one, not ours', () => {
  const r = crossCheck(cc({ engineGross: 250 }));
  assert.match(r.message, /broker/i);
  assert.ok(!/wrong|error|fail/i.test(r.message), 'informational wording only: ' + r.message);
});

// ── BLIND: still warns, and never depends on positions().profit ──────────

test('an open position with no fills found is BLIND, with no reference to profit', () => {
  const r = crossCheck(cc({ fillCount: 0, engineGross: 0, brokerProfit: null,
                            positionsAvailable: true, openQty: 5, rawRowsThisSession: 0 }));
  assert.strictEqual(r.state, 'blind');
  assert.strictEqual(r.code, 'TVCM-LF-BLIND');
  assert.strictEqual(r.warn, true);
});

test('rows the broker returned that we converted into nothing is BLIND', () => {
  const r = crossCheck(cc({ fillCount: 0, engineGross: 0, brokerProfit: null,
                            openQty: 0, rawRowsThisSession: 12 }));
  assert.strictEqual(r.state, 'blind');
  assert.match(r.message, /12/, 'the message should say how many rows were ignored: ' + r.message);
});

test('the collection we did NOT read having rows is BLIND — this is exactly TVCM-28', () => {
  // allExecutions() empty on AMP while orders() held 46 fills, for fourteen hours.
  const r = crossCheck(cc({ fillCount: 0, engineGross: 0, brokerProfit: null,
                            openQty: 0, rawRowsThisSession: 0, otherCollectionRows: 46 }));
  assert.strictEqual(r.state, 'blind');
  assert.strictEqual(r.code, 'TVCM-LF-BLIND');
  assert.strictEqual(r.warn, true);
  assert.match(r.message, /other|wrong collection/i, r.message);
});

test('BLIND does not need the broker profit at all', () => {
  for (const bp of [null, undefined, 0, 302.5]) {
    const r = crossCheck(cc({ fillCount: 0, engineGross: 0, brokerProfit: bp, openQty: 5 }));
    assert.strictEqual(r.state, 'blind', `brokerProfit=${bp} must not change the verdict`);
  }
});

test('a genuinely flat day with nothing anywhere is not blind', () => {
  const r = crossCheck(cc({ fillCount: 0, engineGross: 0, brokerProfit: 0,
                            openQty: 0, rawRowsThisSession: 0, otherCollectionRows: 0 }));
  assert.strictEqual(r.state, 'ok');
  assert.strictEqual(r.warn, false);
});

test('blind outranks differs — it is the only one that warns', () => {
  const r = crossCheck(cc({ fillCount: 0, engineGross: 0, brokerProfit: 999, openQty: 5 }));
  assert.strictEqual(r.code, 'TVCM-LF-BLIND');
  assert.strictEqual(r.warn, true);
});

test('no broker figure means no comparison, and still no warning', () => {
  for (const over of [{ positionsAvailable: false }, { brokerProfit: null }]) {
    const r = crossCheck(cc(over));
    assert.strictEqual(r.state, 'unavailable');
    assert.strictEqual(r.code, null);
    assert.strictEqual(r.warn, false);
  }
});

test('the only code crossCheck can ever produce is TVCM-LF-BLIND', () => {
  const codes = new Set();
  for (const over of [{}, { engineGross: 1 }, { brokerProfit: null }, { positionsAvailable: false },
                      { fillCount: 0, engineGross: 0, openQty: 5 },
                      { fillCount: 0, engineGross: 0, rawRowsThisSession: 3 }]) {
    const c = crossCheck(cc(over)).code;
    if (c) codes.add(c);
  }
  assert.deepStrictEqual(Array.from(codes), ['TVCM-LF-BLIND']);
});

test('the broker profit is summed across symbols, not taken from the first row', () => {
  assert.strictEqual(sumBrokerProfit([{ profit: 100 }, { profit: 202.5 }]), 302.5);
  assert.strictEqual(sumBrokerProfit([]), null, 'no rows means no comparison, not zero');
  assert.strictEqual(sumBrokerProfit(null), null);
  assert.strictEqual(sumBrokerProfit([{ profit: null }, { profit: 5 }]), 5);
  assert.strictEqual(sumBrokerProfit([{ profit: null }]), null, 'all-null is still no answer');
});

test('open quantity counts contracts, not symbol rows', () => {
  assert.strictEqual(sumOpenQty([{ qty: 0 }]), 0, 'one flat symbol row is not one open position');
  assert.strictEqual(sumOpenQty([{ qty: 5 }, { qty: -3 }]), 8, 'a short is still an open position');
  assert.strictEqual(sumOpenQty([]), 0);
  assert.strictEqual(sumOpenQty(null), null);
});

// ── Position mismatch (TVCM-35 Task 2) ───────────────────────────────────
// TVCM-34: TVCM's rows implied short 5 while the broker's live position said
// flat, because a fill never reached orders(). Nothing noticed. positions().qty
// is the one broker field that is both LIVE and a direct answer — margin is a
// dollar amount, and OTE reads 0.00 both when flat and when price equals entry.

const { positionMismatch, sumPositionQty, POSITION_GRACE_MS } = lf;

const T0 = Date.parse('2026-11-16T19:00:00Z');

test('agreement is silent', () => {
  const r = positionMismatch({ engineQty: -5, brokerQty: -5, mismatchSince: null, now: T0 });
  assert.strictEqual(r.mismatch, false);
  assert.strictEqual(r.warn, false);
  assert.strictEqual(r.code, null);
  assert.strictEqual(r.since, null);
});

test('a fresh disagreement starts the clock but does not warn yet', () => {
  const r = positionMismatch({ engineQty: -5, brokerQty: 0, mismatchSince: null, now: T0 });
  assert.strictEqual(r.mismatch, true);
  assert.strictEqual(r.warn, false, 'a momentary gap between a fill and its position update is normal');
  assert.strictEqual(r.since, T0);
});

test('a disagreement that outlives the grace period warns', () => {
  const r = positionMismatch({ engineQty: -5, brokerQty: 0, mismatchSince: T0, now: T0 + 31_000 });
  assert.strictEqual(r.warn, true);
  assert.strictEqual(r.code, 'TVCM-LF-POSITION-MISMATCH');
  assert.match(r.message, /-5/);
  assert.match(r.message, /fill may be missing/i);
});

test('the grace period is 30 seconds, and the boundary is exclusive', () => {
  assert.strictEqual(POSITION_GRACE_MS, 30_000);
  assert.strictEqual(positionMismatch({ engineQty: 5, brokerQty: 0, mismatchSince: T0, now: T0 + 30_000 }).warn, false);
  assert.strictEqual(positionMismatch({ engineQty: 5, brokerQty: 0, mismatchSince: T0, now: T0 + 30_001 }).warn, true);
});

test('agreeing again clears the clock, so a later gap starts fresh', () => {
  const r = positionMismatch({ engineQty: 0, brokerQty: 0, mismatchSince: T0, now: T0 + 90_000 });
  assert.strictEqual(r.mismatch, false);
  assert.strictEqual(r.since, null);
  assert.strictEqual(r.warn, false);
});

test('a broker that reports no position is not a mismatch', () => {
  for (const q of [null, undefined]) {
    const r = positionMismatch({ engineQty: -5, brokerQty: q, mismatchSince: null, now: T0 });
    assert.strictEqual(r.mismatch, false, 'no answer is not a disagreement');
    assert.strictEqual(r.warn, false);
  }
});

test('the sign matters — long 5 against short 5 is a mismatch', () => {
  assert.strictEqual(positionMismatch({ engineQty: 5, brokerQty: -5, mismatchSince: T0, now: T0 + 31_000 }).warn, true);
});

test('the broker quantity is signed and summed across symbols', () => {
  assert.strictEqual(sumPositionQty([{ qty: -5 }, { qty: 2 }]), -3);
  assert.strictEqual(sumPositionQty([{ qty: 0 }]), 0);
  assert.strictEqual(sumPositionQty([]), 0);
  assert.strictEqual(sumPositionQty(null), null, 'no rows means no answer, not flat');
  assert.strictEqual(sumPositionQty([null, { qty: -5 }]), -5, 'holes must not throw');
});

test('the TVCM-34 situation would now be caught', () => {
  // Engine short 5 from its rows; broker live position flat; held for minutes.
  const r = positionMismatch({ engineQty: -5, brokerQty: 0, mismatchSince: T0, now: T0 + 10 * 60_000 });
  assert.strictEqual(r.code, 'TVCM-LF-POSITION-MISMATCH');
  assert.strictEqual(r.warn, true);
});

// ── The broker's own money, for solving a missing fill (TVCM-36) ─────────
// Measured 2026-11-16 14:24 with the account FLAT: Purchasing power 5,640.14
// equalled Account balance 5,640.14. While a position is open, margin is held
// against purchasing power and the two part company — so it is refused then.

const { brokerSessionGross } = lf;

test('while flat, purchasing power less the previous close is the session gross', () => {
  const p = { summary: { 'Purchasing power': 5640.14, 'Total margin': 0, OTE: 0 } };
  assert.strictEqual(brokerSessionGross(p, 4510.14), 1130.00);
});

test('while a position is open it refuses, rather than returning a wrong number', () => {
  const p = { summary: { 'Purchasing power': 5415.14, 'Total margin': 200, OTE: -100 } };
  assert.strictEqual(brokerSessionGross(p, 4510.14), null);
});

test('no summary and no previous balance both mean no answer', () => {
  assert.strictEqual(brokerSessionGross({ summary: null }, 4510.14), null);
  assert.strictEqual(brokerSessionGross({}, 4510.14), null);
  assert.strictEqual(brokerSessionGross({ summary: { 'Purchasing power': 5640.14, 'Total margin': 0 } }, null), null);
});

test('the expression ships the header summary so the solve has something to use', () => {
  assert.ok(liveFeedExpression().includes('accountManagerInfo'));
  assert.ok(liveFeedExpression().includes('wValue'));
});

// ── AMP's own Balances table (TVCM-42) ───────────────────────────────────
//
// Read live from Jim's account on 2026-11-17 at 15:08 CT, flat:
//   account_balance 6,414.29 · balance ("Prev day balance") 5,474.29 · pl 940.00
// and the 17:00 Purchasing power capture TVCM-37 used was 5,693.89 — higher by exactly
// Monday's fees of 219.60, because AMP debits them after the session rolls.

const AMP_BALANCES = { accountBalance: 6414.29, prevDayBalance: 5474.29, brokerPl: 940, ote: 0, currency: 'USD' };

test('the Balances table is the source, and it beats a handed-in opening balance', () => {
  const p = { balances: AMP_BALANCES, summary: { 'Purchasing power': 6414.29, 'Total margin': 0 } };
  assert.strictEqual(brokerSessionGross(p, 5693.89), 940.00, 'the stale 17:00 figure must not win');
  assert.strictEqual(brokerSessionGross(p, null), 940.00, 'and none is needed at all');
});

test('the 17:00 route, alone, is low by exactly one day of fees', () => {
  const p = { summary: { 'Purchasing power': 6414.29, 'Total margin': 0 } };
  assert.strictEqual(brokerSessionGross(p, 5693.89), 720.40);
  assert.strictEqual(Math.round((940.00 - 720.40) * 100) / 100, 219.60);
});

test('a half-read Balances row is refused, not half-used', () => {
  for (const bal of [{ accountBalance: 6414.29 }, { prevDayBalance: 5474.29 },
                     { accountBalance: null, prevDayBalance: 5474.29 },
                     { accountBalance: 6414.29, prevDayBalance: null }]) {
    assert.strictEqual(brokerSessionGross({ balances: bal }, null), null, JSON.stringify(bal));
  }
});

test('the Balances route answers whether or not a position is open', () => {
  // Unlike Purchasing power, account_balance is not reduced by margin — OTE is a
  // separate field. The solve is still gated on a flat broker by suggestMissingFill().
  const open = { balances: AMP_BALANCES, summary: { 'Purchasing power': 3600, 'Total margin': 2750 } };
  assert.strictEqual(brokerSessionGross(open, 5474.29), 940.00);
});

test('prevDayBalanceFrom reads the one figure, or admits it cannot', () => {
  assert.strictEqual(lf.prevDayBalanceFrom({ balances: AMP_BALANCES }), 5474.29);
  assert.strictEqual(lf.prevDayBalanceFrom({ balances: { prevDayBalance: 'n/a' } }), null);
  assert.strictEqual(lf.prevDayBalanceFrom({ balances: null }), null);
  assert.strictEqual(lf.prevDayBalanceFrom({}), null);
  assert.strictEqual(lf.prevDayBalanceFrom(null), null);
});

test('the expression reads the Balances table, not the Account summary tab', () => {
  const expr = liveFeedExpression();
  assert.ok(expr.includes('prevDayBalance'), 'it must ship the figure');
  assert.ok(expr.includes("id === 'balance'"), 'from the Balances table');
  assert.ok(expr.includes('getData'), 'through the broker, not the DOM');
  // TVCM-34: the rendered Account summary tab freezes and is never read.
  assert.ok(!/querySelector|accountSummaryField/.test(expr), 'and never off the screen');
});

// ── The ledger starts where the broker proves the book was empty (TVCM-47) ─
//
// On 2026-11-18 the feed's 500-row window began three fills inside session 2026-11-13.
// The FIFO ledger started from an ASSUMED flat book that was really short 5, and that
// phantom +5 carried through every later session: 11-13 read −963.75 against a
// statement-proven +1,296.25, and the menu bar showed +$1,731.80 against AMP's +$177.50.
// The rows were right and the engine was right. Only the window was wrong.
//
// These are today's REAL seven fills, which priced on their own give exactly AMP's figure.

/** One engine fill. */
function lfFill(side, qty, price, fillTime, sessionDate) {
  return { orderId: `${fillTime}-${side}`, symbol: 'MES', side, qty, price, fillTime,
           sessionDate, status: 'Filled', orderType: '', source: 'test', line: 0 };
}

/** Session 2026-11-18 as AMP actually filled it: 11 bought, 11 sold, finishing flat. */
const WED_FILLS = [
  lfFill('Sell', 5, 7410.00, '2026-11-17 17:28:43', '2026-11-18'),
  lfFill('Buy',  5, 7406.50, '2026-11-17 17:55:48', '2026-11-18'),
  lfFill('Sell', 1, 7406.00, '2026-11-17 18:15:05', '2026-11-18'),
  lfFill('Sell', 4, 7403.75, '2026-11-17 18:27:20', '2026-11-18'),
  lfFill('Buy',  5, 7400.00, '2026-11-17 19:05:53', '2026-11-18'),
  lfFill('Buy',  1, 7381.75, '2026-11-17 23:31:15', '2026-11-18'),
  lfFill('Sell', 1, 7378.75, '2026-11-17 23:34:17', '2026-11-18'),
];

/** The cut: session 2026-11-17's rows arrive already short 5 of their matching side. */
const CUT_TUESDAY = [
  lfFill('Buy', 5, 7500.00, '2026-11-17 09:00:00', '2026-11-17'),
  lfFill('Buy', 5, 7505.00, '2026-11-17 10:00:00', '2026-11-17'),
  lfFill('Sell', 5, 7510.00, '2026-11-17 11:00:00', '2026-11-17'),
];

test('a window cut inside a session no longer poisons the sessions after it', () => {
  // (a) The acceptance. The broker says FLAT; the visible rows say +5, because the cut
  // took the other side. Today must still price exactly.
  const all = CUT_TUESDAY.concat(WED_FILLS);
  const raw = all.reduce((n, f) => n + (f.side === 'Buy' ? 1 : -1) * f.qty, 0);
  assert.strictEqual(raw, 5, 'the fixture must actually reproduce the phantom carry');

  const anchored = lf.anchorFills(all, 0);
  assert.strictEqual(anchored.anchored, true);
  assert.deepStrictEqual(anchored.coveredSessions, ['2026-11-18']);
  assert.deepStrictEqual(anchored.droppedSessions, ['2026-11-17']);

  const priced = analyseFills(anchored.fills, { perContractSideFee: 0.60 });
  const wed = priced.sessions.find(s => s.sessionDate === '2026-11-18');
  assert.strictEqual(wed.grossPnl, 177.50, "AMP's own pl, to the cent");
  assert.strictEqual(wed.netPnl, 164.30);
  assert.strictEqual(wed.contractSides, 22);
  assert.strictEqual(wed.openPositionAtEnd, 0, 'no phantom carry');
  assert.strictEqual(priced.sessions.find(s => s.sessionDate === '2026-11-17'), undefined,
    'the half-seen session is left to the export, not half-priced');
});

test('the unanchored ledger really did produce the number on the menu bar', () => {
  // What the old code did with the same rows, pinned so it cannot come back unnoticed.
  const wrong = analyseFills(CUT_TUESDAY.concat(WED_FILLS), { perContractSideFee: 0.60 })
    .sessions.find(s => s.sessionDate === '2026-11-18');
  assert.strictEqual(wrong.openPositionAtEnd, 5, 'the phantom carry');
  assert.notStrictEqual(wrong.grossPnl, 177.50);
});

test('no flat point anywhere means nothing is published', () => {
  // (b) One buy visible and the broker FLAT: undoing it leaves the book short 5 and it
  // never reaches zero, so there is no honest place to start and no number to show.
  const out = lf.anchorFills([lfFill('Buy', 5, 7400, '2026-11-17 17:28:43', '2026-11-18')], 0);
  assert.strictEqual(out.anchored, false);
  assert.strictEqual(out.truncated, true);
  assert.deepStrictEqual(out.fills, []);
  assert.match(out.reason, /never reaches a session that starts from a flat position/);
  assert.strictEqual(lf.TRUNCATED_CODE, 'TVCM-LF-TRUNCATED');
});

test('a cut that happens to land on a flat point changes nothing', () => {
  // (c) The common case, and the one that worked by luck until this morning.
  const out = lf.anchorFills(WED_FILLS, 0);
  assert.strictEqual(out.anchored, true);
  assert.strictEqual(out.truncated, false);
  assert.strictEqual(out.fills.length, WED_FILLS.length, 'every row kept');
  assert.deepStrictEqual(out.coveredSessions, ['2026-11-18']);
  assert.deepStrictEqual(out.droppedSessions, []);
  assert.strictEqual(out.reason, null);
});

test('being in a trade right now does not move the anchor', () => {
  // (d) The same day with the last sell not yet made: the broker is long 1, and the
  // anchor must still be the start of the session.
  const inTrade = WED_FILLS.slice(0, 6);           // ends Buy 1 — long 1
  const out = lf.anchorFills(inTrade, 1);
  assert.strictEqual(out.anchored, true);
  assert.strictEqual(out.fills.length, inTrade.length);
  const priced = analyseFills(out.fills, { perContractSideFee: 0.60 })
    .sessions.find(s => s.sessionDate === '2026-11-18');
  assert.strictEqual(priced.openPositionAtEnd, 1, "matching the broker's own position");
});

test('a broker with no answer anchors nothing at all', () => {
  for (const qty of [null, undefined, NaN, 'n/a']) {
    const out = lf.anchorFills(WED_FILLS, qty);
    assert.strictEqual(out.anchored, false, String(qty));
    assert.match(out.reason, /no position to anchor/);
  }
});

test('the oldest proven-flat point is chosen, to keep the most history', () => {
  // Two zero-crossings: the anchor must be the earlier one.
  const twoDays = [
    lfFill('Buy',  5, 7300, '2026-11-16 09:00:00', '2026-11-16'),
    lfFill('Sell', 5, 7310, '2026-11-16 10:00:00', '2026-11-16'),
  ].concat(WED_FILLS);
  const out = lf.anchorFills(twoDays, 0);
  assert.strictEqual(out.anchorTime, '2026-11-16 09:00:00');
  assert.deepStrictEqual(out.coveredSessions, ['2026-11-16', '2026-11-18']);
  assert.strictEqual(out.truncated, false);
});

test('the mismatch warning names the cause, and does not invent a missing fill', () => {
  const base = { engineQty: 5, brokerQty: 0, mismatchSince: 1, now: 1 + 40_000 };
  assert.match(lf.positionMismatch(base).message, /a fill may be missing/);
  assert.match(lf.positionMismatch({ ...base, historyTruncated: true }).message,
    /the visible history is cut short/);
  assert.ok(!/a fill may be missing/.test(lf.positionMismatch({ ...base, historyTruncated: true }).message));
  // Both must survive the tooltip's 120-character cut.
  for (const truncated of [false, true]) {
    assert.ok(lf.positionMismatch({ ...base, historyTruncated: truncated }).message.length <= 120);
  }
});

// ── TVCM-49 Task 2: the edge of the window is not the start of a session ──
//
// TVCM-47 made the ledger start where the broker PROVES the book was empty. TVCM-48 then
// found what that still cannot prove: on 2026-11-19 the anchor landed on row 0 of the
// 500-row window at 08:56:07, the walk back did pass through zero there, and the rule
// accepted it — reporting `truncated: false` and `droppedSessions: []` for a session
// whose earliest rows were gone. The anchor proves the book was EMPTY at 08:56:07. It
// does not prove NOTHING TRADED BEFORE IT, and round trips before 08:56 leave the book
// empty while taking their P&L with them. 11-19 was priced ~$465 light, confidently,
// with no warning at all.
//
// So when TradingView tells us the history is cut short, the oldest visible session is
// never treated as complete. It is dropped BEFORE the anchor is chosen — before, because
// its own rows are exactly what manufactured the false anchor.

/** 11-19 as the window really showed it: a partial session that happens to net to zero. */
const PARTIAL_1119 = [
  lfFill('Buy',  5, 7600.00, '2026-11-19 08:56:07', '2026-11-19'),
  lfFill('Sell', 5, 7595.00, '2026-11-19 09:30:00', '2026-11-19'),
];
/** 11-20, complete, opening and closing flat. */
const FULL_1120 = [
  lfFill('Sell', 2, 6950.75, '2026-11-19 19:49:10', '2026-11-20'),
  lfFill('Buy',  2, 6940.75, '2026-11-20 09:00:00', '2026-11-20'),
];

test('a truncated window never prices its oldest visible session', () => {
  const out = lf.anchorFills(PARTIAL_1119.concat(FULL_1120), 0, { historyTruncated: true });
  assert.strictEqual(out.anchored, true);
  assert.deepStrictEqual(out.outOfWindowSessions, ['2026-11-19']);
  assert.deepStrictEqual(out.coveredSessions, ['2026-11-20']);
  assert.strictEqual(out.anchorTime, '2026-11-19 19:49:10', 'the anchor moved off the window edge');
  assert.strictEqual(out.truncated, true, 'a dropped session is a truncated reading');
  assert.match(out.reason, /out of TradingView.s window/);
  assert.match(out.reason, /2026-11-19/);
});

test('the fault it fixes: the same rows priced 11-19 as if it were complete', () => {
  // Pinned so it cannot come back unnoticed. Without the flag the oldest visible row IS
  // the anchor, and 11-19 is published from half a session.
  const blind = lf.anchorFills(PARTIAL_1119.concat(FULL_1120), 0);
  assert.strictEqual(blind.anchorTime, '2026-11-19 08:56:07');
  assert.deepStrictEqual(blind.coveredSessions, ['2026-11-19', '2026-11-20']);
  assert.strictEqual(blind.truncated, false, 'and it said so with no warning whatsoever');
});

test('an untruncated window still keeps every session it can see', () => {
  const out = lf.anchorFills(PARTIAL_1119.concat(FULL_1120), 0, { historyTruncated: false });
  assert.deepStrictEqual(out.outOfWindowSessions, []);
  assert.deepStrictEqual(out.coveredSessions, ['2026-11-19', '2026-11-20']);
  assert.strictEqual(out.truncated, false);
});

test('the CURRENT session is never dropped — orders() is not capped, ordersHistory() is', () => {
  // The 500-row cap is applied to ordersHistory(); AMP keeps the current session in
  // orders(), uncapped. Dropping today because the history behind it is long would blank
  // the one number Jim acts on, for no reason at all.
  const out = lf.anchorFills(FULL_1120, 0, { historyTruncated: true, currentSession: '2026-11-20' });
  assert.deepStrictEqual(out.outOfWindowSessions, []);
  assert.deepStrictEqual(out.coveredSessions, ['2026-11-20']);
  assert.strictEqual(out.truncated, false);
});

test('dropping the oldest session can leave nothing anchorable, and that is said plainly', () => {
  const out = lf.anchorFills(PARTIAL_1119, 0, { historyTruncated: true });
  assert.strictEqual(out.anchored, false);
  assert.strictEqual(out.truncated, true);
  assert.deepStrictEqual(out.fills, []);
  assert.deepStrictEqual(out.outOfWindowSessions, ['2026-11-19']);
  assert.match(out.reason, /out of TradingView.s window/);
});

test('a dropped edge session and a dropped mid-anchor session are both reported', () => {
  // 11-19 goes for being on the edge; 11-17's rows sit before the anchor as they always
  // did. Both reasons appear, because they are different reasons.
  const all = CUT_TUESDAY.concat(PARTIAL_1119, FULL_1120);
  const out = lf.anchorFills(all, 0, { historyTruncated: true });
  assert.deepStrictEqual(out.outOfWindowSessions, ['2026-11-17']);
  assert.ok(!out.coveredSessions.includes('2026-11-17'));
  assert.match(out.reason, /2026-11-17/);
});

test('the prices that survive the drop are the ones AMP itself reports', () => {
  // TVCM-48's table, reproduced from the rule rather than from a live read: once 11-19
  // is out, what is left prices to AMP's own gross.
  const out = lf.anchorFills(PARTIAL_1119.concat(FULL_1120), 0, { historyTruncated: true });
  const priced = analyseFills(out.fills, { perContractSideFee: 0.59 });
  assert.deepStrictEqual(priced.sessions.map(s => s.sessionDate), ['2026-11-20']);
  assert.strictEqual(priced.sessions[0].grossPnl, 100.00);   // 10 pts x 2 x $5
  assert.strictEqual(priced.sessions[0].openPositionAtEnd, 0);
});

// ── TVCM-53: the broker's position has a SIDE, and TVCM never read it ────
//
// TradingView's Broker API returns a position as an UNSIGNED `qty` plus a separate
// `side` (1 Buy / -1 Sell). TVCM's page expression mapped only `qty`, so a short of 10
// read as +10. Measured live on 2026-11-30 while Jim was short 10 on paper: TVCM's own
// ledger said -10, the broker was read as +10, and a phantom 20-contract disagreement
// raised TVCM-LF-POSITION-MISMATCH — "a fill may be missing" — on a screen he was
// trading from. Every other number was correct to the cent (TVCM-52).
//
// The ⚠ is the visible half. The dangerous half is that anchorFills seeds the live AMP
// ledger from the same number: walking back from +N when the truth is -N makes every
// running total wrong by 2N, so the anchor either refuses or lands somewhere the book was
// never flat. It has never bitten only because every anchored AMP read so far happened
// while FLAT, and zero has no sign.

/** The real row, verbatim, as positions() returned it at 2026-11-30 10:59 CT. */
const LIVE_SHORT_10 = { symbol: 'CME_MINI:MESZ2026', qty: 10, side: -1, profit: null };

test('a short position is negative, from the broker’s own shape', () => {
  assert.strictEqual(lf.sumPositionQty([LIVE_SHORT_10]), -10);
});

test('sumPositionQty is right whichever convention the adapter uses', () => {
  // side wins when supplied; a signed qty on its own still works; the two together
  // must not double-negate.
  assert.strictEqual(lf.sumPositionQty([{ qty: 10, side: -1 }]), -10, 'unsigned + side');
  assert.strictEqual(lf.sumPositionQty([{ qty: -10, side: -1 }]), -10, 'signed + side, no double negation');
  assert.strictEqual(lf.sumPositionQty([{ qty: -10 }]), -10, 'signed, no side');
  assert.strictEqual(lf.sumPositionQty([{ qty: 10, side: 1 }]), 10, 'long');
  assert.strictEqual(lf.sumPositionQty([{ qty: 10 }]), 10, 'long, no side');
  assert.strictEqual(lf.sumPositionQty([{ qty: 0, side: -1 }]), 0, 'flat has no sign to get wrong');
  // Several symbols net against each other.
  assert.strictEqual(lf.sumPositionQty([{ qty: 10, side: -1 }, { qty: 4, side: 1 }]), -6);
  // A side nobody can read must not silently flip anything.
  assert.strictEqual(lf.sumPositionQty([{ qty: 10, side: null }]), 10);
  assert.strictEqual(lf.sumPositionQty([{ qty: 10, side: 'sell' }]), 10);
  assert.strictEqual(lf.sumPositionQty(null), null);
});

test('the open-contract COUNT stays absolute, because it is a count', () => {
  // sumOpenQty answers "is the account holding anything", which has no sign.
  assert.strictEqual(lf.sumOpenQty([LIVE_SHORT_10]), 10);
  assert.strictEqual(lf.sumOpenQty([{ qty: 10, side: -1 }, { qty: 4, side: 1 }]), 14);
});

test('no warning when TVCM and the broker agree, in the BROKER’s own shape', () => {
  // The old tests handed positionMismatch an already-signed brokerQty, which quietly
  // assumed the defect away. This one starts from the raw row.
  const brokerQty = lf.sumPositionQty([LIVE_SHORT_10]);
  const r = lf.positionMismatch({ engineQty: -10, brokerQty, mismatchSince: 1, now: 1 + 60_000 });
  assert.strictEqual(r.warn, false);
  assert.strictEqual(r.code, null);
});

test('the false alarm of 2026-11-30 is pinned so it cannot come back', () => {
  // What the unfixed code did with the same row: +10 against -10, flagged after the grace.
  const unfixed = [LIVE_SHORT_10].reduce((n, p) => n + (Number(p.qty) || 0), 0);
  assert.strictEqual(unfixed, 10, 'the fixture must reproduce the wrong reading');
  const r = lf.positionMismatch({ engineQty: -10, brokerQty: unfixed, mismatchSince: 1, now: 1 + 60_000 });
  assert.strictEqual(r.code, 'TVCM-LF-POSITION-MISMATCH');
  assert.match(r.message, /orders say -10, it reports 10/);
});

// ── The shape check positions never had ─────────────────────────────────

test('a position row without a side is refused, not guessed at', () => {
  // There was a detectExecutionShape and a detectOrderShape and NO position check at
  // all, which is why a missing field went unnoticed while the same omission on an
  // execution would have raised TVCM-LF-SHAPE immediately (TVCM-52 §3.4).
  const ok = lf.detectPositionShape([LIVE_SHORT_10]);
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.missing, []);
  assert.deepStrictEqual(ok.badTypes, []);

  const noSide = lf.detectPositionShape([{ symbol: 'X', qty: 10, profit: null }]);
  assert.strictEqual(noSide.ok, false);
  assert.deepStrictEqual(noSide.missing, ['side']);

  const badSide = lf.detectPositionShape([{ symbol: 'X', qty: 10, side: 'sell' }]);
  assert.strictEqual(badSide.ok, false);
  assert.deepStrictEqual(badSide.badTypes, ['side']);

  assert.deepStrictEqual(lf.REQUIRED_POSITION_FIELDS.slice().sort(), ['qty', 'side']);
  assert.strictEqual(lf.POSITION_SHAPE_CODE, 'TVCM-LF-POSITION-SHAPE');
});

test('a flat account proves nothing about the shape, and says so', () => {
  // The whole reason this bug survived: every AMP read so far was taken while flat.
  const empty = lf.detectPositionShape([]);
  assert.strictEqual(empty.empty, true);
  assert.strictEqual(empty.ok, true, 'an empty list is not a failure, it is no evidence');
  assert.strictEqual(lf.detectPositionShape(null).notAnArray, true);
  assert.strictEqual(lf.detectPositionShape(null).ok, false);
});

test('the page expression actually ships the side field', () => {
  // The defect was in the mapping, not in the arithmetic: positions() carries `side`
  // and the expression dropped it. A test on sumPositionQty alone would still pass.
  const expr = lf.liveFeedExpression();
  const at = expr.indexOf('out.positions');
  assert.ok(at > 0, 'the expression must map positions');
  assert.match(expr.slice(at, at + 400), /side:/, 'positions must carry side over the wire');
});

// ── The dangerous half: the anchor ──────────────────────────────────────

test('the anchor is identical whether the broker signs qty or uses side', () => {
  // AMP-shaped short 5 vs a plain -5. The ledger start must not depend on which
  // convention the adapter happens to use.
  const fills = [
    lfFill('Buy',  5, 7300, '2026-11-19 19:49:10', '2026-11-20'),
    lfFill('Sell', 5, 7310, '2026-11-20 09:00:00', '2026-11-20'),
    lfFill('Sell', 5, 7320, '2026-11-20 10:00:00', '2026-11-20'),   // leaves short 5
  ];
  const fromSide   = lf.anchorFills(fills, lf.sumPositionQty([{ symbol: 'MES', qty: 5, side: -1 }]));
  const fromSigned = lf.anchorFills(fills, -5);
  assert.strictEqual(fromSide.anchored, true);
  assert.strictEqual(fromSide.anchorTime, fromSigned.anchorTime);
  assert.deepStrictEqual(fromSide.coveredSessions, fromSigned.coveredSessions);
  assert.strictEqual(fromSide.anchorTime, '2026-11-19 19:49:10', 'the session start');
});

test('the unfixed sign would have broken that anchor — pinned', () => {
  // Walking back from +5 when the truth is -5 is wrong by 10 the whole way, so the
  // zero-crossing that begins the session is never found.
  const fills = [
    lfFill('Buy',  5, 7300, '2026-11-19 19:49:10', '2026-11-20'),
    lfFill('Sell', 5, 7310, '2026-11-20 09:00:00', '2026-11-20'),
    lfFill('Sell', 5, 7320, '2026-11-20 10:00:00', '2026-11-20'),
  ];
  const wrong = lf.anchorFills(fills, +5);
  assert.strictEqual(wrong.anchored, false, 'it refuses — the safe failure, but still a failure');
  assert.match(wrong.reason, /never reaches a session that starts from a flat position/);
});

// ── TVCM-54: AMP reports FLAT as a present row, and flat has no side ─────
//
// TVCM-53 added the position shape check positions never had, and got the flat case
// wrong. Its "a flat account proves nothing" test covered an EMPTY ARRAY. AMP does not
// send an empty array — it sends a row that still exists with the quantity zeroed:
//
//   {"symbol":"CME_MINI:MESZ2026","qty":0,"side":null,"profit":-46.25,"openCount":0}
//
// Read live on 2026-11-30 at 11:33 CT with Jim flat on AMP. The check rejected it for
// having no `side`, which hard-fails the read — so the menu bar would have said
// "⚠ Switch TV to AMP Live" while TradingView WAS on AMP Live: no number, and a
// confidently wrong instruction (TVCM-51 attempt 5 §4.1).
//
// A flat position genuinely has no side. Zero is zero whichever way you did not point.

/** The real AMP row, verbatim, as positions() returned it while flat. */
const AMP_FLAT = { symbol: 'CME_MINI:MESZ2026', qty: 0, side: null, profit: -46.25, openCount: 0 };

test('a flat row is valid with no side — sign is moot at zero', () => {
  const r = lf.detectPositionShape([AMP_FLAT]);
  assert.strictEqual(r.ok, true, 'AMP’s own flat row must be readable');
  assert.deepStrictEqual(r.missing, []);
  assert.strictEqual(r.empty, false, 'the row is present — this is not the empty case');
  assert.strictEqual(lf.sumPositionQty([AMP_FLAT]), 0);
});

test('side is still REQUIRED the moment the quantity is not zero', () => {
  // The whole point of TVCM-53: an open position whose direction cannot be read is
  // refused rather than guessed at as a long.
  const open = lf.detectPositionShape([{ symbol: 'X', qty: 5, side: null }]);
  assert.strictEqual(open.ok, false);
  assert.deepStrictEqual(open.missing, ['side']);
  assert.strictEqual(lf.detectPositionShape([{ symbol: 'X', qty: 5 }]).ok, false, 'absent too');
  assert.strictEqual(lf.detectPositionShape([{ symbol: 'X', qty: -5, side: null }]).ok, false, 'short too');
  // And a readable one still works, with the sign applied.
  assert.strictEqual(lf.detectPositionShape([{ symbol: 'X', qty: 10, side: -1 }]).ok, true);
  assert.strictEqual(lf.sumPositionQty([{ symbol: 'X', qty: 10, side: -1 }]), -10);
});

test('a flat row mixed with an open one is judged on the open one', () => {
  assert.strictEqual(lf.detectPositionShape([AMP_FLAT, { symbol: 'Y', qty: 3, side: null }]).ok, false);
  assert.strictEqual(lf.detectPositionShape([AMP_FLAT, { symbol: 'Y', qty: 3, side: 1 }]).ok, true);
  assert.strictEqual(lf.sumPositionQty([AMP_FLAT, { symbol: 'Y', qty: 3, side: 1 }]), 3);
});

test('a non-numeric side on an OPEN row is still a bad type', () => {
  assert.deepStrictEqual(lf.detectPositionShape([{ qty: 5, side: 'sell' }]).badTypes, ['side']);
  // ...and on a flat row it is simply ignored, because nothing depends on it.
  assert.strictEqual(lf.detectPositionShape([{ qty: 0, side: 'sell' }]).ok, true);
});

test('the regression is pinned: the real flat row must never hard-fail again', () => {
  // The exact guard the reader applies.
  const sh = lf.detectPositionShape([AMP_FLAT]);
  assert.strictEqual(!sh.ok && !sh.empty, false,
    'a flat AMP account would blank the menu bar and tell Jim to switch to the broker he is on');
});

test('end to end: the real AMP FLAT payload yields a number, not the switch instruction', () => {
  // The whole path TVCM-51 attempt 5 proved broken, in one test: payload -> shape check
  // -> analyseFeed -> anchorFills -> merge -> tray title. The POSITION ROW is the real
  // one measured on AMP at 2026-11-30 11:33 CT; the orders are synthetic, because this
  // repo keeps no real trade rows (see tests/shared/order-history.test.js).
  const ampFlatPayload = {
    brokerId: 'amp', account: '1877382',
    positions: [{ symbol: 'CME_MINI:MESZ2026', qty: 0, side: null, profit: -46.25, openCount: 0 }],
    positionsAvailable: true,
    balances: { accountBalance: 31.72, prevDayBalance: 77.97, brokerPl: -46.25, ote: 0, currency: 'USD' },
    orders: [], ordersAvailable: true,
    ordersHistory: [
      { id: '1', symbol: 'CME_MINI:MESZ2026', side: -1, qty: 1, filledQty: 1, avgPrice: 7000,
        cqgStatus: 'Filled', statusTime: '2026-11-30T15:00:00.000Z' },
      { id: '2', symbol: 'CME_MINI:MESZ2026', side: 1, qty: 1, filledQty: 1, avgPrice: 7009.25,
        cqgStatus: 'Filled', statusTime: '2026-11-30T15:30:00.000Z' },
    ],
    historyAvailable: true, historyTotal: 2, historyTruncated: false,
    executions: [], executionsAvailable: true,
  };

  // 1. the shape check must pass on a flat row
  assert.strictEqual(lf.detectPositionShape(ampFlatPayload.positions).ok, true);

  // 2. the feed prices it, and the anchor accepts a flat book
  const feed = lf.analyseFeed(ampFlatPayload, { perContractSideFee: 0.59 });
  const anchored = lf.anchorFills(feed.fills, lf.sumPositionQty(ampFlatPayload.positions), {
    historyTruncated: false, currentSession: '2026-11-30',
  });
  assert.strictEqual(anchored.anchored, true, 'a flat book is the easiest thing to anchor to');

  const priced = analyseFills(anchored.fills, { perContractSideFee: 0.59 });
  const s = priced.sessions.find(x => x.sessionDate === '2026-11-30');
  assert.strictEqual(s.grossPnl, -46.25, "AMP's own accountBalance - prevDayBalance");
  assert.strictEqual(s.netPnl, -47.43);

  // 3. the merge must NOT read this as a shut account gate
  const merged = mergePnl({
    feed: { mode: 'live', brokerId: 'amp', available: true, state: 'ok', errorCode: null,
            reason: null, switchHint: null, currentSession: '2026-11-30', readAt: Date.now(),
            session: { ...s, roundTrips: s.contractSides / 2 }, fallbackSession: null, warn: false },
    csv: null, now: Date.now(), mode: 'live',
  });
  assert.strictEqual(merged.accountGateShut, false, 'flat is not a shut gate');
  assert.strictEqual(merged.source, 'feed');

  // 4. and the menu bar shows the number
  const title = trayTitle(mergedToImportState(merged, null, {}), {
    now: Date.now(), source: 'feed', accountGateShut: merged.accountGateShut });
  assert.strictEqual(title, '-$47.43');
  assert.ok(!/Switch TV/.test(title), 'the instruction must not appear while AMP is readable');
});

test('the feed carries the broker’s client order id through to the fill', () => {
  // Without it the liquidation rule has nothing to read and silently falls back to the
  // clock, which is the behaviour TVCM-54 is replacing.
  const expr = lf.liveFeedExpression();
  const at = expr.indexOf('const mapOrder');
  assert.ok(at > 0);
  assert.match(expr.slice(at, at + 400), /client_order_id/,
    'the page expression must ship client_order_id');

  const out = lf.ordersToFills([{
    id: '365009031', symbol: 'CME_MINI:MESZ2026', side: 1, qty: 1, filledQty: 1,
    avgPrice: 7269, cqgStatus: 'Filled', statusTime: '2026-11-23T21:55:03.975Z',
    clientOrderId: 'AMP_WebAPI_df939952-990d-4f21-968a-7654d5267109',
  }], { source: 'test' });
  assert.strictEqual(out.fills.length, 1);
  assert.strictEqual(out.fills[0].clientOrderId, 'AMP_WebAPI_df939952-990d-4f21-968a-7654d5267109');
  assert.strictEqual(out.fills[0].fillTime, '2026-11-23 15:55:03', 'and the Chicago stamp is right');
});
