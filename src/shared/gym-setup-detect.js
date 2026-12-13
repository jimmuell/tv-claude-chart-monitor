'use strict';

/**
 * Naming the setup from the chart itself (GYM-SETUP-DETECT).
 *
 * Jim will not click a Setup button, and a plan written in advance would miss everything he
 * takes on the fly. So the app reads the bars he could see and says which of five shapes the
 * trade was — or says it was none of them, which is an answer too.
 *
 * **Only bars before the entry candle.** A setup is what was on the screen when he pressed
 * the button. The saved snapshot holds bars either side of the trade, and every rule here
 * works from `barsBefore()` so hindsight cannot leak in; a test proves that a 400-point bar
 * after the entry changes nothing.
 *
 * **First match wins, in Chat's order**, and the order is exported so a test can hold it.
 * **Nothing is forced into a box**: a trade that fits none of them is UNCLASSIFIED.
 *
 * It reuses TVCM's own trend and pattern code rather than writing a second copy — three
 * past defects came from one rule implemented twice.
 *
 * Pure: no SQLite, no CDP, no Electron. NO AI — these are rules.
 */

const { detectTrend } = require('./context.js');
const { classifyLatest } = require('./patterns.js');

/** Bumped when a rule changes, so stored labels can be told apart from recomputed ones. */
// 2: GYM-CRITIQUE-WORDS reworded every reason in the second person, so stored readings
// are re-read once rather than quoting the old wording through the new critique.
const RULE_VERSION = 2;

const MOMENTUM_SPIKE = 'MOMENTUM_SPIKE';
const BREAKOUT       = 'BREAKOUT';
const TREND_PULLBACK = 'TREND_PULLBACK';
const REVERSAL       = 'REVERSAL';
const RANGE_FADE     = 'RANGE_FADE';
const UNCLASSIFIED   = 'UNCLASSIFIED';

/** Chat's order. First match wins, so a spike that is also a breakout is a spike. */
const ORDER = [MOMENTUM_SPIKE, BREAKOUT, TREND_PULLBACK, REVERSAL, RANGE_FADE];

/** Everything that decides a label. Change these, not the code. */
const DEFAULT_CONFIG = {
  /** How many bars before entry can carry the spike, and what it is measured against. */
  spikeBars: 3,
  spikeLookback: 20,
  spikeMultiple: 3,
  /** The high/low a breakout entry has to clear. */
  breakoutLookback: 15,
  /** The window the trend is read over. */
  trendLookback: 20,
  /** How many bars the pullback may span, and how much of the swing it must give back. */
  pullbackMinBars: 3,
  pullbackMaxBars: 8,
  pullbackMinShare: 0.30,
  /** How many bars before entry a reversal pattern must have completed in. */
  reversalBars: 3,
  /** A range counts as tight below avgBarRange x rangeTightAvgBars x rangeTightMultiple. */
  rangeLookback: 20,
  rangeTightAvgBars: 5,
  rangeTightMultiple: 1.5,
  /** How close to an edge counts as the outside of the range. */
  rangeOuterShare: 0.25,
};

/** The fewest bars any rule can say anything from. */
const MIN_BARS = 10;

/** +1 for a long, -1 for a short, null for anything this will not guess at. */
function sideSign(side) {
  if (side === 'long') return 1;
  if (side === 'short') return -1;
  return null;
}

/** "1 bar", "2 bars" — a count of one is never plural. */
function plural(n, word) {
  return `${n} ${word}${Number(n) === 1 ? '' : 's'}`;
}

/** "an evening star", "a hammer" — the article follows the sound, not the spelling. */
function article(word) {
  return `${/^[aeiou]/i.test(String(word)) ? 'an' : 'a'} ${word}`;
}

/** Two decimals, so a reason reads the way it was measured. */
function round2(n) { return Math.round(Number(n) * 100) / 100; }

/**
 * The bars Jim could actually see: everything that had CLOSED before the entry candle.
 * A bar covering the entry moment is the one he was in the middle of, so it goes too.
 */
function barsBefore(bars, entrySeconds) {
  const at = Number(entrySeconds);
  if (!Number.isFinite(at)) return [];
  return (Array.isArray(bars) ? bars : [])
    .filter(b => b && Number.isFinite(Number(b.time))
             && Number.isFinite(Number(b.high)) && Number.isFinite(Number(b.low))
             && Number(b.time) + 60 <= at)
    .slice()
    .sort((a, b) => Number(a.time) - Number(b.time));
}

/** The average high-to-low of a run of bars — the chart's normal size right now. */
function averageRange(rows) {
  if (rows.length === 0) return 0;
  return rows.reduce((n, b) => n + (Number(b.high) - Number(b.low)), 0) / rows.length;
}

/** One answer, with the reason in words and the numbers that produced it. */
function answer(label, reason, features) {
  return { label, reason, features: features || {}, rule_version: RULE_VERSION };
}

/**
 * Rule 1 — one of the last few bars is several times the normal size, and the trade goes
 * the way that bar went. The shape of a news sell-off or a sudden run.
 */
function momentumSpike(rows, sign, cfg) {
  if (rows.length < cfg.spikeLookback + 1) return null;
  const recent = rows.slice(-cfg.spikeBars);
  for (let i = 0; i < recent.length; i += 1) {
    const bar = recent[i];
    const at = rows.indexOf(bar);
    const before = rows.slice(Math.max(0, at - cfg.spikeLookback), at);
    if (before.length < cfg.spikeLookback) continue;
    const avg = averageRange(before);
    const range = Number(bar.high) - Number(bar.low);
    if (avg <= 0 || range < cfg.spikeMultiple * avg) continue;
    const wentUp = Number(bar.close) >= Number(bar.open);
    if ((sign > 0) !== wentUp) continue;        // fading a spike is not trading it
    return answer(MOMENTUM_SPIKE,
      `a ${round2(range)}-point bar, ${round2(range / avg)}x the ${cfg.spikeLookback}-bar `
      + `average of ${round2(avg)}, and you traded its way`,
      { spikeRange: round2(range), averageRange: round2(avg),
        multiple: round2(range / avg), barsFromEntry: recent.length - i });
  }
  return null;
}

/** Rule 2 — the entry price is beyond everything the last fifteen bars reached. */
function breakout(rows, sign, entry, cfg) {
  if (!Number.isFinite(entry) || rows.length < cfg.breakoutLookback) return null;
  const window = rows.slice(-cfg.breakoutLookback);
  const high = Math.max(...window.map(b => Number(b.high)));
  const low  = Math.min(...window.map(b => Number(b.low)));
  if (sign > 0 && entry > high) {
    return answer(BREAKOUT,
      `you entered at ${entry}, above the ${cfg.breakoutLookback}-bar high of ${round2(high)}`,
      { windowHigh: round2(high), windowLow: round2(low), entry });
  }
  if (sign < 0 && entry < low) {
    return answer(BREAKOUT,
      `you entered at ${entry}, below the ${cfg.breakoutLookback}-bar low of ${round2(low)}`,
      { windowHigh: round2(high), windowLow: round2(low), entry });
  }
  return null;
}

/**
 * Rule 3 — the chart was trending the trade's way, gave back a real part of that move over
 * the last few bars, and the entry goes with the trend again.
 *
 * The trend comes from `context.js`'s own `detectTrend`, not a second opinion written here.
 */
function trendPullback(rows, sign, entry, cfg) {
  const trend = detectTrend(rows, cfg.trendLookback);
  const want = sign > 0 ? 'up' : 'down';
  if (!trend || trend.trend !== want) return null;

  // The swing: how far the trend ran before the pullback began.
  for (let span = cfg.pullbackMinBars; span <= cfg.pullbackMaxBars; span += 1) {
    if (rows.length < cfg.trendLookback + span) continue;
    const pull = rows.slice(-span);
    const prior = rows.slice(-(cfg.trendLookback + span), -span);
    if (prior.length === 0) continue;
    const swing = sign > 0
      ? Math.max(...prior.map(b => Number(b.high))) - Math.min(...prior.map(b => Number(b.low)))
      : Math.max(...prior.map(b => Number(b.high))) - Math.min(...prior.map(b => Number(b.low)));
    if (swing <= 0) continue;
    const start = sign > 0 ? Math.max(...pull.map(b => Number(b.high)))
                           : Math.min(...pull.map(b => Number(b.low)));
    const deepest = sign > 0 ? Math.min(...pull.map(b => Number(b.low)))
                             : Math.max(...pull.map(b => Number(b.high)));
    const gaveBack = Math.abs(start - deepest);
    if (gaveBack < cfg.pullbackMinShare * swing) continue;
    // The entry has to be resuming the trend, not still falling with the pullback.
    const last = rows[rows.length - 1];
    const resumes = Number.isFinite(entry)
      ? (sign > 0 ? entry > Number(last.low) : entry < Number(last.high))
      : true;
    if (!resumes) continue;
    return answer(TREND_PULLBACK,
      `the ${cfg.trendLookback} bars before entry trended ${want}, then gave back `
      + `${round2(gaveBack)} of a ${round2(swing)}-point swing `
      + `(${Math.round(100 * gaveBack / swing)}%) over ${plural(span, 'bar')}, and your entry resumed it`,
      { trend: want, swing: round2(swing), gaveBack: round2(gaveBack),
        share: round2(gaveBack / swing), pullbackBars: span });
  }
  return null;
}

/**
 * Rule 4 — the chart was trending AGAINST the trade and a reversal pattern completed in the
 * last few bars. The patterns come from `patterns.js`, TVCM's own detector.
 */
function reversal(rows, sign, cfg) {
  const trend = detectTrend(rows, cfg.trendLookback);
  const against = sign > 0 ? 'down' : 'up';
  if (!trend || trend.trend !== against) return null;
  const wanted = sign > 0
    ? ['hammer', 'bullish-engulfing', 'bullish-pin-bar', 'inverted-hammer', 'morning-star',
       'bullish-harami', 'dragonfly-doji']
    : ['hanging-man', 'bearish-engulfing', 'bearish-pin-bar', 'shooting-star', 'evening-star',
       'bearish-harami', 'gravestone-doji'];
  // Look at the last few bars, each judged as the latest bar of what came before it.
  for (let back = 0; back < cfg.reversalBars; back += 1) {
    const upTo = rows.length - back;
    if (upTo < 3) break;
    let hit = null;
    try { hit = classifyLatest(rows.slice(0, upTo)); } catch (_e) { hit = null; }
    const tags = (hit && hit.tags) || [];
    const found = tags.find(tag => wanted.includes(tag));
    if (!found) continue;
    const name = found.replace(/-/g, ' ');
    return answer(REVERSAL,
      `the ${cfg.trendLookback} bars before entry trended ${against}, and ${article(name)} `
      + `completed ${back === 0 ? 'on the last bar' : `${plural(back, 'bar')} before the entry`}`,
      { trend: against, pattern: found, barsBeforeEntry: back });
  }
  return null;
}

/**
 * Rule 5 — the chart was in a tight range and the entry was near one edge, trading back
 * toward the middle.
 */
function rangeFade(rows, sign, entry, cfg) {
  if (!Number.isFinite(entry) || rows.length < cfg.rangeLookback) return null;
  const window = rows.slice(-cfg.rangeLookback);
  const high = Math.max(...window.map(b => Number(b.high)));
  const low  = Math.min(...window.map(b => Number(b.low)));
  const span = high - low;
  const avg = averageRange(window);
  if (span <= 0 || avg <= 0) return null;
  const tight = avg * cfg.rangeTightAvgBars * cfg.rangeTightMultiple;
  if (span > tight) return null;
  const where = (entry - low) / span;                    // 0 at the low, 1 at the high
  // Short from the top back down, or long from the bottom back up.
  const atTop = where >= 1 - cfg.rangeOuterShare;
  const atBottom = where <= cfg.rangeOuterShare;
  if (!((sign < 0 && atTop) || (sign > 0 && atBottom))) return null;
  return answer(RANGE_FADE,
    `a ${round2(span)}-point range over ${cfg.rangeLookback} bars (tight for bars averaging `
    + `${round2(avg)}), you entered at ${Math.round(where * 100)}% of it, trading back to the middle`,
    { rangeHigh: round2(high), rangeLow: round2(low), span: round2(span),
      averageRange: round2(avg), positionInRange: round2(where) });
}

/**
 * Which setup a trade was, from the bars before it. Returns `{label, reason, features}`,
 * with a null label and the reason when there is nothing to judge from.
 */
function detectSetup(trade, bars, context, config) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) };
  const t = trade || {};
  const sign = sideSign(t.side);
  if (sign === null) {
    return answer(null, 'side not recognised, so the setup cannot be read', {});
  }
  const rows = barsBefore(bars, t.entry_time_seconds);
  if (rows.length === 0) {
    return answer(null, 'no bars saved before this entry', { barsUsed: 0 });
  }
  if (rows.length < MIN_BARS) {
    return answer(null, `not enough bars before this entry (${plural(rows.length, 'bar')}) to judge a setup`,
      { barsUsed: rows.length });
  }
  const entry = Number(t.entry_price);
  const found = momentumSpike(rows, sign, cfg)
    ?? breakout(rows, sign, entry, cfg)
    ?? trendPullback(rows, sign, entry, cfg)
    ?? reversal(rows, sign, cfg)
    ?? rangeFade(rows, sign, entry, cfg);
  const out = found ?? answer(UNCLASSIFIED,
    'unplanned or not a standard setup — none of the five shapes fitted', {});
  out.features = { ...out.features, barsUsed: rows.length };
  return out;
}

module.exports = {
  RULE_VERSION, DEFAULT_CONFIG, ORDER, MIN_BARS,
  MOMENTUM_SPIKE, BREAKOUT, TREND_PULLBACK, REVERSAL, RANGE_FADE, UNCLASSIFIED,
  detectSetup, barsBefore, sideSign, averageRange, plural, article,
};
