'use strict';

/**
 * Which candles a pattern card is about, and whether TVCM's own rules agree with it.
 *
 * The analyzer panel shows pattern cards the LLM wrote — a name, a one-line meaning, a
 * signal and a `bar_offset`. Nothing has ever tied a card to the bars it describes, so
 * Jim could read "Three-White-Soldiers" with no way to see WHICH three candles were meant
 * or whether they really were three white soldiers.
 *
 * Two jobs.
 *
 * **The mapping.** A name becomes a canonical `patterns.js` tag and a candle count, and
 * the pattern's candles are the N bars **ending at** `bar_offset`. Offset 0 is the
 * just-closed bar — `candles[n-2]` in a raw snapshot, since the last element is the bar
 * still forming (`context.js:239`). Callers here pass CLOSED bars only, so offset 0 is
 * simply the last element and the arithmetic has one fewer place to go wrong.
 *
 * **The cross-check**, which is the part that earns its keep. The matching detector in
 * `patterns.js` is run over those exact bars, and a card the rules do not confirm says
 * so. That is how Jim finds out the model was wrong — worth more, for learning, than the
 * pattern itself.
 *
 * This file is CommonJS because it calls `patterns.js`, which is. The renderer never
 * imports it: the main process does the cross-check and ships the answer, and the
 * renderer's own teaching text lives in `pattern-library.mjs`. A test asserts the two
 * agree about every pattern's candle count, so the split cannot drift.
 *
 * Pure: no Electron, no CDP, no clock.
 */

const { classifySingle, classifyPair, classifyTriple, NOTABLE } = require('./patterns.js');

/**
 * How many candles each pattern is made of, keyed by the canonical `patterns.js` tag.
 * Every tag in NOTABLE must appear here — there is a test — plus the few the panel shows
 * that NOTABLE leaves out (inside bars, plain dojis, pin bars).
 */
const PATTERN_LENGTHS = {
  // one candle
  'doji': 1,
  'long-legged-doji': 1,
  'dragonfly-doji': 1,
  'gravestone-doji': 1,
  'hammer': 1,
  'hanging-man': 1,
  'inverted-hammer': 1,
  'shooting-star': 1,
  'bullish-pin-bar': 1,
  'bearish-pin-bar': 1,
  'bullish-marubozu': 1,
  'bearish-marubozu': 1,
  // two candles
  'bullish-engulfing': 2,
  'bearish-engulfing': 2,
  'bullish-harami': 2,
  'bearish-harami': 2,
  'inside-bar': 2,
  'outside-bar': 2,
  'tweezer-top': 2,
  'tweezer-bottom': 2,
  // three candles
  'three-white-soldiers': 3,
  'three-black-crows': 3,
  'morning-star': 3,
  'evening-star': 3,
};

/** Shown on a card whose name no rule in patterns.js recognises. */
const UNKNOWN_LENGTH_TEXT = 'length unknown — showing the candle at that offset only';
const CONFIRMED_TEXT      = "confirmed by TVCM's own rules";
const UNCONFIRMED_TEXT    = "not confirmed — the AI's reading only";

/**
 * An LLM-written name reduced to a canonical tag: lower case, words separated by single
 * hyphens. Handles "Three White Soldiers", "THREE_WHITE_SOLDIERS" and "ThreeWhiteSoldiers".
 */
function normalisePatternName(name) {
  if (name === null || name === undefined) return '';
  return String(name)
    // split camelCase / PascalCase before lowering, so "ThreeWhiteSoldiers" survives
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** A name's canonical tag and candle count; `known` is false when no rule owns the name. */
function lookupPattern(name) {
  const tag = normalisePatternName(name);
  const candles = PATTERN_LENGTHS[tag];
  return candles
    ? { tag, candles, known: true }
    : { tag, candles: 1, known: false };
}

/** Whether `patterns.js` finds this tag on exactly these bars. Null when it cannot say. */
function confirmTag(tag, bars) {
  if (!tag || !Array.isArray(bars) || bars.length === 0) return null;
  const need = PATTERN_LENGTHS[tag];
  if (!need || bars.length !== need) return null;
  try {
    if (need === 1) return classifySingle(bars[0]).tags.includes(tag);
    if (need === 2) return classifyPair(bars[0], bars[1]).includes(tag);
    return classifyTriple(bars[0], bars[1], bars[2]).includes(tag);
  } catch {
    return null;   // an unreadable bar is "cannot say", never "not a pattern"
  }
}

/**
 * Everything a pattern card needs to show its own candles.
 *
 * `closedBars` is the CLOSED series, oldest first — no forming bar. `chartBars` is how
 * many bars of context the small chart draws around the pattern.
 */
function describePattern(entry, closedBars, options) {
  const opts = options || {};
  const chartBars = Number(opts.chartBars) > 0 ? Math.floor(Number(opts.chartBars)) : 14;
  const bars = Array.isArray(closedBars) ? closedBars.filter(Boolean) : [];
  const e = entry || {};
  const { tag, candles, known } = lookupPattern(e.name);

  const offset = Number.isFinite(Number(e.bar_offset)) ? Math.max(0, Math.floor(Number(e.bar_offset))) : 0;
  const toIndex = bars.length - 1 - offset;
  const wantFrom = toIndex - (candles - 1);
  const fromIndex = Math.max(0, wantFrom);
  const window = toIndex < 0 ? [] : bars.slice(fromIndex, toIndex + 1);
  const truncated = toIndex >= 0 && wantFrom < 0;

  const confirmed = known && !truncated ? confirmTag(tag, window) : null;

  // The small chart: the pattern plus whatever context fits before it.
  const chartTo = Math.min(bars.length - 1, Math.max(toIndex, 0));
  const chartFrom = Math.max(0, chartTo - chartBars + 1);
  const chart = bars.length === 0 ? [] : bars.slice(chartFrom, chartTo + 1);
  const chartHighlight = window.map((_, i) => fromIndex + i - chartFrom).filter(i => i >= 0);

  return {
    name: e.name == null ? '' : String(e.name),
    tag, candles: known ? candles : 1, known,
    lengthUnknown: !known,
    barOffset: offset,
    fromIndex: toIndex < 0 ? -1 : fromIndex,
    toIndex,
    bars: window,
    truncated,
    confirmed,
    confirmText: !known ? UNKNOWN_LENGTH_TEXT
      : confirmed === true ? CONFIRMED_TEXT
      : confirmed === false ? UNCONFIRMED_TEXT
      : 'not checked — not enough bars for this pattern',
    chart,
    chartHighlight,
  };
}

/**
 * How often each pattern appears in a series, by TVCM's own rules — the tally the
 * "Candle patterns" view shows. Every window of 1, 2 and 3 bars is classified, so this
 * is the detector's opinion and not the AI's, and it costs nothing but arithmetic.
 */
function countPatterns(closedBars) {
  const bars = Array.isArray(closedBars) ? closedBars.filter(Boolean) : [];
  const counts = {};
  const bump = (tag) => { if (PATTERN_LENGTHS[tag]) counts[tag] = (counts[tag] || 0) + 1; };
  for (let i = 0; i < bars.length; i++) {
    try {
      for (const t of classifySingle(bars[i]).tags) bump(t);
      if (i >= 1) for (const t of classifyPair(bars[i - 1], bars[i])) bump(t);
      if (i >= 2) for (const t of classifyTriple(bars[i - 2], bars[i - 1], bars[i])) bump(t);
    } catch {
      // One unreadable bar must not lose the tally for the rest.
    }
  }
  return counts;
}

module.exports = {
  PATTERN_LENGTHS, NOTABLE, countPatterns,
  UNKNOWN_LENGTH_TEXT, CONFIRMED_TEXT, UNCONFIRMED_TEXT,
  normalisePatternName, lookupPattern, confirmTag, describePattern,
};
