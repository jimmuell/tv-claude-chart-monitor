'use strict';

// GYM-CANDLE-SNAP — picking the candles around a trade. The SQLite half is tested under
// Electron; everything that decides WHICH bars get saved lives here, where `npm test` runs.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const gc = require(path.join(__dirname, '../../src/shared/gym-candles.js'));

/** `n` one-minute bars starting at `from`, with prices that identify each one. */
function bars(from, n, step = 60) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = from + i * step;
    out.push({ time: t, open: 7000 + i, high: 7001 + i, low: 6999 + i, close: 7000.5 + i, volume: 100 + i });
  }
  return out;
}

const T0 = 1796900000 - (1796900000 % 60);   // a round minute

// ── Which bars the window takes ─────────────────────────────────────────

test('thirty before the entry and ten after the exit', () => {
  const all = bars(T0, 100);                 // 100 one-minute bars
  const entry = all[50].time, exit = all[55].time;
  const w = gc.windowFor(all, entry, exit);
  assert.strictEqual(w.partial, false, w.reason || '');
  assert.strictEqual(w.bars[0].time, all[20].time, 'thirty bars before the entry bar');
  assert.strictEqual(w.bars[w.bars.length - 1].time, all[65].time, 'ten after the exit bar');
  assert.strictEqual(w.bars.length, 46, '30 before + entry..exit (6) + 10 after');
  assert.strictEqual(w.firstTime, all[20].time);
  assert.strictEqual(w.lastTime, all[65].time);
});

test('a trade that enters and exits on the same bar still gets its window', () => {
  const all = bars(T0, 100);
  const w = gc.windowFor(all, all[40].time + 5, all[40].time + 50);
  assert.strictEqual(w.bars.length, 41, '30 before + the bar itself + 10 after');
  assert.strictEqual(w.partial, false);
});

test('a time inside a bar belongs to that bar, not the next one', () => {
  const all = bars(T0, 100);
  const midBar = all[50].time + 59;          // one second before the next bar opens
  const w = gc.windowFor(all, midBar, midBar);
  assert.strictEqual(w.bars[30].time, all[50].time, 'the entry bar is the one it fell inside');
});

// ── Partial windows are saved and flagged, never padded ─────────────────

test('a chart that does not reach back far enough is saved short, and says so', () => {
  const all = bars(T0, 100);
  const w = gc.windowFor(all, all[5].time, all[8].time);   // only 5 bars exist before entry
  assert.strictEqual(w.partial, true);
  assert.match(w.reason, /25 bar\(s\) before the entry/);
  assert.strictEqual(w.bars[0].time, all[0].time, 'it starts where the chart starts');
  assert.strictEqual(w.bars.length, 19, 'nothing was invented to fill the gap');
});

test('a chart that has not run on far enough is saved short, and says so', () => {
  const all = bars(T0, 100);
  const w = gc.windowFor(all, all[90].time, all[95].time);  // only 4 bars after the exit
  assert.strictEqual(w.partial, true);
  assert.match(w.reason, /6 bar\(s\) after the exit/);
  assert.strictEqual(w.bars[w.bars.length - 1].time, all[99].time);
});

test('short at both ends names both', () => {
  const all = bars(T0, 12);
  const w = gc.windowFor(all, all[2].time, all[9].time);
  assert.strictEqual(w.partial, true);
  assert.match(w.reason, /before the entry and/);
  assert.match(w.reason, /after the exit/);
});

test('a trade older than anything on the chart is refused, not guessed at', () => {
  const all = bars(T0, 50);
  const w = gc.windowFor(all, T0 - 86_400, T0 - 86_000);
  assert.deepStrictEqual(w.bars, []);
  assert.strictEqual(w.partial, true);
  assert.match(w.reason, /does not reach back/);
});

test('no bars, or no usable times, gives nothing and never a throw', () => {
  for (const bad of [null, undefined, [], [null], [{ time: 'x' }]]) {
    const w = gc.windowFor(bad, T0, T0 + 60);
    assert.deepStrictEqual(w.bars, [], JSON.stringify(bad));
    assert.strictEqual(w.partial, true);
  }
  assert.deepStrictEqual(gc.windowFor(bars(T0, 50), null, undefined).bars, []);
});

test('unsorted bars are sorted before the window is cut', () => {
  const all = bars(T0, 100);
  const shuffled = all.slice().reverse();
  const w = gc.windowFor(shuffled, all[50].time, all[55].time);
  assert.strictEqual(w.bars[0].time, all[20].time);
  assert.strictEqual(w.bars.length, 46);
});

// ── When a trade is old enough to snapshot ──────────────────────────────

test('a trade is not ready until its after-candles exist', () => {
  const exit = T0;
  assert.strictEqual(gc.readyToSnapshot(exit, exit + 9 * 60, '1'), false, 'nine minutes is not ten');
  assert.strictEqual(gc.readyToSnapshot(exit, exit + 10 * 60, '1'), true);
  assert.strictEqual(gc.readyToSnapshot(exit, exit + 60 * 60, '1'), true);
});

test('readiness is counted in BARS, so a 5-minute chart waits five times as long', () => {
  const exit = T0;
  assert.strictEqual(gc.readyToSnapshot(exit, exit + 10 * 60, '5'), false,
    'ten bars on a 5-minute chart is fifty minutes');
  assert.strictEqual(gc.readyToSnapshot(exit, exit + 50 * 60, '5'), true);
});

test('an unreadable timeframe is never called ready', () => {
  for (const tf of [null, undefined, '', 'nonsense', 0]) {
    assert.strictEqual(gc.readyToSnapshot(T0, T0 + 86_400, tf), false, JSON.stringify(tf));
  }
  assert.strictEqual(gc.readyToSnapshot(null, T0, '1'), false);
});

// ── The stored row ──────────────────────────────────────────────────────

test('the row carries the window, its bounds and the timeframe as read', () => {
  const all = bars(T0, 100);
  const w = gc.windowFor(all, all[50].time, all[55].time);
  const row = gc.snapshotRow('acct|0|a-b', '1', w);
  assert.strictEqual(row.trade_key, 'acct|0|a-b');
  assert.strictEqual(row.timeframe, '1');
  assert.strictEqual(row.expected_timeframe, 1);
  assert.strictEqual(row.bar_count, 46);
  assert.strictEqual(row.first_bar_time, all[20].time);
  assert.strictEqual(row.last_bar_time, all[65].time);
  assert.strictEqual(row.partial, 0);
  assert.strictEqual(row.partial_reason, null);
  const parsed = JSON.parse(row.bars_json);
  assert.strictEqual(parsed.length, 46);
  assert.deepStrictEqual(Object.keys(parsed[0]).sort(),
    ['close', 'high', 'low', 'open', 'time', 'volume']);
});

test('a timeframe that is not 1 minute is still saved, and flagged', () => {
  const all = bars(T0, 100, 300);            // 5-minute bars
  const w = gc.windowFor(all, all[50].time, all[55].time);
  const row = gc.snapshotRow('k', '5', w);
  assert.strictEqual(row.timeframe, '5');
  assert.strictEqual(row.expected_timeframe, 0, 'the coach expects 1m, so say this is not');
  assert.strictEqual(row.bar_count, 46, 'and it is saved anyway — a 5m window is worth having');
});

test('a partial window is stored with its reason attached', () => {
  const all = bars(T0, 12);
  const row = gc.snapshotRow('k', '1', gc.windowFor(all, all[2].time, all[9].time));
  assert.strictEqual(row.partial, 1);
  assert.ok(row.partial_reason && row.partial_reason.length > 0);
});

test('an empty window still produces a storable row', () => {
  const row = gc.snapshotRow('k', '1', gc.windowFor([], T0, T0));
  assert.strictEqual(row.bar_count, 0);
  assert.strictEqual(row.first_bar_time, null);
  assert.strictEqual(row.bars_json, '[]');
  assert.strictEqual(row.partial, 1);
});

// ── The zone conversion, which the live check caught and no test did ────

test('a Chicago stamp becomes the right instant — the sign the live check caught', () => {
  // 11:10:22 CT on 2026-12-11 is 17:10:22 UTC (CST, UTC-6). The first version produced
  // 05:10Z, twelve hours out, so every trade fell before the chart and every snapshot was
  // an empty "the chart does not reach back to this trade".
  const secs = gc.stampToEpochSeconds('2026-12-11 11:10:22');
  assert.strictEqual(new Date(secs * 1000).toISOString(), '2026-12-11T17:10:22.000Z');
});

test('it is right in daylight time too, not just standard time', () => {
  // CDT is UTC-5, so a July stamp shifts by five hours, not six.
  const secs = gc.stampToEpochSeconds('2026-07-15 11:10:22');
  assert.strictEqual(new Date(secs * 1000).toISOString(), '2026-07-15T16:10:22.000Z');
});

test('the round trip holds: the epoch renders back to the stamp it came from', () => {
  for (const stamp of ['2026-12-11 11:10:22', '2026-07-15 09:30:00', '2026-12-10 17:00:00',
                       '2026-01-01 00:00:00', '2026-12-31 23:59:59']) {
    const secs = gc.stampToEpochSeconds(stamp);
    const back = new Date(secs * 1000).toLocaleString('sv-SE', { timeZone: 'America/Chicago' });
    assert.strictEqual(back, stamp, stamp);
  }
});

test('a stamp that is not a stamp gives null', () => {
  for (const bad of [null, undefined, '', '   ', 42, 'not a date']) {
    assert.strictEqual(gc.stampToEpochSeconds(bad), null, JSON.stringify(bad));
  }
});

// ── GYM-CANDLE-EMPTY: an unreachable window stores NOTHING ─────────────
//
// GYM-CANDLE-SNAP stored a 0-bar row for any trade older than the ~400 bars the chart
// holds. The row is permanent (trade_key is the PRIMARY KEY), so it used up the trade's one
// snapshot slot for a window that contains nothing — and a later task that fills those
// windows from another data source would find the slot already taken.

test('a window with no bars is not worth storing, and says so', () => {
  const all = bars(T0, 50);
  const w = gc.windowFor(all, T0 - 86_400, T0 - 86_000);   // older than the whole chart
  assert.strictEqual(w.bars.length, 0);
  assert.strictEqual(gc.worthStoring(w), false, 'nothing to store, so leave the slot free');
});

test('a partial window IS worth storing — some bars beat none', () => {
  const all = bars(T0, 12);
  const w = gc.windowFor(all, all[2].time, all[9].time);
  assert.strictEqual(w.partial, true);
  assert.ok(w.bars.length > 0);
  assert.strictEqual(gc.worthStoring(w), true);
});

test('a full window is worth storing', () => {
  const all = bars(T0, 100);
  assert.strictEqual(gc.worthStoring(gc.windowFor(all, all[50].time, all[55].time)), true);
});

test('nothing at all is not worth storing, and never a throw', () => {
  for (const bad of [null, undefined, {}, { bars: null }, { bars: [] }]) {
    assert.strictEqual(gc.worthStoring(bad), false, JSON.stringify(bad));
  }
});

// ── and the chart's reach, so an unreachable trade is skipped cheaply ───

test('a trade older than the oldest bar on the chart is out of reach', () => {
  const all = bars(T0, 400);
  assert.strictEqual(gc.withinChartReach(all, T0 - 60), false, 'one bar before the chart starts');
  assert.strictEqual(gc.withinChartReach(all, T0), true, 'the very first bar is in reach');
  assert.strictEqual(gc.withinChartReach(all, all[200].time), true);
  assert.strictEqual(gc.withinChartReach(all, all[399].time + 600), true,
    'a time after the newest bar is not out of REACH — the chart simply has not run on yet');
});

test('reach is unknowable with no bars, so nothing is declared out of it', () => {
  for (const bad of [null, undefined, [], [null]]) {
    assert.strictEqual(gc.withinChartReach(bad, T0), false, JSON.stringify(bad));
  }
  assert.strictEqual(gc.withinChartReach(bars(T0, 10), null), false);
});

// ── GYM-TAG-GUARD: epoch → Chicago wall clock, the inverse of stampToEpochSeconds ──
//
// GYM-TAG-GUARD has to compare the moment Jim clicked against a trade's entry and exit,
// which are stored as Chicago wall-clock text. Converting the stamps to epoch would mean a
// zone offset with a sign — the trap that cost prompt 73 a day's snapshots. Converting the
// click to the same text instead means the comparison is a string comparison, and this is
// the one place the zone is touched.

test('an epoch moment becomes the Chicago wall clock, in the stored format', () => {
  // 2026-12-11 20:46:17Z is 14:46:17 in Chicago (CST, UTC-6).
  const ms = Date.parse('2026-12-11T20:46:17Z');
  assert.strictEqual(gc.epochToChicagoStamp(ms), '2026-12-11 14:46:17');
});

test('it follows daylight saving rather than assuming an offset', () => {
  // July is CDT (UTC-5): the same UTC hour is one hour later on the Chicago clock.
  assert.strictEqual(gc.epochToChicagoStamp(Date.parse('2026-07-15T20:46:17Z')),
    '2026-07-15 15:46:17');
  assert.strictEqual(gc.epochToChicagoStamp(Date.parse('2026-01-15T20:46:17Z')),
    '2026-01-15 14:46:17');
});

test('it round-trips through stampToEpochSeconds, which is what rules out a flipped sign', () => {
  for (const iso of ['2026-12-11T20:46:17Z', '2026-07-15T13:05:00Z',
                     '2026-03-08T09:30:00Z', '2026-11-01T09:15:00Z']) {
    const ms = Date.parse(iso);
    const stamp = gc.epochToChicagoStamp(ms);
    assert.strictEqual(gc.stampToEpochSeconds(stamp), Math.floor(ms / 1000), stamp);
  }
});

test('the hour daylight saving repeats is the one it cannot round-trip, and that is known', () => {
  // 01:15 Chicago happens twice on 2026-11-01, so the text cannot say which one it was and
  // stampToEpochSeconds resolves it to the first. Recorded rather than hidden: the market
  // is shut at 01:15 on a Sunday, so a pending tag cannot exist in that hour.
  const first  = Date.parse('2026-11-01T06:15:00Z');   // 01:15 CDT
  const second = Date.parse('2026-11-01T07:15:00Z');   // 01:15 CST, the repeat
  assert.strictEqual(gc.epochToChicagoStamp(first), '2026-11-01 01:15:00');
  assert.strictEqual(gc.epochToChicagoStamp(second), '2026-11-01 01:15:00');
  assert.strictEqual(gc.stampToEpochSeconds('2026-11-01 01:15:00'), Math.floor(first / 1000));
});

test('a moment it cannot read gives null rather than a wrong time', () => {
  for (const bad of [null, undefined, NaN, 'x']) {
    assert.strictEqual(gc.epochToChicagoStamp(bad), null, JSON.stringify(bad));
  }
});
