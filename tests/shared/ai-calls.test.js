'use strict';

// What today's analyses actually cost (TVCM-61).
//
// The off-hours switch can multiply the day's AI calls several times over — the overnight
// session is longer than the day session. Jim should not have to read a log to find that
// out, so the count sits in the mode strip, with in-window and off-hours shown separately
// because they are the two decisions he can make independently.
//
// The tally is per CHICAGO calendar day, the same clock everything else in TVCM uses, and
// it rolls over on its own rather than needing anything to notice midnight.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const calls = require(path.join(__dirname, '../../src/shared/ai-calls.js'));

const CST = (y, m, d, hh, mm = 0) => Date.UTC(y, m - 1, d, hh + 6, mm);

test('an empty log counts nothing and still describes itself', () => {
  const log = calls.emptyLog();
  assert.strictEqual(log.inWindow, 0);
  assert.strictEqual(log.offHours, 0);
  assert.match(calls.describeCalls(log, CST(2026, 12, 2, 9, 0)), /0/);
});

test('calls are counted in the bucket they were made in', () => {
  let log = calls.emptyLog();
  log = calls.record(log, CST(2026, 12, 2, 9, 0), true);
  log = calls.record(log, CST(2026, 12, 2, 9, 1), true);
  log = calls.record(log, CST(2026, 12, 2, 19, 0), false);
  assert.strictEqual(log.inWindow, 2);
  assert.strictEqual(log.offHours, 1);
  assert.strictEqual(log.date, '2026-12-02');
});

test('the tally rolls over on the Chicago date, without being told', () => {
  let log = calls.emptyLog();
  log = calls.record(log, CST(2026, 12, 2, 23, 0), false);
  assert.strictEqual(log.offHours, 1);
  log = calls.record(log, CST(2026, 12, 3, 0, 30), false);   // past Chicago midnight
  assert.strictEqual(log.offHours, 1, 'a new day starts from one, not two');
  assert.strictEqual(log.inWindow, 0);
  assert.strictEqual(log.date, '2026-12-03');
});

test('reading a stale log from yesterday shows today as zero', () => {
  // TVCM was left running overnight; the file still says yesterday.
  const stale = { date: '2026-12-01', inWindow: 400, offHours: 100 };
  const today = calls.todayCounts(stale, CST(2026, 12, 2, 9, 0));
  assert.deepStrictEqual(today, { inWindow: 0, offHours: 0 });
  // And the same log read on its own day is unchanged.
  assert.deepStrictEqual(calls.todayCounts(stale, CST(2026, 12, 1, 9, 0)),
    { inWindow: 400, offHours: 100 });
});

test('the strip line names both buckets, and only mentions off-hours when there are some', () => {
  const quiet = { date: '2026-12-02', inWindow: 312, offHours: 0 };
  assert.match(calls.describeCalls(quiet, CST(2026, 12, 2, 16, 0)), /312/);
  assert.ok(!/off-hours/.test(calls.describeCalls(quiet, CST(2026, 12, 2, 16, 0))),
    'no off-hours calls means no off-hours clutter');

  const both = { date: '2026-12-02', inWindow: 312, offHours: 48 };
  const line = calls.describeCalls(both, CST(2026, 12, 2, 20, 0));
  assert.match(line, /312/);
  assert.match(line, /48/);
  assert.match(line, /off-hours/);
});

test('rubbish in does not throw and does not invent a count', () => {
  for (const bad of [null, undefined, 'nope', 42, {}, { date: 5 }]) {
    assert.doesNotThrow(() => calls.todayCounts(bad, CST(2026, 12, 2, 9, 0)), JSON.stringify(bad));
    assert.deepStrictEqual(calls.todayCounts(bad, CST(2026, 12, 2, 9, 0)), { inWindow: 0, offHours: 0 });
    assert.doesNotThrow(() => calls.record(bad, CST(2026, 12, 2, 9, 0), true));
  }
});
