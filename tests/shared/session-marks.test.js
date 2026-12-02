'use strict';

// Putting a whole session's patterns on the chart at once (TVCM-58 Task 2).
//
// 309 hits were measured on Jim's real 1-minute session. Drawing 309 marks would bury the
// chart, so three things have to be right: the FILTER, the CAP, and the REFRESH.
//
// The refresh is the subtle one. New bars close while the marks are shown, and redrawing
// the whole set every minute makes the chart flash. So a mark is identified by a key, and
// only the differences are applied: create what is missing, remove what is no longer
// wanted, leave everything else alone.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const sm = require(path.join(__dirname, '../../src/shared/session-marks.js'));
const ch = require(path.join(__dirname, '../../src/shared/chart-highlight.js'));

const hit = (over) => ({
  tag: 'three-white-soldiers', short: '3WS', signal: 'bullish', candles: 3,
  startTime: 1796230000, endTime: 1796230120, high: 7420, low: 7410,
  outcome: { pending: false, netAfter: 4.25, maxFor: 6, maxAgainst: 2, wentItsWay: true },
  ...over,
});

// ── The label and the tag ────────────────────────────────────────────────

test('a session mark is tagged as a session mark, never as a card box', () => {
  const text = sm.markText(hit());
  assert.strictEqual(text, 'TVCM·3WS +4.25');
  assert.strictEqual(ch.isSessionShape({ text }), true);
  assert.strictEqual(ch.isCardShape({ text }), false, 'Clear on a card must not take it');
});

test('a pattern with no outcome yet says so rather than claiming zero', () => {
  const text = sm.markText(hit({ outcome: { pending: true, netAfter: null } }));
  assert.strictEqual(text, 'TVCM·3WS …');
});

// ── The key, which is what stops the whole set flickering ────────────────

test('a mark is keyed by its time, its pattern and whether it has settled', () => {
  const settled = sm.markKey(hit());
  const pending = sm.markKey(hit({ outcome: { pending: true, netAfter: null } }));
  assert.notStrictEqual(settled, pending,
    'when a pending mark settles its key must change, or the label never updates');
  assert.strictEqual(sm.markKey(hit()), settled, 'the same hit gives the same key');
  // A different pattern at the same minute is a different mark.
  assert.notStrictEqual(sm.markKey(hit({ tag: 'hammer', short: 'HAM' })), settled);
});

test('the key of a mark already on the chart is read back from the shape itself', () => {
  const h = hit();
  const shape = { text: sm.markText(h), points: [{ time: h.endTime, price: h.low }] };
  assert.strictEqual(sm.keyOfShape(shape), sm.markKey(h),
    'a drawn mark and the hit it came from must agree, or every refresh redraws everything');
  const p = hit({ outcome: { pending: true, netAfter: null } });
  const pShape = { text: sm.markText(p), points: [{ time: p.endTime, price: p.low }] };
  assert.strictEqual(sm.keyOfShape(pShape), sm.markKey(p));
});

test('a shape that is not a session mark has no key', () => {
  for (const bad of [null, {}, { text: 'TVCM · card · Hammer', points: [{ time: 1 }] },
                     { text: 'TVCM·3WS +1.00' },                     // no points
                     { text: 'my own note', points: [{ time: 1 }] }]) {
    assert.strictEqual(sm.keyOfShape(bad), null, JSON.stringify(bad));
  }
});

// ── The filter ───────────────────────────────────────────────────────────

const many = (n, over) => Array.from({ length: n }, (_, i) =>
  hit({ endTime: 1796230000 + i * 60, ...over }));

test('with no filter everything is eligible', () => {
  const sel = sm.selectMarks(many(10));
  assert.strictEqual(sel.total, 10);
  assert.strictEqual(sel.shown.length, 10);
  assert.strictEqual(sel.capped, false);
});

test('filtering by pattern name keeps only those', () => {
  const hits = [...many(3), ...many(2, { tag: 'hammer', short: 'HAM' })];
  const sel = sm.selectMarks(hits, { tags: ['hammer'] });
  assert.strictEqual(sel.total, 2, 'the total is what the FILTER matched, not the session');
  assert.ok(sel.shown.every(h => h.tag === 'hammer'));
});

test('the bullish and bearish toggles work, including both off', () => {
  const hits = [...many(3), ...many(2, { tag: 'shooting-star', short: 'SS', signal: 'bearish' })];
  assert.strictEqual(sm.selectMarks(hits, { signals: ['bullish'] }).shown.length, 3);
  assert.strictEqual(sm.selectMarks(hits, { signals: ['bearish'] }).shown.length, 2);
  assert.strictEqual(sm.selectMarks(hits, { signals: [] }).shown.length, 0,
    'turning both off shows nothing, rather than silently showing everything');
});

// ── The cap ──────────────────────────────────────────────────────────────

test('more than the cap keeps the NEWEST, and says how many were left out', () => {
  const sel = sm.selectMarks(many(200), { cap: 60 });
  assert.strictEqual(sel.total, 200);
  assert.strictEqual(sel.shown.length, 60);
  assert.strictEqual(sel.capped, true);
  assert.strictEqual(sel.shown[sel.shown.length - 1].endTime, 1796230000 + 199 * 60,
    'the newest pattern must be one of the ones kept');
  assert.match(sel.note, /showing 60 of 200/);
  assert.match(sel.note, /filter/i);
});

test('at or under the cap there is no note and nothing is dropped', () => {
  const sel = sm.selectMarks(many(60), { cap: 60 });
  assert.strictEqual(sel.capped, false);
  assert.strictEqual(sel.note, null);
});

test('rubbish in gives an empty selection, not a throw', () => {
  for (const bad of [null, undefined, 'nope', 42, [null, undefined]]) {
    const sel = sm.selectMarks(bad);
    assert.strictEqual(sel.shown.length, 0, JSON.stringify(bad));
    assert.strictEqual(sel.total, 0);
  }
});

// ── The expressions ──────────────────────────────────────────────────────

test('the draw expression creates one mark per hit, bullish up and bearish down', () => {
  const hits = [hit(), hit({ tag: 'shooting-star', short: 'SS', signal: 'bearish',
                             endTime: 1796230180, outcome: { pending: true, netAfter: null } })];
  const expr = sm.sessionMarksExpression(hits);
  assert.match(expr, /createShape/);
  assert.match(expr, /arrow_up/);
  assert.match(expr, /arrow_down/);
  assert.match(expr, /TVCM·3WS \+4\.25/);
  assert.match(expr, /TVCM·SS …/);
});

test('NEITHER session expression can remove everything', () => {
  for (const e of [sm.sessionMarksExpression([hit()]), sm.clearSessionExpression()]) {
    assert.ok(!/removeAllShapes/.test(e), 'removeAllShapes must never appear');
    assert.ok(!/removeAllStudies/.test(e));
  }
});

test('the session sweep only ever touches session marks', () => {
  // It must leave Jim's drawings AND the card's own box alone.
  for (const e of [sm.sessionMarksExpression([hit()]), sm.clearSessionExpression()]) {
    assert.match(e, /SESSION_PREFIX/, 'the session tag must gate the removal');
    assert.match(e, /getProperties/);
  }
});

test('no session expression moves the chart or can reach an order route', () => {
  for (const e of [sm.sessionMarksExpression([hit()]), sm.clearSessionExpression()]) {
    for (const forbidden of ['setVisibleRange', 'scrollPosition', 'setZoom', 'zoomIn', 'zoomOut',
                             'setSymbol', 'setResolution', 'setChartType',
                             'placeOrder', 'modifyOrder', 'cancelOrder', 'closePosition',
                             'reversePosition', 'createOrderLine', '_activeBroker']) {
      assert.ok(!e.includes(forbidden), `${forbidden} must not appear`);
    }
  }
});

test('the draw expression is a DIFF — it keeps marks that are already right', () => {
  // Redrawing all 60 every time a bar closes makes the chart flash. The expression must
  // create only what is missing and remove only what is no longer wanted.
  const expr = sm.sessionMarksExpression(many(3));
  assert.match(expr, /WANT/, 'the wanted keys must be in the expression');
  assert.match(expr, /keep|existing|have/i);
  assert.ok(expr.indexOf('createShape') > 0);
});

test('an empty wanted set is a clear, not a no-op that strands old marks', () => {
  const expr = sm.sessionMarksExpression([]);
  assert.match(expr, /removeEntity/, 'with nothing wanted, every session mark must go');
  assert.ok(!/removeAllShapes/.test(expr));
});

test('the label is escaped, so a stray quote cannot break the expression', () => {
  const expr = sm.sessionMarksExpression([hit({ short: 'A"B' })]);
  assert.ok(expr.includes(JSON.stringify('TVCM·A"B +4.25')));
});
