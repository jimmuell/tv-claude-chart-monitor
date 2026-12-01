'use strict';

// The teaching half: what each pattern is, and a checklist ticked against real candles.
//
// There are deliberately TWO halves to this feature and they must not drift.
// `pattern-map.js` is CommonJS because it calls patterns.js, and the main process uses
// it to decide whether a pattern is really there. `pattern-library.mjs` is ESM because
// the renderer imports it (the renderer may not load CommonJS — TVCM-46), and it holds
// the words and the checklist. The first test below is the one that keeps them honest.
//
// The checklist is NOT the adjudicator and is not meant to agree line-for-line with the
// detector. Its job is to show Jim WHICH part a near-miss failed — "each closes higher
// ✗" — which a single pass/fail verdict cannot do.

const { test, before } = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const url    = require('url');

const pm = require(path.join(__dirname, '../../src/shared/pattern-map.js'));
let lib;
before(async () => {
  lib = await import(url.pathToFileURL(path.join(__dirname, '../../src/shared/pattern-library.mjs')).href);
});

const bar = (o, h, l, c, time = 0) => ({ time, open: o, high: h, low: l, close: c });
const SOLDIERS = [
  bar(100, 105, 99.5, 104, 1),
  bar(104, 109, 103.5, 108, 2),
  bar(108, 113, 107.5, 112, 3),
];

// ── The two halves must agree ────────────────────────────────────────────

test('every pattern the map knows has a library entry, and they agree on length', () => {
  const mapTags = Object.keys(pm.PATTERN_LENGTHS).sort();
  const libTags = Object.keys(lib.PATTERN_LIBRARY).sort();
  assert.deepStrictEqual(libTags, mapTags,
    'pattern-map.js (CommonJS) and pattern-library.mjs (ESM) know different patterns');
  for (const tag of mapTags) {
    assert.strictEqual(lib.PATTERN_LIBRARY[tag].candles, pm.PATTERN_LENGTHS[tag],
      `${tag}: the two halves disagree about how many candles it is`);
  }
});

test('every entry is complete — a half-written one would render a blank card', () => {
  for (const [tag, e] of Object.entries(lib.PATTERN_LIBRARY)) {
    assert.ok(typeof e.title === 'string' && e.title.length >= 4, `${tag}.title`);
    // The three prose fields are the ones that have to actually say something.
    for (const field of ['meaning', 'usually', 'cancels']) {
      assert.ok(typeof e[field] === 'string' && e[field].length > 20, `${tag}.${field}`);
    }
    assert.ok(['bullish', 'bearish', 'neutral'].includes(e.signal), `${tag}.signal`);
    assert.ok(Array.isArray(e.ideal) && e.ideal.length === e.candles,
      `${tag}.ideal must have one diagram candle per real candle`);
    for (const c of e.ideal) {
      assert.ok(c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close),
        `${tag}: a diagram candle is impossible`);
    }
    assert.ok(e.checklist.length >= 2 && e.checklist.length <= 4,
      `${tag}: the prompt asks for 3-4 checklist lines (2 is allowed where there is no more to say)`);
    for (const line of e.checklist) {
      assert.ok(typeof line.label === 'string' && line.label.length > 5, `${tag}: checklist label`);
      assert.strictEqual(typeof line.test, 'function', `${tag}: checklist test`);
    }
  }
});

test('the NOTABLE set and the pin/inside/doji extras are all covered', () => {
  const { NOTABLE } = require(path.join(__dirname, '../../src/shared/patterns.js'));
  for (const t of NOTABLE) assert.ok(lib.PATTERN_LIBRARY[t], `NOTABLE pattern ${t} has no entry`);
  for (const t of ['inside-bar', 'doji', 'bullish-pin-bar', 'bearish-pin-bar']) {
    assert.ok(lib.PATTERN_LIBRARY[t], t);
  }
});

// ── The checklist against real candles ───────────────────────────────────

test('a real three-white-soldiers run ticks every line', () => {
  const lines = lib.runChecklist('three-white-soldiers', SOLDIERS);
  assert.strictEqual(lines.length, 4);
  assert.ok(lines.every(l => l.met), JSON.stringify(lines));
});

test('a near miss ticks the lines it meets and fails the one it does not', () => {
  // Three green bodies, but the third closes BELOW the second. This is the whole point
  // of the checklist: a single "not confirmed" would not say which part failed.
  const nearMiss = [
    bar(100, 105, 99.5, 104, 1),
    bar(104, 109, 103.5, 108, 2),
    bar(105, 108, 104.5, 107, 3),
  ];
  const lines = lib.runChecklist('three-white-soldiers', nearMiss);
  const by = Object.fromEntries(lines.map(l => [l.label, l.met]));
  assert.strictEqual(by['three green candles in a row'], true);
  assert.strictEqual(by['each one closes higher than the last'], false, 'the failing line');
  // And TVCM's own detector agrees it is not a pattern.
  assert.strictEqual(pm.confirmTag('three-white-soldiers', nearMiss), false);
});

test('a checklist never throws, whatever it is handed', () => {
  for (const bad of [null, undefined, [], [null], [{}], SOLDIERS.slice(0, 1)]) {
    const lines = lib.runChecklist('three-white-soldiers', bad);
    assert.strictEqual(lines.length, 4, JSON.stringify(bad));
    assert.ok(lines.every(l => typeof l.met === 'boolean'));
  }
  assert.deepStrictEqual(lib.runChecklist('no-such-pattern', SOLDIERS), []);
});

test('a hammer ticks its lines, and a plain green bar does not', () => {
  const hammer = bar(100, 100.3, 94, 100.1);
  assert.ok(lib.runChecklist('hammer', [hammer]).every(l => l.met));
  const plain = bar(100, 105, 99, 104.5);
  assert.ok(lib.runChecklist('hammer', [plain]).some(l => !l.met));
});

test('an engulfing pair ticks all four, and a non-engulfing pair does not', () => {
  const pair = [bar(100, 100.5, 97, 98), bar(97.5, 103, 97.4, 102)];
  assert.ok(lib.runChecklist('bullish-engulfing', pair).every(l => l.met));
  const notQuite = [bar(100, 100.5, 97, 98), bar(98.5, 101, 98.4, 99.5)];
  assert.ok(lib.runChecklist('bullish-engulfing', notQuite).some(l => !l.met));
});

test('the checklist agrees with the detector on the clear cases', () => {
  // Not a contract — they answer different questions — but where the detector is certain
  // the teaching lines should not be saying the opposite.
  const cases = [
    ['three-white-soldiers', SOLDIERS, true],
    ['hammer', [bar(100, 100.3, 94, 100.1)], true],
    ['bullish-engulfing', [bar(100, 100.5, 97, 98), bar(97.5, 103, 97.4, 102)], true],
    ['doji', [bar(100, 102, 98, 100.05)], true],
    ['bearish-marubozu', [bar(110, 110.1, 100, 100.1)], true],
  ];
  for (const [tag, bars, expected] of cases) {
    assert.strictEqual(pm.confirmTag(tag, bars), expected, `${tag}: detector`);
    const lines = lib.runChecklist(tag, bars);
    assert.ok(lines.every(l => l.met), `${tag}: checklist disagrees — ${JSON.stringify(lines)}`);
  }
});

// ── The library view ─────────────────────────────────────────────────────

test('every pattern is listed for the library view, alphabetically', () => {
  const all = lib.allPatterns();
  assert.strictEqual(all.length, Object.keys(lib.PATTERN_LIBRARY).length);
  const titles = all.map(p => p.title);
  assert.deepStrictEqual(titles, titles.slice().sort());
  assert.ok(all.every(p => p.tag && p.title && p.ideal.length > 0));
});

test('an unknown tag returns null rather than a blank entry', () => {
  assert.strictEqual(lib.libraryEntry('no-such-pattern'), null);
  assert.strictEqual(lib.libraryEntry(null), null);
  assert.strictEqual(lib.libraryEntry(''), null);
});

// ── Where to find it on the chart (TVCM-56) ─────────────────────────────

test('the card says when the pattern happened, on what timeframe, and at what prices', () => {
  // Jim: "I want to see the pattern defined for the setup so I can find it on the chart."
  // 1796142600 = 2026-12-01 10:30 CT, 1796143200 = 10:40 CT.
  const bars = [
    { time: 1796142600, open: 7411.25, high: 7412.50, low: 7405.25, close: 7412.00 },
    { time: 1796142900, open: 7411.75, high: 7414.75, low: 7396.75, close: 7403.50 },
    { time: 1796143200, open: 7403.75, high: 7409.75, low: 7401.75, close: 7404.50 },
  ];
  assert.strictEqual(lib.patternWhere(bars, '5'), '10:30\u201310:40 AM CT \u00b7 5m \u00b7 7396.75\u20137414.75');
});

test('a one-candle pattern reads as a moment, not a range', () => {
  const one = [{ time: 1796142600, open: 7411, high: 7412.5, low: 7405.25, close: 7412 }];
  assert.strictEqual(lib.patternWhere(one, '5'), '10:30 AM CT \u00b7 5m \u00b7 7405.25\u20137412.5');
});

test('an unknown timeframe is left out rather than guessed', () => {
  const one = [{ time: 1796142600, open: 7411, high: 7412.5, low: 7405.25, close: 7412 }];
  assert.strictEqual(lib.patternWhere(one, null), '10:30 AM CT \u00b7 7405.25\u20137412.5');
  assert.strictEqual(lib.patternWhere(one, ''), '10:30 AM CT \u00b7 7405.25\u20137412.5');
});

test('no bars means no line at all, rather than an empty one', () => {
  for (const bad of [null, undefined, [], [null]]) {
    assert.strictEqual(lib.patternWhere(bad, '5'), null, JSON.stringify(bad));
  }
});
