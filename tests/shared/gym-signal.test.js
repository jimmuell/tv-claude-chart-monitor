'use strict';

// GYM-SIGNAL-STORE — comparing one reading of the AYN indicator's labels against what is
// already on record.
//
// The store is the record, not the chart: only 50 label slots exist and a reload re-creates
// them (prompt 100). So every reading is compared with what was stored, first_seen_at is
// never overwritten, and anything that moves is logged rather than quietly corrected —
// that log IS the repaint evidence this whole exercise exists to collect.

const { test } = require('node:test');
const assert = require('node:assert');
const signal = require('../../src/shared/gym-signal.js');

const SYM = 'CME_MINI:MES1!';
const RES = '1';

/** One raw label as the page expression hands it over. */
const raw = (over) => ({
  id: 745, slot: 48, barIndex: 286, barTime: 1797253920,
  text: 'Sell@\n7080.25', style: 'ldn', yLoc: 'ab', ...over,
});

/** A reading of the chart: what the page expression returns when it worked. */
const reading = (labels, over) => ({
  ok: true, symbol: SYM, resolution: RES, labels, ...over,
});

/** A row as the store holds it. */
const row = (over) => ({
  symbol: SYM, resolution: RES, bar_time: 1797253920, side: 'SELL', price: 7080.25,
  label_id: 745, status: 'live', ...over,
});

// ── Reading one label ─────────────────────────────────────────────────

test('a label is read as a side and a price', () => {
  const s = signal.readLabel(raw());
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.side, 'SELL');
  assert.strictEqual(s.price, 7080.25);
  const buy = signal.readLabel(raw({ text: 'Buy@\n7081', style: 'lup', yLoc: 'bl' }));
  assert.strictEqual(buy.side, 'BUY');
  assert.strictEqual(buy.price, 7081);
});

test('three readings of the side must agree, or the label is refused', () => {
  // The text says Sell, the arrow points up: one of them is wrong and we do not get to
  // choose which, so nothing is stored.
  const bad = signal.readLabel(raw({ style: 'lup' }));
  assert.strictEqual(bad.ok, false);
  assert.match(bad.reason, /disagree/i);
  const alsoBad = signal.readLabel(raw({ yLoc: 'bl' }));
  assert.strictEqual(alsoBad.ok, false);
});

test('a label with no price, or text we do not recognise, is refused not guessed', () => {
  for (const text of ['Sell@\n', 'something else', '', null]) {
    const r = signal.readLabel(raw({ text }));
    assert.strictEqual(r.ok, false, String(text));
  }
});

// ── Comparing a reading with the record ───────────────────────────────

test('the first reading stores every label it could read', () => {
  const out = signal.compare({
    reading: reading([raw(), raw({ id: 744, barTime: 1797253740, text: 'Buy@\n7081.25',
                                   style: 'lup', yLoc: 'bl' })]),
    stored: [],
    seenAt: 1797255000,
  });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.inserts.length, 2);
  assert.strictEqual(out.changes.length, 0, 'a first reading has nothing to compare with');
  const first = out.inserts.find(i => i.bar_time === 1797253920);
  assert.strictEqual(first.side, 'SELL');
  assert.strictEqual(first.price, 7080.25);
  assert.strictEqual(first.first_seen_at, 1797255000);
  assert.strictEqual(first.symbol, SYM);
});

test('a second reading with one new label adds one row and leaves the rest alone', () => {
  const out = signal.compare({
    reading: reading([raw(), raw({ id: 1116, barTime: 1797255000, text: 'Buy@\n7084',
                                   style: 'lup', yLoc: 'bl' })]),
    stored: [row()],
    seenAt: 1797255060,
  });
  assert.strictEqual(out.inserts.length, 1);
  assert.strictEqual(out.inserts[0].bar_time, 1797255000);
  assert.deepStrictEqual(out.changes, []);
  assert.deepStrictEqual(out.seen, [1797253920, 1797255000].sort());
});

test('a stored label missing from the reading is logged as vanished', () => {
  const out = signal.compare({ reading: reading([]), stored: [row()], seenAt: 1797255060 });
  assert.strictEqual(out.inserts.length, 0);
  assert.strictEqual(out.changes.length, 1);
  assert.strictEqual(out.changes[0].kind, 'VANISHED');
  assert.strictEqual(out.changes[0].bar_time, 1797253920);
  assert.strictEqual(out.changes[0].old, 'SELL@7080.25');
  assert.deepStrictEqual(out.vanished, [1797253920]);
});

test('a vanished label that comes back is logged as reappeared, not stored twice', () => {
  const out = signal.compare({
    reading: reading([raw()]), stored: [row({ status: 'vanished' })], seenAt: 1797255060,
  });
  assert.strictEqual(out.inserts.length, 0, 'the row is already on record');
  assert.strictEqual(out.changes.length, 1);
  assert.strictEqual(out.changes[0].kind, 'REAPPEARED');
});

test('a changed price on a bar already recorded is logged, and the first reading kept', () => {
  const out = signal.compare({
    reading: reading([raw({ text: 'Sell@\n7081.5' })]), stored: [row()], seenAt: 1797255060,
  });
  assert.strictEqual(out.inserts.length, 0);
  assert.strictEqual(out.changes.length, 1);
  assert.strictEqual(out.changes[0].kind, 'PRICE_CHANGED');
  assert.strictEqual(out.changes[0].old, '7080.25');
  assert.strictEqual(out.changes[0].new, '7081.5');
});

test('a changed side on a bar already recorded is logged', () => {
  const out = signal.compare({
    reading: reading([raw({ text: 'Buy@\n7080.25', style: 'lup', yLoc: 'bl' })]),
    stored: [row()], seenAt: 1797255060,
  });
  assert.strictEqual(out.changes.length, 1);
  assert.strictEqual(out.changes[0].kind, 'SIDE_CHANGED');
  assert.strictEqual(out.changes[0].old, 'SELL');
  assert.strictEqual(out.changes[0].new, 'BUY');
});

test('a label appearing on a bar older than the newest stored is the repaint we are hunting', () => {
  const out = signal.compare({
    reading: reading([raw(), raw({ id: 800, barTime: 1797253800, text: 'Buy@\n7079',
                                   style: 'lup', yLoc: 'bl' })]),
    stored: [row()],
    seenAt: 1797255060,
  });
  assert.strictEqual(out.inserts.length, 1, 'it is still recorded');
  assert.strictEqual(out.changes.length, 1);
  assert.strictEqual(out.changes[0].kind, 'LATE_OLDER_BAR');
  assert.strictEqual(out.changes[0].bar_time, 1797253800);
});

test('a label refused for disagreeing with itself is reported, not stored', () => {
  const out = signal.compare({
    reading: reading([raw({ style: 'lup' })]), stored: [], seenAt: 1797255060,
  });
  assert.strictEqual(out.inserts.length, 0);
  assert.strictEqual(out.refused.length, 1);
  assert.match(out.refused[0].reason, /disagree/i);
  assert.strictEqual(out.changes.length, 0, 'a refused label is not evidence of a repaint');
});

test('a failed read is no reading at all — it never means no signals', () => {
  for (const bad of [{ ok: false, error: 'study not found' }, null, undefined, {}]) {
    const out = signal.compare({ reading: bad, stored: [row()], seenAt: 1797255060 });
    assert.strictEqual(out.ok, false, JSON.stringify(bad));
    assert.deepStrictEqual(out.inserts, []);
    assert.deepStrictEqual(out.changes, [], 'nothing vanished — we simply could not look');
    assert.ok(out.failure, 'the reason is carried, not swallowed');
  }
});

test('a label for another symbol or timeframe is never matched to this one', () => {
  // The same bar time on a 5-minute chart is a different thing entirely.
  const out = signal.compare({
    reading: reading([raw()], { resolution: '5' }), stored: [row()], seenAt: 1797255060,
  });
  assert.strictEqual(out.inserts.length, 1);
  assert.strictEqual(out.inserts[0].resolution, '5');
  assert.strictEqual(out.changes.filter(c => c.kind === 'VANISHED').length, 0,
    'the 1-minute row is not even in this comparison');
});

test('the page expression asks for the route prompt 100 proved, and nothing else', () => {
  const expr = signal.READ_EXPR;
  assert.match(expr, /getAllStudies/);
  assert.match(expr, /dwglabels/);
  assert.match(expr, /_indexes/);
  assert.match(expr, /-2000000|DEAD_SLOT/);
  // It must not click, set or write anything.
  assert.ok(!/setInputValues|setProperties|createOrder|placeOrder|\.click\(/.test(expr), expr);
});
