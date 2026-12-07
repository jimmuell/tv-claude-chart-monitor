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
  // TVCM-63: the tag is a zero-width space now — invisible on the chart, exact in code.
  const text = sm.markText(hit());
  assert.strictEqual(text, '\u200b3WS +4.25');
  assert.strictEqual(text.codePointAt(0), 0x200b, 'the tag must be the invisible marker');
  assert.ok(!text.includes('TVCM'), 'and nothing of it may show on the chart');
  assert.strictEqual(ch.isSessionShape({ text }), true);
  assert.strictEqual(ch.isCardShape({ text }), false, 'Clear on a card must not take it');
});

test('a pattern with no outcome yet says so rather than claiming zero', () => {
  const text = sm.markText(hit({ outcome: { pending: true, netAfter: null } }));
  assert.strictEqual(text, '\u200b3WS …');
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
  // TVCM-63: the key is position AND text, because a mark's stack LEVEL changes when a
  // neighbour appears, and a restacked mark must be redrawn rather than left at its old
  // height. A drawn mark and the spec it came from must agree, or every refresh redraws
  // everything and the chart flickers once a minute.
  const { marks } = sm.buildMarks([hit()], { barSeconds: 60, priceStep: 1 });
  const spec = sm.markSpec(marks[0]);
  const shape = { text: spec.text, points: [{ time: spec.time, price: spec.price }] };
  assert.strictEqual(sm.keyOfShape(shape), spec.key);

  // A mark at the same candle but a different level is a DIFFERENT mark.
  const higher = { text: spec.text, points: [{ time: spec.time, price: spec.price + 5 }] };
  assert.notStrictEqual(sm.keyOfShape(higher), spec.key);
});

test('a mark drawn by an older version is still recognised as TVCM’s', () => {
  // v0.3.0-v0.3.3 wrote a visible "TVCM·" tag and those marks are on the chart right now.
  // An orphan nobody is willing to remove is worse than the clutter it replaced.
  const legacy = { text: 'TVCM·3WS +4.25', points: [{ time: 1796230120, price: 7410 }] };
  assert.ok(sm.keyOfShape(legacy), 'the sweep must still own it');
});

test('a shape that is not a session mark has no key', () => {
  for (const bad of [null, {}, { text: 'TVCM · card · Hammer', points: [{ time: 1 }] },
                     { text: '\u200b3WS +1.00' },                       // no points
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
  assert.match(expr, /\u200b3WS \+4\.25/);
  assert.match(expr, /\u200bSS …/);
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
    assert.match(e, /SESSION_MARK/, 'the session tag must gate the removal');
    assert.match(e, /SESSION_LEGACY/, 'and the older tag, so nothing is stranded');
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
  assert.ok(expr.includes(JSON.stringify('\u200bA"B +4.25')));
});

// ── TVCM-63: one mark per candle, stacked so nothing overlaps ───────────
//
// Jim's screenshot, 2026-12-02 20:15 CT, 1-minute chart: labels piled on top of each
// other wherever two patterns shared a candle or sat a bar apart — "TVCM·SPIN -2.75" over
// "-4.00", "TVCM·BMAR …" over "TVCM·BE …", and SPIN twice, illegible. A mark you cannot
// read is worse than no mark, because it also hides the chart underneath it.

const at = (t, over) => hit({ endTime: t, ...over });

test('two patterns on the SAME candle become one mark with one label', () => {
  const t = 1796230120;
  const { marks } = sm.buildMarks([
    at(t, { tag: 'bearish-pin-bar', short: 'SPIN', signal: 'bearish',
            outcome: { pending: false, netAfter: -2.75 } }),
    at(t, { tag: 'bullish-engulfing', short: 'BE', signal: 'bullish',
            outcome: { pending: false, netAfter: 1.5 } }),
  ]);
  // Different sides, so still two marks — but each is one arrow.
  assert.strictEqual(marks.length, 2);
  assert.ok(marks.every(m => m.hits.length === 1));
});

test('two patterns on the same candle AND the same side share one arrow', () => {
  const t = 1796230120;
  const { marks } = sm.buildMarks([
    at(t, { tag: 'bearish-pin-bar', short: 'SPIN', signal: 'bearish',
            outcome: { pending: false, netAfter: -2.75 } }),
    at(t, { tag: 'bearish-engulfing', short: 'SE', signal: 'bearish',
            outcome: { pending: false, netAfter: 1.5 } }),
  ]);
  assert.strictEqual(marks.length, 1, 'one candle, one side, one arrow');
  assert.strictEqual(marks[0].hits.length, 2);
  // Alphabetical, NOT the order the detectors happened to fire in: the label is part of
  // the mark's refresh key, so the same two patterns must always produce the same string
  // or every refresh would redraw them.
  assert.strictEqual(marks[0].label, 'SE +1.50 · SPIN -2.75');
  const reversed = sm.buildMarks([
    at(t, { tag: 'bearish-engulfing', short: 'SE', signal: 'bearish',
            outcome: { pending: false, netAfter: 1.5 } }),
    at(t, { tag: 'bearish-pin-bar', short: 'SPIN', signal: 'bearish',
            outcome: { pending: false, netAfter: -2.75 } }),
  ]).marks;
  assert.strictEqual(reversed[0].label, marks[0].label, 'input order must not change it');
});

test('the grouped arrow sits on the right side of the candle', () => {
  const t = 1796230120;
  const { marks } = sm.buildMarks([
    at(t, { signal: 'bullish', high: 7420, low: 7410 }),
    at(t + 60, { tag: 'shooting-star', short: 'SS', signal: 'bearish', high: 7425, low: 7415 }),
  ]);
  const bull = marks.find(m => m.signal === 'bullish');
  const bear = marks.find(m => m.signal === 'bearish');
  assert.strictEqual(bull.shape, 'arrow_up');
  assert.strictEqual(bear.shape, 'arrow_down');
  assert.ok(bull.price <= 7410, 'bullish sits at or below the low');
  assert.ok(bear.price >= 7425, 'bearish sits at or above the high');
});

// ── Stacking ─────────────────────────────────────────────────────────────

test('neighbouring candles on the same side are offset to different levels', () => {
  const t = 1796230120;
  const hits = [0, 1, 2, 3].map(i =>
    at(t + i * 60, { signal: 'bullish', high: 7420, low: 7410 }));
  const { marks } = sm.buildMarks(hits, { barSeconds: 60, priceStep: 1 });
  assert.deepStrictEqual(marks.map(m => m.level), [0, 1, 2, 3],
    'each adjacent mark steps to the next free level');
  // And the prices really differ, not just the level number.
  assert.strictEqual(new Set(marks.map(m => m.price)).size, 4);
});

test('clearance scales with the label, which is what the first attempt got wrong', () => {
  // A fixed gap treats "HM -4.00" and "3BC -0.50 · SPIN -0.50 · SS -0.50" as equally
  // wide. On Jim's 1-minute chart the long grouped labels still collided even though
  // every mark had its own position.
  const t = 1796230120;
  const short = sm.buildMarks([
    at(t,       { signal: 'bullish', short: 'HM' }),
    at(t + 420, { signal: 'bullish', short: 'HM' }),
  ], { barSeconds: 60, priceStep: 1 }).marks;
  assert.deepStrictEqual(short.map(m => m.level), [0, 0],
    'a short label seven bars away is clear of the first');

  // The same gap, but the first mark carries three patterns and is far wider.
  const wide = sm.buildMarks([
    at(t, { signal: 'bullish', tag: 'three-black-crows', short: '3BC' }),
    at(t, { signal: 'bullish', tag: 'bearish-pin-bar',   short: 'SPIN' }),
    at(t, { signal: 'bullish', tag: 'shooting-star',     short: 'SS' }),
    at(t + 420, { signal: 'bullish', short: 'HM' }),
  ], { barSeconds: 60, priceStep: 1 }).marks;
  assert.strictEqual(wide.length, 2);
  assert.strictEqual(wide[1].level, 1, 'the wide label pushes its neighbour to the next level');
});

test('when every level is busy the oldest is reused, not an unbounded stack', () => {
  const t = 1796230120;
  const hits = [0, 1, 2, 3, 4].map(i => at(t + i * 60, { signal: 'bullish' }));
  const { marks } = sm.buildMarks(hits, { barSeconds: 60, priceStep: 1, levels: 4 });
  assert.deepStrictEqual(marks.map(m => m.level), [0, 1, 2, 3, 0]);
  assert.ok(marks.every(m => m.level < 4), 'the stack never grows past its levels');
});

test('marks far apart in time both sit at level 0 — no needless offset', () => {
  const t = 1796230120;
  const { marks } = sm.buildMarks([
    at(t, { signal: 'bullish' }),
    at(t + 60 * 60, { signal: 'bullish' }),
  ], { barSeconds: 60, priceStep: 1 });
  assert.deepStrictEqual(marks.map(m => m.level), [0, 0]);
});

test('the two sides stack independently', () => {
  const t = 1796230120;
  const { marks } = sm.buildMarks([
    at(t,      { signal: 'bullish' }),
    at(t + 60, { signal: 'bearish', tag: 'shooting-star', short: 'SS' }),
    at(t + 120, { signal: 'bullish' }),
  ], { barSeconds: 60, priceStep: 1 });
  const bull = marks.filter(m => m.signal === 'bullish');
  assert.deepStrictEqual(bull.map(m => m.level), [0, 1], 'bullish marks stack with each other');
  assert.strictEqual(marks.find(m => m.signal === 'bearish').level, 0,
    'a bearish mark between them is on the other side of the candles and does not collide');
});

test('a bearish stack goes UP and a bullish stack goes DOWN, away from the candles', () => {
  const t = 1796230120;
  const bull = sm.buildMarks([at(t, { signal: 'bullish', low: 7410 }),
                              at(t + 60, { signal: 'bullish', low: 7410 })],
                             { barSeconds: 60, priceStep: 2 }).marks;
  assert.ok(bull[1].price < bull[0].price, 'the second bullish mark sits lower');
  const bear = sm.buildMarks([at(t, { signal: 'bearish', tag: 'shooting-star', short: 'SS', high: 7420 }),
                              at(t + 60, { signal: 'bearish', tag: 'shooting-star', short: 'SS', high: 7420 })],
                             { barSeconds: 60, priceStep: 2 }).marks;
  assert.ok(bear[1].price > bear[0].price, 'the second bearish mark sits higher');
});

// ── The cap counts MARKS, not patterns ───────────────────────────────────

test('the cap counts marks, so grouping lets more patterns through', () => {
  // 120 patterns, two to a candle on one side: 60 marks, all of them shown.
  const hits = [];
  for (let i = 0; i < 60; i++) {
    const t = 1796230120 + i * 60;
    hits.push(at(t, { signal: 'bearish', tag: 'bearish-pin-bar', short: 'SPIN' }));
    hits.push(at(t, { signal: 'bearish', tag: 'bearish-engulfing', short: 'SE' }));
  }
  const out = sm.buildMarks(hits, { cap: 60, barSeconds: 60, priceStep: 1 });
  assert.strictEqual(out.marks.length, 60, 'sixty marks');
  assert.strictEqual(out.totalPatterns, 120, 'carrying a hundred and twenty patterns');
  assert.strictEqual(out.capped, false, 'nothing had to be dropped');
  assert.strictEqual(out.note, null);
});

test('past the cap the NEWEST marks are kept and the note counts marks', () => {
  const hits = [];
  for (let i = 0; i < 80; i++) hits.push(at(1796230120 + i * 600, { signal: 'bullish' }));
  const out = sm.buildMarks(hits, { cap: 60, barSeconds: 60, priceStep: 1 });
  assert.strictEqual(out.marks.length, 60);
  assert.strictEqual(out.capped, true);
  assert.match(out.note, /showing 60 of 80/);
  assert.strictEqual(out.marks[out.marks.length - 1].time, 1796230120 + 79 * 600,
    'the newest must survive the cap');
});

test('the filter still applies, before grouping', () => {
  const t = 1796230120;
  const out = sm.buildMarks([
    at(t, { signal: 'bullish', tag: 'three-white-soldiers', short: '3WS' }),
    at(t, { signal: 'bullish', tag: 'hammer', short: 'HAM' }),
  ], { tags: ['hammer'] });
  assert.strictEqual(out.marks.length, 1);
  assert.strictEqual(out.marks[0].label.startsWith('HAM'), true);
  assert.strictEqual(out.totalPatterns, 1);
});

test('rubbish in gives no marks, not a throw', () => {
  for (const bad of [null, undefined, 'nope', 42, [null]]) {
    const out = sm.buildMarks(bad);
    assert.deepStrictEqual(out.marks, [], JSON.stringify(bad));
  }
});

// ── Full names, when Jim wants them ──────────────────────────────────────

test('the label can spell the patterns out instead of abbreviating', () => {
  const t = 1796230120;
  const { marks } = sm.buildMarks([
    at(t, { signal: 'bearish', tag: 'bearish-pin-bar', short: 'SPIN', title: 'Bearish Pin Bar',
            outcome: { pending: false, netAfter: -2.75 } }),
  ], { fullNames: true });
  assert.strictEqual(marks[0].label, 'Bearish Pin Bar -2.75');
});

// ── TVCM-64: the stack has to fit on the chart, on any timeframe ─────────
//
// The vertical step used to be the median RANGE of the patterns found — on Jim's
// 1-minute chart about two and a half points, which looked right. On his 5-minute chart
// the same rule gave 13.75 points a level: four levels reached 55 points away from the
// candle, and the visible price window was only 65 points tall. Measured 2026-12-06,
// **14 of the 18 marks inside the visible window were drawn off the top or the bottom of
// it.** The step has to come from how much room the chart actually has, not from how far
// the instrument happens to travel in a bar.
//
// "No overlap" is a statement about PIXELS, so the step is computed in pixels and
// converted to points through the visible range — which makes it the same gap on a
// 1-minute chart, a 5-minute chart and an instrument that trades in cents.

test('the vertical step is a fixed number of pixels, whatever the timeframe', () => {
  // The same pane, the same price window: the same step in points.
  const oneMin  = sm.stackPlanFor({ visiblePriceRange: 65, panePixels: 843, medianBarRange: 2.5 });
  const fiveMin = sm.stackPlanFor({ visiblePriceRange: 65, panePixels: 843, medianBarRange: 13.75 });
  assert.strictEqual(oneMin.priceStep, fiveMin.priceStep,
    'the bar range must no longer decide how far a mark is flung');
  assert.strictEqual(oneMin.levels, fiveMin.levels);
});

test('the whole stack fits inside the visible price window', () => {
  const plan = sm.stackPlanFor({ visiblePriceRange: 65, panePixels: 843, medianBarRange: 13.75 });
  const furthest = plan.priceStep * plan.levels;
  assert.ok(furthest < 65 * 0.35,
    `the top level must stay well inside the window, got ${furthest} of 65 points`);
  assert.ok(plan.levels >= 4, 'and there must still be room to stack');
});

test('a narrow price window gives a small step, a wide one a large step', () => {
  const tight = sm.stackPlanFor({ visiblePriceRange: 10, panePixels: 843 });
  const wide  = sm.stackPlanFor({ visiblePriceRange: 200, panePixels: 843 });
  assert.ok(wide.priceStep > tight.priceStep * 10,
    'the step must track the window, because that is what "a label high" means');
});

test('the step never collapses below a tick', () => {
  const plan = sm.stackPlanFor({ visiblePriceRange: 0.4, panePixels: 843 });
  assert.ok(plan.priceStep >= 0.25, `got ${plan.priceStep}`);
});

test('a chart that will not say how tall it is falls back to the old rule, unchanged', () => {
  for (const bad of [{}, { visiblePriceRange: 0, panePixels: 843 },
                     { visiblePriceRange: 65, panePixels: 0 },
                     { visiblePriceRange: NaN, panePixels: 843 }, null, undefined]) {
    const plan = sm.stackPlanFor({ ...(bad || {}), medianBarRange: 13.75 });
    assert.strictEqual(plan.priceStep, 13.75, JSON.stringify(bad));
    assert.strictEqual(plan.levels, sm.DEFAULT_LEVELS, 'and the old level count with it');
  }
  // No median either: still a step, never zero.
  assert.strictEqual(sm.stackPlanFor({}).priceStep, 0.25);
});

test('the plan drives the stack, so 5m marks stay beside their candles', () => {
  // Three bearish patterns in a row, 5 minutes apart: they must stack, and the highest
  // of them must still be within the visible window of the candle it belongs to.
  const t = 1796230200, step5 = 300;
  const hits = [0, 1, 2].map(i => at(t + i * step5, {
    signal: 'bearish', tag: 'three-black-crows', short: '3BC',
    high: 7300, low: 7290, outcome: { pending: false, netAfter: -3 },
  }));
  const plan = sm.stackPlanFor({ visiblePriceRange: 65, panePixels: 843 });
  const { marks } = sm.buildMarks(hits, { barSeconds: step5, ...plan });
  assert.strictEqual(marks.length, 3);
  assert.deepStrictEqual(marks.map(m => m.level), [0, 1, 2], 'they must stack, not pile up');
  const furthest = Math.max(...marks.map(m => m.price)) - 7300;
  assert.ok(furthest < 65 / 2,
    `the highest mark must stay on screen, got ${furthest} points above the high`);
});
