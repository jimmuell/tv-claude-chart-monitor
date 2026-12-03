'use strict';

// Marking a pattern's candles on Jim's own TradingView chart.
//
// This is the ONE approved write to the chart (TVCM-56; TVCM-55 forbade all of them).
// It is a shaded box from the pattern's first candle to its last, high to low, labelled
// with the pattern name, so Jim can find on the chart the thing the card is describing.
//
// The mechanism is TradingView's own drawing API — createMultipointShape / removeEntity
// — not the TA Levels Pine indicator. Measured on Jim's chart 2026-12-01: the indicator
// takes numeric inputs for horizontal levels and cannot express a box bounded by two
// candle TIMES, while the drawing API does it in one call and gives back an id.
//
// The rule that matters more than the drawing: Jim already has his own drawings on that
// chart (an arrow and a fib retracement, measured the same day). Clear must remove
// TVCM's highlight and nothing else, ever — including after a restart has forgotten the
// id it created.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const ch = require(path.join(__dirname, '../../src/shared/chart-highlight.js'));

// Jim's real drawings, as getAllShapes()/getProperties() returned them.
const JIMS_ARROW = { id: '1730K6', name: 'arrow', text: '' };
const JIMS_FIB   = { id: 'd4B9a4', name: 'fib_retracement' };   // no text key at all
const TVCM_BOX   = { id: 'zz99', name: 'rectangle', text: 'TVCM · Three White Soldiers' };

// ── Whose drawing is it ──────────────────────────────────────────────────

test('TVCM’s own highlight is recognised by its tag', () => {
  assert.strictEqual(ch.isTvcmShape(TVCM_BOX), true);
  assert.strictEqual(ch.HIGHLIGHT_PREFIX, 'TVCM · ');
});

test('Jim’s drawings are never TVCM’s — this is the one that must not break', () => {
  assert.strictEqual(ch.isTvcmShape(JIMS_ARROW), false, 'an arrow with empty text');
  assert.strictEqual(ch.isTvcmShape(JIMS_FIB), false, 'a shape with no text key at all');
  for (const bad of [null, undefined, {}, { text: null }, { text: 0 }, { text: 'TVCM' },
                     { text: 'my TVCM · note' }, { text: ' TVCM · leading space' }]) {
    assert.strictEqual(ch.isTvcmShape(bad), false, JSON.stringify(bad));
  }
});

test('a label that happens to mention TVCM in the middle is still Jim’s', () => {
  assert.strictEqual(ch.isTvcmShape({ text: 'watch this, TVCM · said so' }), false);
  assert.strictEqual(ch.isTvcmShape({ text: 'TVCM · ' }), true, 'the bare tag is ours');
});

test('the label carries the pattern name after the tag', () => {
  // TVCM-58 split the tag: a card's box now says "card", so the session marks can be told
  // apart from it and neither sweep removes the other's work.
  assert.strictEqual(ch.highlightLabel('Three White Soldiers'), 'TVCM · card · Three White Soldiers');
  assert.ok(ch.isTvcmShape({ text: ch.highlightLabel('Hammer') }));
  // Whatever the AI called it, the tag still leads.
  assert.ok(ch.highlightLabel('').startsWith(ch.HIGHLIGHT_PREFIX));
  assert.ok(ch.highlightLabel(null).startsWith(ch.HIGHLIGHT_PREFIX));
});

// ── The box itself ───────────────────────────────────────────────────────

const BARS = [
  { time: 1796000000, open: 7349.25, high: 7352.00, low: 7348.00, close: 7351.50 },
  { time: 1796000060, open: 7351.50, high: 7354.25, low: 7350.75, close: 7353.75 },
  { time: 1796000120, open: 7353.75, high: 7356.00, low: 7352.50, close: 7355.25 },
];

test('the box spans the pattern’s first candle to its last, high to low', () => {
  const b = ch.boxFor(BARS);
  assert.strictEqual(b.fromTime, 1796000000);
  assert.strictEqual(b.toTime, 1796000120);
  assert.strictEqual(b.high, 7356.00, 'the highest high of the pattern');
  assert.strictEqual(b.low, 7348.00, 'the lowest low of the pattern');
});

test('a one-candle pattern still gets a box with width', () => {
  // A zero-width rectangle is invisible, so a single candle is padded by one bar.
  const b = ch.boxFor([BARS[0]], { barSeconds: 60 });
  assert.strictEqual(b.fromTime, 1796000000 - 30);
  assert.strictEqual(b.toTime, 1796000000 + 30);
  assert.strictEqual(b.high, 7352.00);
  assert.strictEqual(b.low, 7348.00);
});

test('no bars means no box, rather than a box at zero', () => {
  for (const bad of [null, undefined, [], [null]]) {
    assert.strictEqual(ch.boxFor(bad), null, JSON.stringify(bad));
  }
});

// ── The page expressions ─────────────────────────────────────────────────

test('the draw expression clears TVCM’s previous box before making a new one', () => {
  // "At most ONE TVCM highlight on the chart at a time" (TVCM-56).
  const expr = ch.highlightExpression({ bars: BARS, label: 'Three White Soldiers', barSeconds: 300 });
  assert.match(expr, /createMultipointShape/);
  assert.match(expr, /removeEntity/, 'it must clear its own first');
  assert.ok(expr.indexOf('removeEntity') < expr.indexOf('createMultipointShape'),
    'the clear must happen before the draw, or two boxes can exist at once');
  assert.match(expr, /TVCM · card · Three White Soldiers/);
  assert.match(expr, /rectangle/);
});

test('NEITHER expression can remove everything — the one unrecoverable mistake', () => {
  // removeAllShapes() would delete Jim's arrow and his fib retracement with no undo.
  for (const expr of [ch.highlightExpression({ bars: BARS, label: 'x' }), ch.clearExpression()]) {
    assert.ok(!/removeAllShapes/.test(expr), 'removeAllShapes must never appear');
    assert.ok(!/removeAllStudies/.test(expr));
  }
});

test('both expressions remove only shapes carrying the tag', () => {
  for (const expr of [ch.highlightExpression({ bars: BARS, label: 'x' }), ch.clearExpression()]) {
    assert.match(expr, /TVCM/, 'the tag must be in the expression');
    // The removal must be guarded by a text test, not applied to every shape.
    assert.match(expr, /getProperties/);
    // Either sense of the guard is fine; what matters is that the removal is gated on
    // the tag at all, rather than applied to every shape the chart returns.
    assert.match(expr, /indexOf\(PREFIX\) (===|!==) 0|startsWith\(PREFIX\)/);
  }
});

test('neither expression moves or zooms the chart', () => {
  // The prompt is explicit: it must not move Jim's view.
  for (const expr of [ch.highlightExpression({ bars: BARS, label: 'x' }), ch.clearExpression()]) {
    for (const forbidden of ['setVisibleRange', 'scrollPosition', 'setZoom', 'zoomIn', 'zoomOut',
                             'setSymbol', 'setResolution', 'setChartType']) {
      assert.ok(!expr.includes(forbidden), `${forbidden} must not appear`);
    }
  }
});

test('no expression can reach an order route', () => {
  for (const expr of [ch.highlightExpression({ bars: BARS, label: 'x' }), ch.clearExpression()]) {
    for (const forbidden of ['placeOrder', 'modifyOrder', 'cancelOrder', 'closePosition',
                             'reversePosition', 'createOrderLine', 'createPositionLine',
                             '_activeBroker', 'trading(']) {
      assert.ok(!expr.includes(forbidden), `${forbidden} must not appear`);
    }
  }
});

test('the drawing is locked and kept out of Jim’s saved layout', () => {
  const expr = ch.highlightExpression({ bars: BARS, label: 'x' });
  // It is TVCM's, not his: he should not have to delete it by hand, and it must not be
  // saved into the chart he keeps.
  assert.match(expr, /disableSave:\s*true/);
  assert.match(expr, /disableUndo:\s*true/);
  assert.match(expr, /lock:\s*true/);
});

test('a pattern with no bars produces no draw expression at all', () => {
  assert.strictEqual(ch.highlightExpression({ bars: [], label: 'x' }), null);
  assert.strictEqual(ch.highlightExpression({ bars: null, label: 'x' }), null);
  assert.strictEqual(ch.highlightExpression(null), null);
});

test('the label is escaped, so a quote in a pattern name cannot break the expression', () => {
  const expr = ch.highlightExpression({ bars: BARS, label: 'the "big" one\'s \\ pattern' });
  assert.ok(expr.includes(JSON.stringify(ch.highlightLabel('the "big" one\'s \\ pattern'))),
    'the label must go in as JSON, not as raw text');
});

// ── TVCM-57: how wide is a bar, and what does a card ask for ─────────────
//
// TVCM-56 recorded that createMultipointShape "does not render" on TradingView Desktop
// 3.5.1. That was measured wrong. Jim's TradingView window was occluded behind a
// full-screen remote-desktop session, so its renderer was parked — document.visibilityState
// "hidden", ZERO animation frames in 600ms — and the chart canvas had not repainted since
// before the shape was created. Every screenshot showed a stale frame, which is why the
// box, the arrows and the text all "failed" identically.
//
// Measured again on 2026-12-02 with the renderer woken (Emulation.setFocusEmulationEnabled,
// which does not move, raise or focus the window): arrow_down, arrow_up, text, balloon,
// note and rectangle ALL render. 70,878 pixels changed when the six were removed.

test('the bar interval is read from the candles themselves', () => {
  const at = (n) => ({ time: 1796000000 + n * 300, high: 1, low: 0 });
  assert.strictEqual(ch.barSecondsFrom([at(0), at(1), at(2)]), 300, '5m bars');
  assert.strictEqual(ch.barSecondsFrom([at(0), at(1)]), 300);
  // A session gap must not become "the bar size" — the median ignores one outlier.
  assert.strictEqual(ch.barSecondsFrom([at(0), at(1), at(2), { time: 1796000000 + 90000 }]), 300);
});

test('a bar interval that cannot be told is null, not a guess', () => {
  for (const bad of [null, undefined, [], [{ time: 1796000000 }], 'nope']) {
    assert.strictEqual(ch.barSecondsFrom(bad), null, JSON.stringify(bad));
  }
});

test('a card with candles becomes a mark request; one without becomes nothing', () => {
  const bars = [
    { time: 1796000000, open: 1, high: 4, low: 0, close: 3 },
    { time: 1796000300, open: 3, high: 6, low: 2, close: 5 },
  ];
  const req = ch.markRequestFor({ name: 'Bullish Engulfing', view: { tag: 'bullish-engulfing', bars, chart: bars } });
  assert.strictEqual(req.label, 'Bullish Engulfing');
  assert.strictEqual(req.barSeconds, 300);
  assert.deepStrictEqual(req.bars, bars);

  for (const bad of [null, undefined, {}, { name: 'x' }, { name: 'x', view: { bars: [] } }]) {
    assert.strictEqual(ch.markRequestFor(bad), null, JSON.stringify(bad));
  }
});

test('a one-candle pattern still gets a bar width, from its context candles', () => {
  // Its own single bar has no gap to measure, so the surrounding chart supplies it.
  const chart = [0, 1, 2, 3].map(n => ({ time: 1796000000 + n * 60, high: 1, low: 0 }));
  const req = ch.markRequestFor({ name: 'Hammer', view: { tag: 'hammer', bars: [chart[2]], chart } });
  assert.strictEqual(req.barSeconds, 60);
  assert.strictEqual(req.bars.length, 1);
});


test('the draw expression AWAITS createMultipointShape, so ok means a real id', () => {
  // Measured live 2026-12-02: createMultipointShape returns a PROMISE. Unawaited, the
  // expression set out.id to the promise object — which JSON.stringify writes as {} and
  // which is truthy, so `ok: true` was reported without anything having been confirmed,
  // and the id came back useless. The box was still created, so the bug was invisible
  // until the returned id was read.
  const expr = ch.highlightExpression({ bars: BARS, label: 'x', barSeconds: 60 });
  assert.match(expr, /async\s*\(\s*\)\s*=>/, 'the expression must be async to await the create');
  assert.match(expr, /await\s+chart\.createMultipointShape/, 'the create must be awaited');
});

// ── TVCM-58: two families of mark that must not remove each other ────────
//
// v0.3.0 puts two kinds of TVCM drawing on the chart at once: the single box from a
// pattern CARD, and the session-wide marks from "Show today's patterns". Each must clear
// only its own, or one feature silently deletes the other's work.
//
// Both still live under the "TVCM · " family, which is still the only thing TVCM will
// ever remove — Jim's own drawings are outside it and stay outside it.

test('the card box and the session marks are told apart by their tag', () => {
  assert.strictEqual(ch.CARD_PREFIX, 'TVCM · card · ');
  // TVCM-63: INVISIBLE on purpose. This tag is drawn sixty times over, and a zero-width
  // space survives TradingView's round-trip byte for byte (measured on Jim's chart), so
  // the ownership proof costs nothing on screen.
  assert.strictEqual(ch.SESSION_MARK.codePointAt(0), 0x200b);
  assert.strictEqual(ch.SESSION_MARK.length, 1, 'one character, zero width');

  const card    = { text: 'TVCM · card · Three White Soldiers' };
  const session = { text: '\u200b3WS +4.25' };
  const legacy  = { text: 'TVCM·3WS +4.25' };
  assert.strictEqual(ch.isSessionShape(legacy), true, 'older marks are still ours to remove');
  assert.strictEqual(ch.isCardShape(legacy), false, 'and the card sweep must not take them');
  assert.strictEqual(ch.isCardShape(card), true);
  assert.strictEqual(ch.isCardShape(session), false, 'Clear on a card must not touch session marks');
  assert.strictEqual(ch.isSessionShape(session), true);
  assert.strictEqual(ch.isSessionShape(card), false, 'Hide all must not touch the card box');
  // Both are still TVCM's, and so still removable by TVCM.
  assert.strictEqual(ch.isTvcmShape(card), true);
  assert.strictEqual(ch.isTvcmShape(session), true);
});

test("Jim's drawings are outside both families, whatever they say", () => {
  for (const bad of [JIMS_ARROW, JIMS_FIB, null, {}, { text: 'TVCM' },
                     { text: 'my TVCM · card · note' }, { text: ' TVCM·x' },
                     { text: 'x\u200bnot at the start' }]) {
    assert.strictEqual(ch.isCardShape(bad), false, JSON.stringify(bad));
    assert.strictEqual(ch.isSessionShape(bad), false, JSON.stringify(bad));
  }
});

test('a v0.2.9 box left over from before the split is cleared by the CARD sweep', () => {
  // The old tag was a bare "TVCM · <name>". An orphan of one must not be stranded on the
  // chart for ever, and it was a card box, so the card sweep is the one that owns it.
  const legacy = { text: 'TVCM · Three White Soldiers' };
  assert.strictEqual(ch.isCardShape(legacy), true, 'the card sweep adopts the old tag');
  assert.strictEqual(ch.isSessionShape(legacy), false, 'the session sweep must not');
});

test('the card expressions only ever sweep card shapes', () => {
  const expr = ch.highlightExpression({ bars: BARS, label: 'x', barSeconds: 60 });
  for (const e of [expr, ch.clearExpression()]) {
    assert.ok(!/removeAllShapes/.test(e));
    assert.match(e, /SESSION_PREFIX/, 'it must know what to leave alone');
  }
  assert.match(expr, /TVCM · card · x/, 'the new box carries the card tag');
});
