'use strict';

/**
 * Every pattern of today's session, and what happened next (TVCM-58).
 *
 * The AI names one to three recent patterns on the analysis card. This is the other half:
 * TVCM's own rules (`patterns.js`) run over every closed bar since the 17:00 CT session
 * open. It is deterministic, complete, and costs nothing — no AI call is made or needed.
 *
 * Jim's purpose is to LEARN the patterns, so the outcome is the point. For each hit the
 * scan reports how far price moved the pattern's way, how far it moved against, and where
 * it finished N bars later. A pattern he is about to trust can then be checked against how
 * it actually behaved today instead of against the textbook.
 *
 * Two rules here are easy to get wrong and are tested hard:
 *
 *   1. **A pattern belongs to the session its LAST candle closed in.** A three-candle
 *      pattern that starts at 16:58 and finishes at 17:00 is today's, not yesterday's. The
 *      scan therefore reads bars from before the open — it needs them to classify at all —
 *      and keeps only the hits that completed inside the session.
 *
 *   2. **"Pending" is not "failed".** The newest patterns have no outcome yet. They are
 *      counted as having happened and excluded from the hit rate, because a pattern with
 *      no answer must never drag down the record of one that has one.
 *
 * Pure: no Electron, no CDP, no I/O. The caller supplies CLOSED bars (the still-forming
 * bar excluded, as `countPatterns` expects) and gets a plain object back.
 */

const { classifySingle, classifyPair, classifyTriple } = require('./patterns.js');
const { currentSessionDate } = require('./session-clock.js');

/** How many bars after a pattern count as "what happened next", unless Jim changes it. */
const DEFAULT_OUTCOME_BARS = 5;

/**
 * Which way each notable pattern points. A test asserts this agrees with
 * `pattern-library.mjs`, which is what the panel shows Jim — the two must never drift.
 */
const PATTERN_SIGNAL = {
  'hammer':               'bullish',
  'hanging-man':          'bearish',
  'inverted-hammer':      'bullish',
  'shooting-star':        'bearish',
  'bullish-engulfing':    'bullish',
  'bearish-engulfing':    'bearish',
  'bullish-pin-bar':      'bullish',
  'bearish-pin-bar':      'bearish',
  'bullish-marubozu':     'bullish',
  'bearish-marubozu':     'bearish',
  'morning-star':         'bullish',
  'evening-star':         'bearish',
  'three-white-soldiers': 'bullish',
  'three-black-crows':    'bearish',
  'tweezer-top':          'bearish',
  'tweezer-bottom':       'bullish',
  'dragonfly-doji':       'bullish',
  'gravestone-doji':      'bearish',
};

/** How many candles each notable pattern is made of. */
const PATTERN_CANDLES = {
  'hammer': 1, 'hanging-man': 1, 'inverted-hammer': 1, 'shooting-star': 1,
  'bullish-pin-bar': 1, 'bearish-pin-bar': 1, 'bullish-marubozu': 1, 'bearish-marubozu': 1,
  'dragonfly-doji': 1, 'gravestone-doji': 1,
  'bullish-engulfing': 2, 'bearish-engulfing': 2, 'tweezer-top': 2, 'tweezer-bottom': 2,
  'morning-star': 3, 'evening-star': 3, 'three-white-soldiers': 3, 'three-black-crows': 3,
};

/** A chart mark has room for a few characters, so each pattern gets an abbreviation. */
const SHORT_LABEL = {
  'hammer':               'HAM',
  'hanging-man':          'HM',
  'inverted-hammer':      'IH',
  'shooting-star':        'SS',
  'bullish-engulfing':    'BE',
  'bearish-engulfing':    'SE',
  'bullish-pin-bar':      'BPIN',
  'bearish-pin-bar':      'SPIN',
  'bullish-marubozu':     'BMAR',
  'bearish-marubozu':     'SMAR',
  'morning-star':         'MS',
  'evening-star':         'ES',
  'three-white-soldiers': '3WS',
  'three-black-crows':    '3BC',
  'tweezer-top':          'TT',
  'tweezer-bottom':       'TB',
  'dragonfly-doji':       'DD',
  'gravestone-doji':      'GD',
};

/** The tags this scan reports, in a stable order. */
const NOTABLE_TAGS = Object.keys(PATTERN_SIGNAL);
const NOTABLE_SET  = new Set(NOTABLE_TAGS);

/** A readable title, derived from the tag so no third list can drift. */
function titleFor(tag) {
  return String(tag || '').split('-')
    .map(w => (w === 'doji' ? 'Doji' : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Which trading session a bar time (epoch seconds) belongs to. */
function sessionDateOf(timeSecs) {
  return currentSessionDate(new Date(Number(timeSecs) * 1000));
}

/** A bar that can actually be measured, or null. */
function usable(b) {
  if (!b || typeof b !== 'object') return null;
  const t = Number(b.time), o = Number(b.open), h = Number(b.high), l = Number(b.low), c = Number(b.close);
  if (![t, o, h, l, c].every(Number.isFinite)) return null;
  return { time: t, open: o, high: h, low: l, close: c };
}

/**
 * What price did in the `want` bars after a pattern finished at `endIndex`.
 *
 * Measured from the close of the pattern's last candle. `maxFor` is the furthest price got
 * in the pattern's direction, `maxAgainst` the furthest the other way, and `netAfter`
 * where it finished — all signed so that POSITIVE always means "the pattern was right",
 * for a bearish pattern as much as a bullish one.
 */
function outcomeFor(bars, endIndex, signal, want) {
  const ref = bars[endIndex].close;
  const after = [];
  for (let i = endIndex + 1; i < bars.length && after.length < want; i++) {
    if (bars[i]) after.push(bars[i]);
  }
  if (after.length < want) {
    return { pending: true, barsSoFar: after.length, barsWanted: want,
             maxFor: null, maxAgainst: null, netAfter: null, wentItsWay: null };
  }
  const hi = Math.max(...after.map(b => b.high));
  const lo = Math.min(...after.map(b => b.low));
  const last = after[after.length - 1].close;
  // A neutral pattern has no "its way", so it is measured upward and simply reported.
  const down = signal === 'bearish';
  const maxFor     = round2(down ? ref - lo : hi - ref);
  const maxAgainst = round2(down ? hi - ref : ref - lo);
  const netAfter   = round2(down ? ref - last : last - ref);
  return { pending: false, barsSoFar: after.length, barsWanted: want,
           maxFor, maxAgainst, netAfter, wentItsWay: netAfter > 0 };
}

/** Two decimals, without the floating-point tail that makes 6.000000000000001. */
function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Every notable pattern that completed inside one session, newest last, each with what
 * happened over the next N bars.
 *
 * `bars` must be CLOSED bars (no still-forming bar). Bars from before the session open are
 * welcome and are used to classify patterns that straddle it; only hits whose last candle
 * is inside the session are returned.
 */
function scanSession(bars, options) {
  const opts = options || {};
  const want = Number(opts.outcomeBars) > 0 ? Math.floor(Number(opts.outcomeBars)) : DEFAULT_OUTCOME_BARS;
  const rows = (Array.isArray(bars) ? bars : []).map(usable);
  const real = rows.filter(Boolean);
  if (real.length === 0) {
    return { sessionDate: opts.sessionDate || null, outcomeBars: want, barsScanned: 0,
             barsInSession: 0, coveredFrom: null, coveredTo: null, partial: false, hits: [], summary: [] };
  }
  // Default to the session the newest bar belongs to: "today" as the chart sees it.
  const sessionDate = opts.sessionDate || sessionDateOf(real[real.length - 1].time);

  const hits = [];
  const add = (tag, endIndex) => {
    if (!NOTABLE_SET.has(tag)) return;
    const len = PATTERN_CANDLES[tag] || 1;
    const own = [];
    for (let k = endIndex - len + 1; k <= endIndex; k++) { if (real[k]) own.push(real[k]); }
    if (own.length === 0) return;
    // RULE: the session a pattern belongs to is the one its LAST candle closed in.
    if (sessionDateOf(real[endIndex].time) !== sessionDate) return;
    hits.push({
      tag,
      title:   titleFor(tag),
      short:   SHORT_LABEL[tag] || tag.slice(0, 4).toUpperCase(),
      signal:  PATTERN_SIGNAL[tag],
      candles: own.length,
      bars:    own,
      startTime: own[0].time,
      endTime:   own[own.length - 1].time,
      high:    Math.max(...own.map(b => b.high)),
      low:     Math.min(...own.map(b => b.low)),
      outcome: outcomeFor(real, endIndex, PATTERN_SIGNAL[tag], want),
    });
  };

  for (let i = 0; i < real.length; i++) {
    try {
      for (const t of classifySingle(real[i]).tags) add(t, i);
      if (i >= 1) for (const t of classifyPair(real[i - 1], real[i])) add(t, i);
      if (i >= 2) for (const t of classifyTriple(real[i - 2], real[i - 1], real[i])) add(t, i);
    } catch (_e) {
      // One unreadable bar must not lose the rest of the session.
    }
  }
  hits.sort((a, b) => a.endTime - b.endTime || a.tag.localeCompare(b.tag));

  // Say honestly what was actually looked at. TradingView holds only the bars it has
  // loaded — measured 2026-12-02, 397 one-minute bars against a ~1380-bar session — and
  // fetching more means scrolling the chart, which TVCM may not do. So the panel reports
  // the window it really covered rather than implying it saw the whole session.
  const inSession = real.filter(b => sessionDateOf(b.time) === sessionDate);
  const reachedOpen = real.length > 0 && sessionDateOf(real[0].time) !== sessionDate;
  return {
    sessionDate, outcomeBars: want, barsScanned: real.length,
    barsInSession: inSession.length,
    coveredFrom: inSession.length ? inSession[0].time : null,
    coveredTo:   inSession.length ? inSession[inSession.length - 1].time : null,
    partial: inSession.length > 0 && !reachedOpen,
    hits, summary: summarise(hits),
  };
}

/**
 * Per pattern: how often it happened today, how often price went its way, and by how much
 * on average. Pending hits count as having happened but are left out of the rate, because
 * "we do not know yet" is not "it failed".
 */
function summarise(hits) {
  const byTag = new Map();
  for (const h of (Array.isArray(hits) ? hits : [])) {
    if (!h || !h.tag) continue;
    let row = byTag.get(h.tag);
    if (!row) {
      row = { tag: h.tag, title: titleFor(h.tag), short: SHORT_LABEL[h.tag] || h.tag,
              signal: h.signal || PATTERN_SIGNAL[h.tag] || 'neutral',
              count: 0, settled: 0, wentItsWay: 0, _sum: 0 };
      byTag.set(h.tag, row);
    }
    row.count += 1;
    const o = h.outcome;
    if (o && o.pending === false && Number.isFinite(Number(o.netAfter))) {
      row.settled += 1;
      row._sum += Number(o.netAfter);
      if (o.wentItsWay) row.wentItsWay += 1;
    }
  }
  const out = [];
  for (const row of byTag.values()) {
    const { _sum, ...rest } = row;
    out.push({
      ...rest,
      avgMove: row.settled > 0 ? round2(_sum / row.settled) : null,
      rate:    row.settled > 0 ? row.wentItsWay / row.settled : null,
    });
  }
  out.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  return out;
}

/** The text on a chart mark: the short name and the outcome, or "…" while it is open. */
function markLabel(hit) {
  const short = (hit && (hit.short || SHORT_LABEL[hit.tag])) || 'PAT';
  const o = hit && hit.outcome;
  if (!o || o.pending || !Number.isFinite(Number(o.netAfter))) return `${short} …`;
  const n = Number(o.netAfter);
  return `${short} ${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}`;
}

/**
 * One plain-English line about a pattern's day, for a beginner reading the panel.
 *
 * A negative average must never be phrased as movement "its way": that dresses a loss up
 * as a gain, which is exactly the thing a learner would read the wrong way round.
 */
function summaryLine(row) {
  if (!row) return '';
  const times = row.count === 1 ? 'once' : `${row.count} times`;
  if (!row.settled) return `${row.title} — ${times} today, too recent to say how they went.`;
  const way     = row.signal === 'bearish' ? 'fell' : 'rose';
  const scored  = row.settled === 1 ? '1 time' : `${row.settled} times`;
  let avg = '';
  if (row.avgMove !== null) {
    avg = row.avgMove >= 0
      ? ` Average move +${row.avgMove.toFixed(2)} points its way.`
      : ` On average it went ${Math.abs(row.avgMove).toFixed(2)} points the other way.`;
  }
  return `${row.title} — ${times} today. Price ${way} as it suggested ` +
         `${row.wentItsWay} of the ${scored} we can score so far.${avg}`;
}

module.exports = {
  DEFAULT_OUTCOME_BARS, PATTERN_SIGNAL, PATTERN_CANDLES, SHORT_LABEL, NOTABLE_TAGS,
  titleFor, sessionDateOf, outcomeFor, scanSession, summarise, markLabel, summaryLine,
};
