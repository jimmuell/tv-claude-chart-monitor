'use strict';

// Which candles a pattern card is actually about, and whether TVCM's own rules agree.
//
// The analyzer panel shows pattern cards the LLM wrote: a name, a one-line meaning, a
// signal and a bar_offset. Nothing has ever tied that card to the bars it describes, so
// Jim could read "Three-White-Soldiers" and have no way to see which three candles were
// meant, or whether they really were three white soldiers.
//
// Two jobs here. First the mapping: a name becomes a tag and a candle count, and the
// pattern's candles are the N bars ENDING at bar_offset (0 = the just-closed bar, which
// is candles[n-2] in a snapshot — the last element is the still-forming bar).
//
// Second the cross-check, which is the part that earns its keep: the same detector in
// patterns.js is run over those exact bars. When it disagrees with the card, the card is
// marked "not confirmed — the AI's reading only". That is how Jim finds out the model
// was wrong, which is worth more than the pattern itself.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const pm = require(path.join(__dirname, '../../src/shared/pattern-map.js'));

/** A candle. Only OHLC matters here. */
const bar = (o, h, l, c, time = 0) => ({ time, open: o, high: h, low: l, close: c });

/** Filler bars so an offset has something to point at. */
const filler = (n) => Array.from({ length: n }, (_, i) => bar(100, 101, 99, 100, i));

// A real three-white-soldiers run: three rising green bodies, each closing above the last.
const SOLDIERS = [
  bar(100, 105, 99.5, 104, 1),
  bar(104, 109, 103.5, 108, 2),
  bar(108, 113, 107.5, 112, 3),
];

// ── Naming ───────────────────────────────────────────────────────────────

test('AI names are normalised however they are written', () => {
  for (const name of ['Three-White-Soldiers', 'three white soldiers', 'THREE_WHITE_SOLDIERS',
                      '  Three   White  Soldiers  ', 'ThreeWhiteSoldiers']) {
    assert.strictEqual(pm.normalisePatternName(name), 'three-white-soldiers', name);
  }
  assert.strictEqual(pm.normalisePatternName('Bullish Engulfing'), 'bullish-engulfing');
  assert.strictEqual(pm.normalisePatternName('Doji'), 'doji');
  assert.strictEqual(pm.normalisePatternName(null), '');
});

test('every known pattern says how many candles it is', () => {
  assert.strictEqual(pm.lookupPattern('Three-White-Soldiers').candles, 3);
  assert.strictEqual(pm.lookupPattern('Bullish Engulfing').candles, 2);
  assert.strictEqual(pm.lookupPattern('Hammer').candles, 1);
  assert.strictEqual(pm.lookupPattern('Inside Bar').candles, 2);
  assert.strictEqual(pm.lookupPattern('Doji').candles, 1);
  for (const k of ['Three-White-Soldiers', 'Bullish Engulfing', 'Hammer']) {
    assert.strictEqual(pm.lookupPattern(k).known, true, k);
  }
});

test('every NOTABLE tag in patterns.js has a length, or the map is incomplete', () => {
  const { NOTABLE } = require(path.join(__dirname, '../../src/shared/patterns.js'));
  const missing = [...NOTABLE].filter(t => !pm.PATTERN_LENGTHS[t]);
  assert.deepStrictEqual(missing, [], 'these NOTABLE tags have no candle count');
  // Plus the three the prompt names explicitly, which are not in NOTABLE.
  for (const t of ['inside-bar', 'doji', 'bullish-pin-bar', 'bearish-pin-bar']) {
    assert.ok(pm.PATTERN_LENGTHS[t], t);
  }
});

// ── Which candles ────────────────────────────────────────────────────────

test('the pattern is the N bars ENDING at bar_offset', () => {
  const bars = filler(10).concat(SOLDIERS);        // 13 closed bars, soldiers at the end
  const d = pm.describePattern({ name: 'Three-White-Soldiers', bar_offset: 0 }, bars);
  assert.strictEqual(d.candles, 3);
  assert.strictEqual(d.toIndex, 12, 'bar_offset 0 is the last CLOSED bar');
  assert.strictEqual(d.fromIndex, 10);
  assert.deepStrictEqual(d.bars.map(b => b.close), [104, 108, 112]);
});

test('a bar_offset of 2 steps the whole window back', () => {
  const bars = filler(10).concat(SOLDIERS, filler(2));
  const d = pm.describePattern({ name: 'Three-White-Soldiers', bar_offset: 2 }, bars);
  assert.strictEqual(d.toIndex, 12);
  assert.strictEqual(d.fromIndex, 10);
  assert.deepStrictEqual(d.bars.map(b => b.close), [104, 108, 112]);
});

test('a window that runs off the start of the data is clamped and said so', () => {
  const d = pm.describePattern({ name: 'Three-White-Soldiers', bar_offset: 0 }, SOLDIERS.slice(0, 2));
  assert.strictEqual(d.bars.length, 2);
  assert.strictEqual(d.truncated, true);
  assert.strictEqual(d.confirmed, null, 'nothing can be confirmed from a short window');
});

test('an unknown name shows the bar at its offset and says the length is unknown', () => {
  const bars = filler(10).concat(SOLDIERS);
  const d = pm.describePattern({ name: 'Spinning Top Supreme', bar_offset: 1 }, bars);
  assert.strictEqual(d.known, false);
  assert.strictEqual(d.candles, 1, 'fall back to the single bar at the offset');
  assert.strictEqual(d.lengthUnknown, true);
  assert.deepStrictEqual(d.bars.map(b => b.close), [108]);
  assert.strictEqual(d.confirmed, null, 'there is no rule to check it against');
  assert.match(d.confirmText, /length unknown/i);
});

// ── The cross-check ──────────────────────────────────────────────────────

test('a real three-white-soldiers run is confirmed by TVCM’s own rules', () => {
  const bars = filler(10).concat(SOLDIERS);
  const d = pm.describePattern({ name: 'Three-White-Soldiers', bar_offset: 0 }, bars);
  assert.strictEqual(d.confirmed, true);
  assert.match(d.confirmText, /confirmed by TVCM/i);
});

test('a NEAR MISS is not confirmed — the third candle fails to close higher', () => {
  // Three green bodies, but the third closes BELOW the second. The eye might call it
  // three soldiers; the rule does not, and the card must say so.
  const nearMiss = [
    bar(100, 105, 99.5, 104, 1),
    bar(104, 109, 103.5, 108, 2),
    bar(105, 108, 104.5, 107, 3),
  ];
  const bars = filler(10).concat(nearMiss);
  const d = pm.describePattern({ name: 'Three-White-Soldiers', bar_offset: 0 }, bars);
  assert.strictEqual(d.confirmed, false);
  assert.match(d.confirmText, /not confirmed/i);
  assert.match(d.confirmText, /AI/);
});

test('the cross-check runs the RIGHT detector for the length', () => {
  // 1-candle: a hammer — long lower wick, small body, tiny upper wick.
  const hammer = bar(100, 100.3, 94, 100.1, 9);
  assert.strictEqual(pm.describePattern({ name: 'Hammer', bar_offset: 0 },
    filler(5).concat([hammer])).confirmed, true);

  // 2-candle: a bullish engulfing — a red bar then a bigger green one that swallows it.
  const pair = [bar(100, 100.5, 97, 98, 1), bar(97.5, 103, 97.4, 102, 2)];
  assert.strictEqual(pm.describePattern({ name: 'Bullish Engulfing', bar_offset: 0 },
    filler(5).concat(pair)).confirmed, true);

  // ...and the same two bars are NOT three white soldiers.
  assert.strictEqual(pm.describePattern({ name: 'Three-White-Soldiers', bar_offset: 0 },
    filler(5).concat(pair.concat([bar(102, 103, 101, 101, 3)]))).confirmed, false);
});

test('a doji is confirmed on its own candle', () => {
  const doji = bar(100, 102, 98, 100.05, 9);
  assert.strictEqual(pm.describePattern({ name: 'Doji', bar_offset: 0 },
    filler(5).concat([doji])).confirmed, true);
  assert.strictEqual(pm.describePattern({ name: 'Doji', bar_offset: 0 },
    filler(5).concat([bar(100, 105, 99, 104.5, 9)])).confirmed, false);
});

test('no bars at all is answered, not thrown on', () => {
  for (const bad of [null, undefined, []]) {
    const d = pm.describePattern({ name: 'Hammer', bar_offset: 0 }, bad);
    assert.strictEqual(d.bars.length, 0, String(bad));
    assert.strictEqual(d.confirmed, null);
  }
  assert.strictEqual(pm.describePattern(null, filler(5)).known, false);
});

test('the chart window is the pattern plus context, clamped to what exists', () => {
  const bars = filler(30).concat(SOLDIERS);
  const d = pm.describePattern({ name: 'Three-White-Soldiers', bar_offset: 0 }, bars, { chartBars: 12 });
  assert.strictEqual(d.chart.length, 12, 'the small chart shows ~12 bars');
  assert.strictEqual(d.chart[d.chart.length - 1].close, 112, 'ending at the pattern');
  // The highlight indices point into the CHART array, not the full series.
  assert.deepStrictEqual(d.chartHighlight, [9, 10, 11]);
  // And a short series is not padded with inventions.
  const few = pm.describePattern({ name: 'Hammer', bar_offset: 0 }, filler(4), { chartBars: 12 });
  assert.strictEqual(few.chart.length, 4);
});

// ── The tally behind the library view ───────────────────────────────────

test('patterns are counted across the whole series by TVCM\u2019s own rules', () => {
  const bars = filler(5).concat(SOLDIERS);
  const counts = pm.countPatterns(bars);
  assert.strictEqual(counts['three-white-soldiers'], 1);
  // The filler bars are flat-bodied dojis, so they are counted as such — the tally is
  // the detector's opinion, not a curated list.
  assert.ok(counts['doji'] >= 5);
  // Nothing invents a pattern that is not there.
  assert.strictEqual(counts['three-black-crows'], undefined);
  assert.strictEqual(counts['morning-star'], undefined);
});

test('the tally only ever contains tags the map knows', () => {
  const counts = pm.countPatterns(filler(10).concat(SOLDIERS));
  for (const tag of Object.keys(counts)) {
    assert.ok(pm.PATTERN_LENGTHS[tag], `${tag} is counted but has no length`);
  }
});

test('counting empty or broken input returns an empty tally, not a throw', () => {
  for (const bad of [null, undefined, [], [null, undefined]]) {
    assert.deepStrictEqual(pm.countPatterns(bad), {}, String(bad));
  }
});
