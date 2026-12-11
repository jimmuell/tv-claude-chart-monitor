'use strict';

// GYM-MAX-MOVE — how far price went against a trade and for it.
//
// The whole risk is the SIGN. For a long, adverse is price falling below the entry; for a
// short it is price rising above it. Both are reported as POSITIVE magnitudes — "it went
// 4.25 points against you" reads the same way whichever side Jim was on, and a coach that
// made him work out the sign would be a worse coach.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const ex = require(path.join(__dirname, '../../src/shared/gym-excursion.js'));

/** One-minute bars from `from`, each one given explicitly as [high, low]. */
function barsOf(from, pairs) {
  return pairs.map(([high, low], i) => ({
    time: from + i * 60, open: low, high, low, close: high,
  }));
}
const T0 = 1796900000 - (1796900000 % 60);

/** A trade spanning bars 1..3 of the set, so there is a bar before and bars after. */
const trade = (over) => ({
  side: 'long', avgEntry: 7000, avgExit: 7005,
  entrySeconds: T0 + 60, exitSeconds: T0 + 180, ...over,
});

// ── Long ───────────────────────────────────────────────────────────────

test('for a long, adverse is how far below the entry price fell', () => {
  //            bar0        bar1(entry)   bar2          bar3(exit)   bar4..
  const bars = barsOf(T0, [[7001, 6999], [7002, 6996], [7010, 6998], [7006, 7004],
                           [7020, 7005], [7008, 7001]]);
  const r = ex.excursionFor(trade(), bars);
  assert.strictEqual(r.maxAdversePts, 4, 'the 6996 low is 4 points below the 7000 entry');
  assert.strictEqual(r.maxFavorablePts, 10, 'the 7010 high is 10 above');
  assert.strictEqual(r.maxAdverseDollars, 20, '4 points x $5');
  assert.strictEqual(r.maxFavorableDollars, 50);
});

test('for a long, the after-exit number is how much further price rose', () => {
  const bars = barsOf(T0, [[7001, 6999], [7002, 6996], [7010, 6998], [7006, 7004],
                           [7020, 7005], [7008, 7001]]);
  const r = ex.excursionFor(trade({ avgExit: 7005 }), bars);
  // After the exit bar, the best high is 7020 — 15 points beyond where he got out.
  assert.strictEqual(r.afterExitFavorablePts, 15);
  assert.strictEqual(r.afterExitFavorableDollars, 75);
});

// ── Short — the same numbers, mirrored ─────────────────────────────────

test('for a short, adverse is how far ABOVE the entry price rose', () => {
  const bars = barsOf(T0, [[7001, 6999], [7004, 6998], [7002, 6990], [7001, 6995],
                           [7000, 6980], [6999, 6996]]);
  const r = ex.excursionFor(trade({ side: 'short', avgEntry: 7000, avgExit: 6995 }), bars);
  assert.strictEqual(r.maxAdversePts, 4, 'the 7004 high is 4 points against a short');
  assert.strictEqual(r.maxFavorablePts, 10, 'the 6990 low is 10 points for it');
});

test('for a short, the after-exit number is how much further price FELL', () => {
  const bars = barsOf(T0, [[7001, 6999], [7004, 6998], [7002, 6990], [7001, 6995],
                           [7000, 6980], [6999, 6996]]);
  const r = ex.excursionFor(trade({ side: 'short', avgEntry: 7000, avgExit: 6995 }), bars);
  assert.strictEqual(r.afterExitFavorablePts, 15, '6980 is 15 points below the 6995 exit');
});

test('both sides report POSITIVE magnitudes, never a sign the reader must decode', () => {
  const up = barsOf(T0, [[7001, 6999], [7002, 6996], [7010, 6998], [7006, 7004], [7020, 7005]]);
  const down = barsOf(T0, [[7001, 6999], [7004, 6998], [7002, 6990], [7001, 6995], [7000, 6980]]);
  const long = ex.excursionFor(trade(), up);
  const short = ex.excursionFor(trade({ side: 'short', avgExit: 6995 }), down);
  for (const r of [long, short]) {
    for (const k of ['maxAdversePts', 'maxFavorablePts', 'afterExitFavorablePts']) {
      assert.ok(r[k] >= 0, `${k} must be a magnitude, got ${r[k]}`);
    }
  }
});

// ── The honest bits ────────────────────────────────────────────────────

test('price never going against the trade is zero, not null', () => {
  const bars = barsOf(T0, [[7001, 6999], [7005, 7000], [7010, 7002], [7008, 7006], [7009, 7007]]);
  const r = ex.excursionFor(trade(), bars);
  assert.strictEqual(r.maxAdversePts, 0, 'it never traded below the entry — that is a real 0');
  assert.ok(r.maxFavorablePts > 0);
});

test('the entry and exit minutes are flagged, because a 1-minute bar cannot say', () => {
  // Jim entered partway through the entry minute, so part of that bar happened before he
  // was in. The number is still the best available; it must not pretend otherwise.
  const bars = barsOf(T0, [[7001, 6999], [7002, 6996], [7010, 6998], [7006, 7004], [7020, 7005]]);
  const r = ex.excursionFor(trade({ entrySeconds: T0 + 60 + 30 }), bars);
  assert.strictEqual(r.partialBars, 1, 'the entry and exit bars are only partly in the trade');
  assert.match(r.partialReason, /minute bar/i);
});

test('no candles means null, not zero — nobody measured', () => {
  for (const bad of [null, undefined, []]) {
    const r = ex.excursionFor(trade(), bad);
    assert.strictEqual(r.maxAdversePts, null, JSON.stringify(bad));
    assert.strictEqual(r.maxFavorablePts, null);
    assert.strictEqual(r.afterExitFavorablePts, null);
    assert.match(r.partialReason, /no bars/i);
  }
});

test('bars that do not cover the trade at all give null rather than a wrong answer', () => {
  const bars = barsOf(T0, [[7001, 6999], [7002, 6996]]);          // ends before the entry
  const r = ex.excursionFor(trade({ entrySeconds: T0 + 86_400, exitSeconds: T0 + 86_500 }), bars);
  assert.strictEqual(r.maxAdversePts, null);
});

test('no bars after the exit leaves only the after-exit number null', () => {
  // The in-trade numbers are knowable; the after-exit one is not yet.
  const bars = barsOf(T0, [[7001, 6999], [7002, 6996], [7010, 6998], [7006, 7004]]);
  const r = ex.excursionFor(trade(), bars);
  assert.strictEqual(r.maxAdversePts, 4, 'what IS known is still reported');
  assert.strictEqual(r.maxFavorablePts, 10);
  assert.strictEqual(r.afterExitFavorablePts, null, 'the chart has not run on yet');
});

test('a side nobody recognises is refused, not guessed', () => {
  const bars = barsOf(T0, [[7001, 6999], [7002, 6996], [7010, 6998], [7006, 7004], [7020, 7005]]);
  for (const side of [null, undefined, '', 'buy', 'LONG', 1]) {
    assert.strictEqual(ex.excursionFor(trade({ side }), bars).maxAdversePts, null,
      JSON.stringify(side));
  }
});

test('an unusable entry price is refused too', () => {
  const bars = barsOf(T0, [[7001, 6999], [7002, 6996], [7010, 6998], [7006, 7004], [7020, 7005]]);
  assert.strictEqual(ex.excursionFor(trade({ avgEntry: null }), bars).maxAdversePts, null);
  assert.strictEqual(ex.excursionFor(trade({ avgEntry: 'x' }), bars).maxAdversePts, null);
});

test('the dollar figures are per contract, at $5 a point for MES', () => {
  const bars = barsOf(T0, [[7001, 6999], [7002, 6996], [7010, 6998], [7006, 7004], [7020, 7005]]);
  const r = ex.excursionFor(trade(), bars);
  assert.strictEqual(r.maxAdverseDollars, r.maxAdversePts * 5);
  assert.strictEqual(r.maxFavorableDollars, r.maxFavorablePts * 5);
  assert.strictEqual(r.afterExitFavorableDollars, r.afterExitFavorablePts * 5);
});
