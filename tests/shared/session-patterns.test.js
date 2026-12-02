'use strict';

// Every pattern of today's session, and what happened next (TVCM-58).
//
// The AI names one to three recent patterns. This is the other half: TVCM's OWN rules
// (patterns.js) run over every closed bar since the 17:00 CT session open, which is
// deterministic, free and complete. The learning payoff is the OUTCOME — what price did
// over the next N bars — so a pattern Jim is about to trust can be checked against how it
// actually behaved today.
//
// Two things here are easy to get wrong and are tested hard:
//   1. The session boundary. A pattern BELONGS to the session its LAST candle closed in,
//      even when its first candle is on the other side of 17:00.
//   2. "Pending". The newest patterns have no outcome yet, and a pattern with no outcome
//      must never be counted as one that failed.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const url    = require('url');

const { before } = require('node:test');

const sp = require(path.join(__dirname, '../../src/shared/session-patterns.js'));

let lib;
before(async () => {
  lib = await import(url.pathToFileURL(path.join(__dirname, '../../src/shared/pattern-library.mjs')).href);
});

// ── Fixtures ─────────────────────────────────────────────────────────────
// The 2026-12-02 session runs 2026-12-01 17:00 CT (= 23:00 UTC, CST) to 2026-12-02 17:00.
const SESSION_OPEN = Date.UTC(2026, 11, 1, 23, 0, 0) / 1000;
const MIN = 60;

const bar = (time, o, h, l, c) => ({ time, open: o, high: h, low: l, close: c });

/** Three rising bodies, each closing above the last: three-white-soldiers. */
const soldiers = (t0) => [
  bar(t0,          100, 105,  99, 104),
  bar(t0 + MIN,    104, 109, 103, 108),
  bar(t0 + 2 * MIN, 108, 113, 107, 112),
];

/** Three falling bodies, each closing below the last: three-black-crows. */
const crows = (t0) => [
  bar(t0,          100,  101,  95,  96),
  bar(t0 + MIN,     96,   97,  91,  92),
  bar(t0 + 2 * MIN, 92,   93,  87,  88),
];

/** Flat filler that trips no notable pattern, so a fixture only finds what it means to. */
const filler = (t0, n, price) => Array.from({ length: n }, (_, i) =>
  bar(t0 + i * MIN, price, price + 0.5, price - 0.5, price));

// ── Task 1: the scan ─────────────────────────────────────────────────────

test('a pattern in the session is found, with its candles, times and high/low', () => {
  const bars = [...filler(SESSION_OPEN, 4, 100), ...soldiers(SESSION_OPEN + 4 * MIN)];
  const out = sp.scanSession(bars, { sessionDate: '2026-12-02' });
  const hit = out.hits.find(h => h.tag === 'three-white-soldiers');
  assert.ok(hit, 'three-white-soldiers must be found');
  assert.strictEqual(hit.signal, 'bullish');
  assert.strictEqual(hit.candles, 3);
  assert.strictEqual(hit.startTime, SESSION_OPEN + 4 * MIN);
  assert.strictEqual(hit.endTime, SESSION_OPEN + 6 * MIN);
  assert.strictEqual(hit.high, 113, 'the highest high of its own candles');
  assert.strictEqual(hit.low, 99, 'the lowest low of its own candles');
  assert.strictEqual(out.sessionDate, '2026-12-02');
});

test('only NOTABLE patterns are reported — a doji or an inside bar is not news', () => {
  const bars = [...filler(SESSION_OPEN, 10, 100)];
  const out = sp.scanSession(bars, { sessionDate: '2026-12-02' });
  for (const h of out.hits) {
    assert.ok(sp.PATTERN_SIGNAL[h.tag], `${h.tag} must be a known notable pattern`);
  }
  assert.ok(!out.hits.some(h => h.tag === 'doji' || h.tag === 'inside-bar'),
    'doji and inside-bar are not in the notable set');
});

// ── The session boundary ─────────────────────────────────────────────────

test('a pattern belongs to the session its LAST candle closed in', () => {
  // Starts at 16:58 CT, finishes at 17:00 CT — the first bar of the new session.
  const straddle = soldiers(SESSION_OPEN - 2 * MIN);
  const bars = [...filler(SESSION_OPEN - 10 * MIN, 8, 100), ...straddle,
                ...filler(SESSION_OPEN + MIN, 8, 112)];
  const out = sp.scanSession(bars, { sessionDate: '2026-12-02' });
  const hit = out.hits.find(h => h.tag === 'three-white-soldiers');
  assert.ok(hit, 'it completed inside the session, so it counts');
  assert.strictEqual(hit.endTime, SESSION_OPEN);
  assert.ok(hit.startTime < SESSION_OPEN, 'its first candle is in the previous session');
});

test('a pattern that finished before the session open is not in it', () => {
  const bars = [...soldiers(SESSION_OPEN - 10 * MIN), ...filler(SESSION_OPEN, 10, 112)];
  const out = sp.scanSession(bars, { sessionDate: '2026-12-02' });
  assert.ok(!out.hits.some(h => h.tag === 'three-white-soldiers'),
    'it closed in yesterday — it is not one of today\'s');
});

// ── The outcome ──────────────────────────────────────────────────────────

test('a bullish outcome measures the move its way, the move against, and where it ended', () => {
  // Pattern closes at 112. Next 5 bars reach 118 and dip to 109, closing at 115.
  const after = [
    bar(SESSION_OPEN + 7 * MIN, 112, 114, 111, 113),
    bar(SESSION_OPEN + 8 * MIN, 113, 116, 109, 114),   // the worst dip: 109
    bar(SESSION_OPEN + 9 * MIN, 114, 118, 113, 117),   // the best push: 118
    bar(SESSION_OPEN + 10 * MIN, 117, 117, 114, 116),
    bar(SESSION_OPEN + 11 * MIN, 116, 117, 114, 115),  // 5 bars later: 115
  ];
  const bars = [...filler(SESSION_OPEN, 4, 100), ...soldiers(SESSION_OPEN + 4 * MIN), ...after];
  const hit = sp.scanSession(bars, { sessionDate: '2026-12-02', outcomeBars: 5 })
                .hits.find(h => h.tag === 'three-white-soldiers');
  assert.strictEqual(hit.outcome.pending, false);
  assert.strictEqual(hit.outcome.maxFor, 6, '118 - 112');
  assert.strictEqual(hit.outcome.maxAgainst, 3, '112 - 109');
  assert.strictEqual(hit.outcome.netAfter, 3, 'closed 115 against a 112 reference');
  assert.strictEqual(hit.outcome.wentItsWay, true);
});

test('a bearish outcome is measured downward — a fall is a WIN for it', () => {
  // Crows close at 88. Next 5 bars fall to 82 and bounce to 91, closing at 85.
  const after = [
    bar(SESSION_OPEN + 7 * MIN, 88, 91, 87, 89),   // the worst bounce: 91
    bar(SESSION_OPEN + 8 * MIN, 89, 90, 85, 86),
    bar(SESSION_OPEN + 9 * MIN, 86, 87, 82, 83),   // the best fall: 82
    bar(SESSION_OPEN + 10 * MIN, 83, 86, 83, 85),
    bar(SESSION_OPEN + 11 * MIN, 85, 86, 84, 85),  // 5 bars later: 85
  ];
  const bars = [...filler(SESSION_OPEN, 4, 100), ...crows(SESSION_OPEN + 4 * MIN), ...after];
  const hit = sp.scanSession(bars, { sessionDate: '2026-12-02', outcomeBars: 5 })
                .hits.find(h => h.tag === 'three-black-crows');
  assert.strictEqual(hit.signal, 'bearish');
  assert.strictEqual(hit.outcome.maxFor, 6, '88 - 82: price fell, which is its way');
  assert.strictEqual(hit.outcome.maxAgainst, 3, '91 - 88');
  assert.strictEqual(hit.outcome.netAfter, 3, 'closed 85, three points its way');
  assert.strictEqual(hit.outcome.wentItsWay, true);
});

test('a pattern too recent to have an outcome is pending, NOT a failure', () => {
  // Only two bars after it, with five asked for.
  const after = [
    bar(SESSION_OPEN + 7 * MIN, 112, 114, 111, 113),
    bar(SESSION_OPEN + 8 * MIN, 113, 115, 112, 114),
  ];
  const bars = [...filler(SESSION_OPEN, 4, 100), ...soldiers(SESSION_OPEN + 4 * MIN), ...after];
  const hit = sp.scanSession(bars, { sessionDate: '2026-12-02', outcomeBars: 5 })
                .hits.find(h => h.tag === 'three-white-soldiers');
  assert.strictEqual(hit.outcome.pending, true);
  assert.strictEqual(hit.outcome.barsSoFar, 2);
  assert.strictEqual(hit.outcome.wentItsWay, null, 'unknown is not false');
  assert.strictEqual(hit.outcome.netAfter, null);
});

test('a pending pattern is left out of the hit rate rather than counted as a loss', () => {
  const summary = sp.summarise([
    { tag: 'hammer', signal: 'bullish', outcome: { pending: false, wentItsWay: true,  netAfter: 4 } },
    { tag: 'hammer', signal: 'bullish', outcome: { pending: false, wentItsWay: false, netAfter: -2 } },
    { tag: 'hammer', signal: 'bullish', outcome: { pending: true,  wentItsWay: null,  netAfter: null } },
  ]);
  const h = summary.find(s => s.tag === 'hammer');
  assert.strictEqual(h.count, 3, 'all three happened');
  assert.strictEqual(h.settled, 2, 'only two have an answer yet');
  assert.strictEqual(h.wentItsWay, 1);
  assert.strictEqual(h.avgMove, 1, '(4 + -2) / 2');
});

test('a pattern with nothing settled reports no rate at all, rather than zero', () => {
  const summary = sp.summarise([
    { tag: 'hammer', signal: 'bullish', outcome: { pending: true, wentItsWay: null, netAfter: null } },
  ]);
  const h = summary[0];
  assert.strictEqual(h.settled, 0);
  assert.strictEqual(h.avgMove, null, 'an average of nothing is not 0.00');
  assert.strictEqual(h.rate, null);
});

// ── Robustness ───────────────────────────────────────────────────────────

test('one unreadable bar does not lose the rest of the session', () => {
  const bars = [...filler(SESSION_OPEN, 4, 100), null, ...soldiers(SESSION_OPEN + 5 * MIN)];
  const out = sp.scanSession(bars, { sessionDate: '2026-12-02' });
  assert.ok(out.hits.some(h => h.tag === 'three-white-soldiers'));
});

test('no bars is an empty scan, not a throw', () => {
  for (const bad of [null, undefined, [], 'nope', 42]) {
    const out = sp.scanSession(bad, { sessionDate: '2026-12-02' });
    assert.deepStrictEqual(out.hits, [], JSON.stringify(bad));
    assert.deepStrictEqual(out.summary, []);
  }
});

test('the session is worked out from the bars when it is not given', () => {
  const bars = [...filler(SESSION_OPEN, 4, 100), ...soldiers(SESSION_OPEN + 4 * MIN)];
  const out = sp.scanSession(bars);
  assert.strictEqual(out.sessionDate, '2026-12-02', 'the session the NEWEST bar belongs to');
});

// ── The two halves must not drift ────────────────────────────────────────

test('every notable pattern has a signal, and it matches the library the panel shows', () => {
  for (const tag of sp.NOTABLE_TAGS) {
    const entry = lib.libraryEntry(tag);
    assert.ok(entry, `${tag} must exist in pattern-library.mjs`);
    assert.strictEqual(sp.PATTERN_SIGNAL[tag], entry.signal,
      `${tag}: the scan says ${sp.PATTERN_SIGNAL[tag]}, the card says ${entry.signal}`);
  }
});

test('every notable pattern has a short label that fits on a chart mark', () => {
  for (const tag of sp.NOTABLE_TAGS) {
    const short = sp.SHORT_LABEL[tag];
    assert.ok(short, `${tag} needs a short label`);
    assert.ok(short.length <= 4, `${tag}: "${short}" is too long for a mark`);
  }
  // They must be distinguishable, or two marks say the same thing.
  const all = sp.NOTABLE_TAGS.map(t => sp.SHORT_LABEL[t]);
  assert.strictEqual(new Set(all).size, all.length, 'short labels must be unique');
});

test('a mark label carries the outcome, or says it is still open', () => {
  assert.strictEqual(sp.markLabel({ tag: 'three-white-soldiers', outcome: { pending: false, netAfter: 4.25 } }),
    '3WS +4.25');
  assert.strictEqual(sp.markLabel({ tag: 'three-white-soldiers', outcome: { pending: false, netAfter: -2 } }),
    '3WS -2.00');
  assert.strictEqual(sp.markLabel({ tag: 'three-white-soldiers', outcome: { pending: true } }),
    '3WS …');
  assert.strictEqual(sp.markLabel({ tag: 'three-white-soldiers', outcome: null }), '3WS …');
});

// ── Honesty about what was actually scanned ──────────────────────────────

test('the scan reports the window it really covered, not the whole session', () => {
  // Measured 2026-12-02: TradingView held 397 one-minute bars, but the session is ~1380.
  // The panel must be able to say "from 5:49 AM" instead of implying it saw 17:00 onward.
  const bars = [...filler(SESSION_OPEN + 300 * MIN, 10, 100)];
  const out = sp.scanSession(bars, { sessionDate: '2026-12-02' });
  assert.strictEqual(out.coveredFrom, SESSION_OPEN + 300 * MIN, 'the oldest bar IN the session');
  assert.strictEqual(out.coveredTo, SESSION_OPEN + 309 * MIN);
  assert.strictEqual(out.barsInSession, 10);
  assert.strictEqual(out.partial, true, 'it did not reach the session open');
});

test('bars from before the open do not count as session coverage', () => {
  const bars = [...filler(SESSION_OPEN - 5 * MIN, 5, 100), ...filler(SESSION_OPEN, 10, 100)];
  const out = sp.scanSession(bars, { sessionDate: '2026-12-02' });
  assert.strictEqual(out.barsInSession, 10, 'only the ten inside it');
  assert.strictEqual(out.coveredFrom, SESSION_OPEN);
  assert.strictEqual(out.partial, false, 'it reached back past the open, so nothing is missing');
});

// ── The summary must read like English, including when it went badly ─────

test('a losing average is not described as moving "its way"', () => {
  // The bug: "Average move -0.45 points its way" — a loss dressed up as a gain.
  const line = sp.summaryLine({ title: 'Bearish Pin Bar', signal: 'bearish',
    count: 48, settled: 47, wentItsWay: 20, avgMove: -0.45, rate: 20 / 47 });
  assert.ok(!/-0\.45 points its way/.test(line), line);
  assert.match(line, /the other way|against/i, line);
});

test('a winning average says so plainly, and one occurrence is not "1 times"', () => {
  const win = sp.summaryLine({ title: 'Evening Star', signal: 'bearish',
    count: 15, settled: 14, wentItsWay: 10, avgMove: 2.91, rate: 10 / 14 });
  assert.match(win, /\+2\.91 points its way/);
  const one = sp.summaryLine({ title: 'Gravestone Doji', signal: 'bearish',
    count: 1, settled: 1, wentItsWay: 0, avgMove: -7.25, rate: 0 });
  assert.match(one, /once today/);
  assert.ok(!/1 times/.test(one), one);
});
