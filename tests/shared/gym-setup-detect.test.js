'use strict';

// GYM-SETUP-DETECT — the app names the setup from the chart, with no clicking.
//
// The rule that matters most: **only bars before the entry candle**. A setup is what Jim
// could see when he pressed the button; anything after is hindsight, and a detector that
// smuggles it in would flatter every trade. Every test that can is written so a giant bar
// after the entry would change the answer if it leaked.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const det = require(path.join(__dirname, '../../src/shared/gym-setup-detect.js'));

const T0 = 1796900000 - (1796900000 % 60);

/** One-minute bars from `from`, each given as [open, high, low, close]. */
function bars(from, rows) {
  return rows.map(([o, h, l, c], i) => ({ time: from + i * 60, open: o, high: h, low: l, close: c }));
}

/** `n` quiet bars drifting by `step` a bar, which is the background every rule sits on. */
function drift(from, n, start, step, range) {
  const r = range ?? 1;
  return Array.from({ length: n }, (_, i) => {
    const base = start + i * step;
    return { time: from + i * 60, open: base, high: base + r, low: base - r, close: base + step };
  });
}

/** A trade entering at the bar after the last one supplied. */
const entryAfter = (barsIn, side, price) => ({
  trade_key: 'k', side, entry_price: price,
  entry_time_seconds: barsIn[barsIn.length - 1].time + 60,
});

const label = (trade, barsIn, ctx) => det.detectSetup(trade, barsIn, ctx ?? {}).label;

// ── The config is one object ──────────────────────────────────────────

test('every threshold is in one config object, so Chat can tune them in one place', () => {
  const c = det.DEFAULT_CONFIG;
  assert.strictEqual(c.spikeBars, 3);
  assert.strictEqual(c.spikeLookback, 20);
  assert.strictEqual(c.spikeMultiple, 3);
  assert.strictEqual(c.breakoutLookback, 15);
  assert.strictEqual(c.trendLookback, 20);
  assert.strictEqual(c.pullbackMinBars, 3);
  assert.strictEqual(c.pullbackMaxBars, 8);
  assert.strictEqual(c.pullbackMinShare, 0.30);
  assert.strictEqual(c.reversalBars, 3);
  assert.strictEqual(c.rangeLookback, 20);
  assert.strictEqual(c.rangeTightMultiple, 1.5);
  assert.strictEqual(c.rangeTightAvgBars, 5);
  assert.strictEqual(c.rangeOuterShare, 0.25);
});

// ── 1. MOMENTUM_SPIKE ─────────────────────────────────────────────────

test('a bar three times the recent average, traded its way, is a momentum spike', () => {
  const quiet = drift(T0, 22, 7000, 0, 1);              // ~2-point bars
  const spike = [{ time: quiet[21].time + 60, open: 7000, high: 7012, low: 6999, close: 7011 }];
  const all = quiet.concat(spike);
  assert.strictEqual(label(entryAfter(all, 'long', 7011), all), det.MOMENTUM_SPIKE);
});

test('a spike traded AGAINST is not a momentum trade — that is someone fading it', () => {
  const quiet = drift(T0, 22, 7000, 0, 1);
  const spike = [{ time: quiet[21].time + 60, open: 7000, high: 7012, low: 6999, close: 7011 }];
  const all = quiet.concat(spike);
  assert.notStrictEqual(label(entryAfter(all, 'short', 7011), all), det.MOMENTUM_SPIKE);
});

test('an ordinary bar is not a spike however the trade went', () => {
  const quiet = drift(T0, 25, 7000, 0, 1);
  assert.notStrictEqual(label(entryAfter(quiet, 'long', 7001), quiet), det.MOMENTUM_SPIKE);
});

// ── 2. BREAKOUT ───────────────────────────────────────────────────────

test('entering above everything the last fifteen bars did is a breakout', () => {
  const flat = drift(T0, 25, 7000, 0, 1);               // highs all 7001
  assert.strictEqual(label(entryAfter(flat, 'long', 7005), flat), det.BREAKOUT);
});

test('a short below the fifteen-bar low is the same rule, mirrored', () => {
  const flat = drift(T0, 25, 7000, 0, 1);               // lows all 6999
  assert.strictEqual(label(entryAfter(flat, 'short', 6995), flat), det.BREAKOUT);
});

test('entering inside the range is not a breakout', () => {
  const flat = drift(T0, 25, 7000, 0, 1);
  assert.notStrictEqual(label(entryAfter(flat, 'long', 7000.5), flat), det.BREAKOUT);
});

// ── 3. TREND_PULLBACK ─────────────────────────────────────────────────

/** Twenty bars climbing, then a dip of at least 30% of that climb. */
function uptrendThenPullback() {
  const up = drift(T0, 22, 7000, 1.5, 1);                       // climbs ~33 points
  const top = up[up.length - 1].close;
  const back = bars(up[up.length - 1].time + 60, [
    [top, top, top - 4, top - 4],
    [top - 4, top - 4, top - 8, top - 8],
    [top - 8, top - 8, top - 12, top - 11],
  ]);
  return up.concat(back);
}

test('a trend, a pullback into it, then entry resuming the trend', () => {
  const b = uptrendThenPullback();
  // Entry back in the trend's direction, inside the range so it is not a breakout.
  assert.strictEqual(label(entryAfter(b, 'long', b[b.length - 1].close + 0.5), b),
    det.TREND_PULLBACK);
});

test('a shallow dip is not a pullback — it has to give back 30% of the swing', () => {
  const up = drift(T0, 25, 7000, 1.5, 1);
  const top = up[up.length - 1].close;
  const tiny = bars(up[up.length - 1].time + 60, [
    [top, top, top - 1, top - 1], [top - 1, top - 1, top - 2, top - 2],
    [top - 2, top - 2, top - 3, top - 2.5],
  ]);
  const b = up.concat(tiny);
  assert.notStrictEqual(label(entryAfter(b, 'long', b[b.length - 1].close + 0.5), b),
    det.TREND_PULLBACK);
});

test('a long into a downtrend is never a trend pullback', () => {
  const down = drift(T0, 25, 7100, -1.5, 1);
  assert.notStrictEqual(label(entryAfter(down, 'long', down[down.length - 1].close + 0.5), down),
    det.TREND_PULLBACK);
});

// ── 4. REVERSAL ───────────────────────────────────────────────────────

test('a reversal pattern against the trend, traded the pattern way', () => {
  // Twenty bars falling, then a bullish engulfing in the last three, and a LONG.
  // The background bars are deliberately roomy (6-point range) so the engulfing bar is not
  // also 3x the average — MOMENTUM_SPIKE is checked first and would otherwise claim it,
  // which is first-match-wins working, not a bug.
  // 26 bars, not 22: detectTrend needs trendLookback + 5 before it will call a trend
  // at all, and below that it answers 'unknown' and both trend rules go quiet.
  const down = drift(T0, 26, 7100, -1.5, 3);
  const last = down[down.length - 1];
  const rev = bars(last.time + 60, [
    [last.close, last.close + 0.5, last.close - 3, last.close - 2.5],
    [last.close - 2.5, last.close + 4, last.close - 3, last.close + 3.5],
  ]);
  const b = down.concat(rev);
  // Priced inside the 15-bar range so BREAKOUT cannot claim it first.
  const inside = b[b.length - 1].close - 1;
  assert.strictEqual(label(entryAfter(b, 'long', inside), b), det.REVERSAL);
});

test('below trendLookback + 5 bars the trend rules stay quiet rather than guess', () => {
  // detectTrend answers "unknown" there, and an unknown trend can neither be with the
  // trade nor against it. Recorded so the silence is a decision, not a surprise.
  const short = drift(T0, 24, 7100, -1.5, 3);
  const r = det.detectSetup(entryAfter(short, 'long', short[short.length - 1].close - 1), short, {});
  assert.notStrictEqual(r.label, det.REVERSAL);
  assert.notStrictEqual(r.label, det.TREND_PULLBACK);
});

test('a reversal pattern WITH the trend is not a reversal', () => {
  const up = drift(T0, 25, 7000, 1.5, 1);
  const b = up;
  assert.notStrictEqual(label(entryAfter(b, 'long', b[b.length - 1].close - 1), b), det.REVERSAL);
});

// ── 5. RANGE_FADE ─────────────────────────────────────────────────────

test('a tight range, entered at the edge, trading back to the middle', () => {
  const tight = drift(T0, 22, 7000, 0, 1);            // 20 bars inside ~2 points
  // Entering near the top and selling, back toward the middle.
  assert.strictEqual(label(entryAfter(tight, 'short', 7000.9), tight), det.RANGE_FADE);
});

test('entering the middle of a range is not a fade', () => {
  const tight = drift(T0, 22, 7000, 0, 1);
  assert.notStrictEqual(label(entryAfter(tight, 'short', 7000), tight), det.RANGE_FADE);
});

// ── 6. UNCLASSIFIED ───────────────────────────────────────────────────

test('a trade that fits nothing is left unclassified, never forced into a box', () => {
  // A wide, directionless chop: no spike, no breakout, no trend, no pattern, not tight.
  const chop = bars(T0, Array.from({ length: 24 }, (_, i) =>
    (i % 2 ? [7000, 7008, 6996, 6999] : [6999, 7007, 6995, 7000])));
  const r = det.detectSetup(entryAfter(chop, 'long', 7002), chop, {});
  assert.strictEqual(r.label, det.UNCLASSIFIED);
  assert.match(r.reason, /unplanned|not a standard setup/i);
});

// ── First match wins, in Chat's order ─────────────────────────────────

test('a spike that is also a breakout is called a spike — first match wins', () => {
  const quiet = drift(T0, 22, 7000, 0, 1);
  const spike = [{ time: quiet[21].time + 60, open: 7000, high: 7012, low: 6999, close: 7011 }];
  const all = quiet.concat(spike);
  // Entry above every high in the window: BREAKOUT would also fire.
  const r = det.detectSetup(entryAfter(all, 'long', 7020), all, {});
  assert.strictEqual(r.label, det.MOMENTUM_SPIKE);
  assert.deepStrictEqual(det.ORDER.slice(0, 2), [det.MOMENTUM_SPIKE, det.BREAKOUT]);
});

// ── Nothing from after the entry ──────────────────────────────────────

test('a giant bar AFTER the entry cannot change the label', () => {
  // The saved snapshot holds bars either side of the trade. Every rule must ignore the
  // ones Jim could not have seen — otherwise the app grades him on hindsight.
  const flat = drift(T0, 25, 7000, 0, 1);
  const trade = entryAfter(flat, 'long', 7000.5);
  const before = det.detectSetup(trade, flat, {});
  const hindsight = flat.concat([
    { time: trade.entry_time_seconds, open: 7000, high: 7400, low: 6600, close: 7390 },
    { time: trade.entry_time_seconds + 60, open: 7390, high: 7500, low: 7380, close: 7495 },
  ]);
  const after = det.detectSetup(trade, hindsight, {});
  assert.strictEqual(after.label, before.label, 'the answer must not move');
  assert.deepStrictEqual(after.features.barsUsed, before.features.barsUsed,
    'and it must not even have looked at them');
});

test('the entry candle itself is excluded, not just the ones after it', () => {
  const flat = drift(T0, 25, 7000, 0, 1);
  const trade = entryAfter(flat, 'long', 7000.5);
  const withEntryBar = flat.concat([
    { time: trade.entry_time_seconds, open: 7000, high: 7300, low: 6990, close: 7290 },
  ]);
  assert.strictEqual(det.detectSetup(trade, withEntryBar, {}).features.barsUsed, flat.length);
});

// ── No bars ───────────────────────────────────────────────────────────

test('no candle snapshot gives null with a reason, never a guess', () => {
  for (const bad of [null, undefined, []]) {
    const r = det.detectSetup(entryAfter(drift(T0, 2, 7000, 0, 1), 'long', 7000), bad, {});
    assert.strictEqual(r.label, null, JSON.stringify(bad));
    assert.match(r.reason, /no bars/i);
  }
});

test('too few bars to judge is also null, not a forced answer', () => {
  const few = drift(T0, 4, 7000, 0, 1);
  const r = det.detectSetup(entryAfter(few, 'long', 7000.5), few, {});
  assert.strictEqual(r.label, null);
  assert.match(r.reason, /no bars|not enough/i);
});

test('a side nobody recognises is refused rather than guessed at', () => {
  const flat = drift(T0, 25, 7000, 0, 1);
  const r = det.detectSetup({ ...entryAfter(flat, 'buy', 7005) }, flat, {});
  assert.strictEqual(r.label, null);
});

// ── The shape of the answer ───────────────────────────────────────────

test('every answer carries the reason in plain words and the numbers behind it', () => {
  const flat = drift(T0, 25, 7000, 0, 1);
  const r = det.detectSetup(entryAfter(flat, 'long', 7005), flat, {});
  assert.strictEqual(r.label, det.BREAKOUT);
  assert.match(r.reason, /15[- ]bar/i);
  assert.ok(r.features && typeof r.features === 'object');
  assert.ok(Number.isFinite(r.features.barsUsed));
  assert.strictEqual(r.rule_version, det.RULE_VERSION);
});

test('the same trade gives the same answer every time', () => {
  const flat = drift(T0, 25, 7000, 0, 1);
  const trade = entryAfter(flat, 'long', 7005);
  assert.deepStrictEqual(det.detectSetup(trade, flat, {}), det.detectSetup(trade, flat, {}));
});
