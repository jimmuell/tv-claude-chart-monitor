'use strict';

// GYM-CONTEXT-SNAP — what TVCM was saying when a trade was entered.
//
// One rule governs the lot: nothing from AFTER the entry. A read published a second later
// is not context, it is hindsight, and grading a decision against it would be unfair in
// exactly the way a coach must not be.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const gx = require(path.join(__dirname, '../../src/shared/gym-context.js'));

const ms = (stamp) => Date.parse(stamp.replace(' ', 'T') + 'Z');   // test-local, any zone

// ── Time of day ────────────────────────────────────────────────────────

test('the time of day is read off the stamp, which is already Chicago', () => {
  const t = gx.timeOfDay('2026-12-11 09:30:00');
  assert.strictEqual(t.timeOfDay, '09:30:00');
  assert.strictEqual(t.minutesSinceOpen, 60, 'an hour into the 08:30 session');
});

test('it is identical across DST, because no zone arithmetic happens', () => {
  // The stamps are Chicago wall-clock already. 09:30 CT is 09:30 CT in July (CDT) and in
  // December (CST) — prompt 73 lost half a day to a conversion that did not need doing.
  const dec = gx.timeOfDay('2026-12-11 09:30:00');
  const jul = gx.timeOfDay('2026-07-15 09:30:00');
  assert.deepStrictEqual(dec, jul);
  assert.strictEqual(jul.minutesSinceOpen, 60);
});

test('the open itself is zero, and before it is negative', () => {
  assert.strictEqual(gx.timeOfDay('2026-12-11 08:30:00').minutesSinceOpen, 0);
  assert.strictEqual(gx.timeOfDay('2026-12-11 08:25:00').minutesSinceOpen, -5);
  // An overnight entry is a real thing; saying -310 beats refusing to answer.
  assert.strictEqual(gx.timeOfDay('2026-12-11 03:20:00').minutesSinceOpen, -310);
});

test('the first five minutes are identifiable, which is the point of the field', () => {
  for (const [stamp, want] of [['2026-12-11 08:30:30', 0], ['2026-12-11 08:34:59', 4],
                               ['2026-12-11 08:35:00', 5]]) {
    assert.strictEqual(gx.timeOfDay(stamp).minutesSinceOpen, want, stamp);
  }
});

test('an unreadable stamp gives null, not a guess', () => {
  for (const bad of [null, undefined, '', 'yesterday', 42, '2026-12-11']) {
    const t = gx.timeOfDay(bad);
    assert.strictEqual(t.timeOfDay, null, JSON.stringify(bad));
    assert.strictEqual(t.minutesSinceOpen, null);
  }
});

// ── Nothing from after the entry ───────────────────────────────────────

const recs = [
  { created_at: ms('2026-12-11 09:00:00'), verdict: 'wait',        direction: null,    confidence: 0.4, structure: 'range' },
  { created_at: ms('2026-12-11 09:25:00'), verdict: 'valid_short', direction: 'short', confidence: 0.7, structure: 'downtrend' },
  { created_at: ms('2026-12-11 09:31:00'), verdict: 'valid_long',  direction: 'long',  confidence: 0.9, structure: 'uptrend' },
];

test('the AI read is the latest one BEFORE the entry, never a later one', () => {
  const read = gx.aiReadBefore(recs, ms('2026-12-11 09:30:00'));
  assert.strictEqual(read.verdict, 'valid_short', 'the 09:31 read did not exist yet');
  assert.strictEqual(read.direction, 'short');
  assert.strictEqual(read.confidence, 0.7);
  assert.strictEqual(read.ageMinutes, 5, 'and it was already five minutes old');
});

test('a read stamped exactly at the entry is not available to decide with', () => {
  const at = ms('2026-12-11 09:25:00');
  const read = gx.aiReadBefore(recs, at);
  assert.strictEqual(read.verdict, 'wait', 'the 09:25 read is excluded; the 09:00 one stands');
});

test('no read before the entry gives null, never the nearest one after', () => {
  assert.strictEqual(gx.aiReadBefore(recs, ms('2026-12-11 08:00:00')), null);
  assert.strictEqual(gx.aiReadBefore([], ms('2026-12-11 09:30:00')), null);
  assert.strictEqual(gx.aiReadBefore(null, ms('2026-12-11 09:30:00')), null);
  assert.strictEqual(gx.aiReadBefore(recs, null), null);
});

test('rows with no usable timestamp are ignored rather than sorted to the front', () => {
  const messy = [{ created_at: null, verdict: 'junk' }, { created_at: 'x', verdict: 'junk' },
                 ...recs];
  assert.strictEqual(gx.aiReadBefore(messy, ms('2026-12-11 09:30:00')).verdict, 'valid_short');
});

test('latestBefore is the one place the rule lives, and it is strict', () => {
  const items = [{ t: 10 }, { t: 20 }, { t: 30 }];
  assert.strictEqual(gx.latestBefore(items, 25, i => i.t).t, 20);
  assert.strictEqual(gx.latestBefore(items, 20, i => i.t).t, 10, 'strictly before, not at');
  assert.strictEqual(gx.latestBefore(items, 10, i => i.t), null);
});

// ── Patterns completed before the entry ────────────────────────────────

const hits = [
  { tag: 'hammer',            title: 'Hammer',            signal: 'bullish', endTime: 1000 },
  { tag: 'bearish-engulfing', title: 'Bearish Engulfing', signal: 'bearish', endTime: 1060 },
  { tag: 'shooting-star',     title: 'Shooting Star',     signal: 'bearish', endTime: 1180 },
];

test('only patterns that had completed before the entry are kept, newest first', () => {
  const got = gx.patternsBefore(hits, 1120);
  assert.deepStrictEqual(got.map(p => p.tag), ['bearish-engulfing', 'hammer']);
  assert.strictEqual(got[0].signal, 'bearish');
});

test('a pattern completing exactly at the entry is not yet information', () => {
  assert.deepStrictEqual(gx.patternsBefore(hits, 1060).map(p => p.tag), ['hammer']);
});

test('the list is capped, and nothing available gives an empty list not null', () => {
  assert.strictEqual(gx.patternsBefore(hits, 2000, 2).length, 2);
  assert.deepStrictEqual(gx.patternsBefore(hits, 500), []);
  assert.deepStrictEqual(gx.patternsBefore(null, 2000), []);
  assert.deepStrictEqual(gx.patternsBefore(hits, null), []);
});

// ── The stored row ─────────────────────────────────────────────────────

test('the row carries everything that was known, and names what was not', () => {
  const row = gx.contextRow('acct|0|a-b', {
    entryStamp: '2026-12-11 09:30:00',
    aiRead: gx.aiReadBefore(recs, ms('2026-12-11 09:30:00')),
    patterns: gx.patternsBefore(hits, 1120),
  });
  assert.strictEqual(row.trade_key, 'acct|0|a-b');
  assert.strictEqual(row.entry_time_of_day, '09:30:00');
  assert.strictEqual(row.minutes_since_open, 60);
  assert.strictEqual(row.ai_verdict, 'valid_short');
  assert.strictEqual(row.ai_direction, 'short');
  assert.strictEqual(row.ai_age_minutes, 5);
  assert.strictEqual(row.pattern_count, 2);
  assert.strictEqual(row.notes, null, 'nothing was missing');
  assert.strictEqual(JSON.parse(row.patterns_json).length, 2);
});

test('what was not available is null AND said out loud, never invented', () => {
  const row = gx.contextRow('k', { entryStamp: '2026-12-11 09:30:00', aiRead: null, patterns: [] });
  assert.strictEqual(row.ai_verdict, null);
  assert.strictEqual(row.ai_at, null);
  assert.strictEqual(row.ai_age_minutes, null);
  assert.strictEqual(row.pattern_count, 0);
  assert.match(row.notes, /no AI read stored before this entry/);
  assert.match(row.notes, /no completed patterns/);
  assert.strictEqual(row.entry_time_of_day, '09:30:00', 'what WAS known is still recorded');
});

test('a trade with nothing known at all still produces a storable row', () => {
  const row = gx.contextRow('k', {});
  assert.strictEqual(row.entry_time_of_day, null);
  assert.strictEqual(row.patterns_json, '[]');
  assert.match(row.notes, /entry time unreadable/);
});
