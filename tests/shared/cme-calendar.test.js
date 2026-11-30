'use strict';

// CME holidays and early closes for US equity-index futures.
//
// TVCM-46 confined automatic AI analysis to 07:30-16:30 CT on "trading days", and
// isTradingWeekday() meant Mon-Fri and nothing else. So on Thursday 2026-11-26 — US
// Thanksgiving, with CME equity index shut — TVCM spent money analysing a chart that was
// not moving, every bar, for nine hours. The day after Thanksgiving it ran past the
// 12:00 CT early close too.
//
// The dates below are the published CME holiday calendar, not anything TVCM measured.
// The early-close TIMES are the published ones as well and are the least certain thing
// here — see the module's own note.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const cal = require(path.join(__dirname, '../../src/shared/cme-calendar.js'));
const gate = require(path.join(__dirname, '../../src/shared/ai-gate.js'));

/** An instant, given as UTC with its Chicago meaning in the test name. */
const at = (iso) => Date.parse(iso);

// ── The three the prompt names ───────────────────────────────────────────

test('2026-12-25 is a full close: nothing automatic, all day', () => {
  assert.strictEqual(cal.isFullClose('2026-12-25'), true);
  assert.strictEqual(cal.earlyCloseMinutes('2026-12-25'), null);
  // 10:00 CT on Christmas Day is inside 07:30-16:30 and still refused.
  assert.strictEqual(gate.insideAutoWindow({}, at('2026-12-25T16:00:00Z')), true);
  assert.strictEqual(gate.aiAutoAllowed({}, at('2026-12-25T16:00:00Z')), false);
  // And a manual press is still allowed: pressing Refresh IS the decision to spend.
  assert.strictEqual(gate.aiManualAllowed({}), true);
});

test('2027-01-01 is a full close', () => {
  assert.strictEqual(cal.isFullClose('2027-01-01'), true);
  assert.strictEqual(gate.aiAutoAllowed({}, at('2027-01-01T16:00:00Z')), false);
  assert.strictEqual(gate.aiAutoAllowed({}, at('2027-01-01T14:00:00Z')), false, 'CT 08:00');
});

test('2026-11-27 is an early close: the window ends at 12:00 CT, not 16:30', () => {
  assert.strictEqual(cal.isFullClose('2026-11-27'), false);
  assert.strictEqual(cal.earlyCloseMinutes('2026-11-27'), 12 * 60);
  //                                CT 09:00            CT 11:59            CT 12:00
  assert.strictEqual(gate.aiAutoAllowed({}, at('2026-11-27T15:00:00Z')), true);
  assert.strictEqual(gate.aiAutoAllowed({}, at('2026-11-27T17:59:00Z')), true);
  assert.strictEqual(gate.aiAutoAllowed({}, at('2026-11-27T18:00:00Z')), false, 'the close is exclusive');
  assert.strictEqual(gate.aiAutoAllowed({}, at('2026-11-27T20:00:00Z')), false, 'CT 14:00, shut');
});

// ── The day it actually went wrong ───────────────────────────────────────

test('Thanksgiving 2026 — a trading morning, then a real halt', () => {
  // SUPERSEDED in TVCM-54. This test used to assert isFullClose('2026-11-26') === true
  // and zero permitted minutes all day. Both were wrong: Jim has a filled order at
  // 2026-11-26 11:38:13 CT, and CME's own 2026 advisory settles Equity at 12:00 CT that
  // Thursday. TVCM-49's error suppressed a whole trading morning.
  assert.strictEqual(cal.isFullClose('2026-11-26'), false);
  assert.strictEqual(cal.earlyCloseMinutes('2026-11-26'), 12 * 60);
  let morning = 0;
  for (let m = 0; m < 60; m++) {
    if (gate.aiAutoAllowed({}, at('2026-11-26T15:00:00Z') + m * 60_000)) morning += 1;
  }
  assert.strictEqual(morning, 60, 'CT 09:00-09:59 on Thanksgiving is a trading hour');
  let afternoon = 0;
  for (let m = 0; m < 60; m++) {
    if (gate.aiAutoAllowed({}, at('2026-11-26T19:00:00Z') + m * 60_000)) afternoon += 1;
  }
  assert.strictEqual(afternoon, 0, 'CT 13:00-13:59 is past the 12:00 halt');
  // The same hour on the Thursday before: 60, so the gate is not simply on.
  let normal = 0;
  for (let m = 0; m < 60; m++) {
    if (gate.aiAutoAllowed({}, at('2026-11-19T15:00:00Z') + m * 60_000)) normal += 1;
  }
  assert.strictEqual(normal, 60);
});

// ── Coverage and shape ───────────────────────────────────────────────────

test('both full closes and early closes are listed through 2027', () => {
  for (const d of ['2026-01-01', '2026-04-03', '2026-12-25',
                   '2027-01-01', '2027-03-26', '2027-12-24']) {
    assert.strictEqual(cal.isFullClose(d), true, `${d} should be a full close`);
  }
  for (const d of ['2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-03',
                   '2026-09-07', '2026-11-26', '2026-11-27', '2026-12-24',
                   '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-18', '2027-07-05',
                   '2027-09-06', '2027-11-25', '2027-11-26']) {
    assert.strictEqual(cal.isFullClose(d), false, `${d} is a short day, not a shut one`);
    assert.ok(cal.earlyCloseMinutes(d) > 0, `${d} should have an early close time`);
  }
});

test('an ordinary day is neither, and so is a date outside the calendar', () => {
  for (const d of ['2026-11-30', '2026-12-01', '2027-06-01', '2028-03-15', '', null]) {
    assert.strictEqual(cal.isFullClose(d), false, String(d));
    assert.strictEqual(cal.earlyCloseMinutes(d), null, String(d));
  }
});

test('the calendar says how far it reaches, so a stale one can be noticed', () => {
  assert.strictEqual(cal.COVERED_THROUGH, '2027-12-31');
  assert.strictEqual(cal.covers('2027-12-31'), true);
  assert.strictEqual(cal.covers('2028-01-01'), false);
});

test('every listed date is a real date, and no date is listed twice', () => {
  const all = [...Object.keys(cal.FULL_CLOSES), ...Object.keys(cal.EARLY_CLOSES)];
  for (const d of all) {
    assert.match(d, /^\d{4}-\d{2}-\d{2}$/, d);
    const parsed = new Date(`${d}T00:00:00Z`);
    assert.strictEqual(parsed.toISOString().slice(0, 10), d, `${d} is not a real date`);
  }
  assert.strictEqual(new Set(all).size, all.length, 'a date is both shut and short');
});

test('no holiday is listed on a weekend, where it would be meaningless', () => {
  // CME observes a Saturday or Sunday holiday on the adjacent weekday, so a weekend
  // entry means the observed date was worked out wrong.
  for (const d of [...Object.keys(cal.FULL_CLOSES), ...Object.keys(cal.EARLY_CLOSES)]) {
    const day = new Date(`${d}T00:00:00Z`).getUTCDay();
    assert.ok(day >= 1 && day <= 5, `${d} falls on a weekend (day ${day})`);
  }
});

// ── How the gate uses it ─────────────────────────────────────────────────

test('isTradingDay is the weekday rule AND the calendar', () => {
  assert.strictEqual(gate.isTradingDay(at('2026-11-19T15:00:00Z')), true,  'ordinary Thursday');
  assert.strictEqual(gate.isTradingDay(at('2026-11-26T15:00:00Z')), true,
    'Thanksgiving TRADES until 12:00 CT — a short day is still a trading day (TVCM-54)');
  assert.strictEqual(gate.isTradingDay(at('2026-11-21T15:00:00Z')), false, 'Saturday');
  assert.strictEqual(gate.isTradingDay(at('2026-11-27T15:00:00Z')), true,  'a short day is a trading day');
});

test('the status line says which kind of closed day it is', () => {
  // Thanksgiving at CT 09:00 is open, so there is nothing to say; at CT 14:00 it is an
  // early close, which is a different sentence from a full one.
  assert.strictEqual(gate.autoStatusText({}, at('2026-11-26T15:00:00Z')), null);
  assert.match(gate.autoStatusText({}, at('2026-11-26T20:00:00Z')), /early close/i);
  assert.match(gate.autoStatusText({}, at('2026-12-25T15:00:00Z')), /closed/i);
  assert.match(gate.autoStatusText({}, at('2026-11-21T15:00:00Z')), /weekend/);
  assert.match(gate.autoStatusText({}, at('2026-11-27T20:00:00Z')), /early close|closes early/i);
  assert.strictEqual(gate.autoStatusText({}, at('2026-11-27T15:00:00Z')), null, 'CT 09:00, open');
});

test('the holiday calendar cannot reach an LLM by itself', () => {
  // It is a SPENDING gate, so it must only ever subtract permission.
  const src = require('fs').readFileSync(
    path.join(__dirname, '../../src/shared/cme-calendar.js'), 'utf8');
  assert.ok(!/createProvider|CommentaryEngine|fetch\(/.test(src));
});

// ── TVCM-54: Thanksgiving TRADES, and every half-day settles at 12:00 CT ─
//
// TVCM-49 built this table from the general shape of the CME calendar and marked
// Thanksgiving a full close. It is not. Two independent sources say so:
//
//   1. Jim's own AMP account has a filled order at 2026-11-26 11:38:13 CT, with the next
//      fill at 21:45:36 CT the same evening. The market cannot have been shut.
//   2. CME Group's "Thanksgiving Holiday Settlement Times 2026" gives Equity & Crypto a
//      settlement at 12:00:00 CT on Thursday 2026-11-26 — a settlement that exists only
//      because the session traded that morning.
//
// The same advisories give 12:00:00 CT for the Friday after Thanksgiving and for
// Christmas Eve, so the 12:15 this table carried for Christmas Eve was wrong as well.

test('Thanksgiving 2026 is an EARLY CLOSE at 12:00 CT, not a full close', () => {
  assert.strictEqual(cal.isFullClose('2026-11-26'), false, 'Jim traded at 11:38 CT that day');
  assert.strictEqual(cal.earlyCloseMinutes('2026-11-26'), 12 * 60);
  //                                CT 09:00            CT 11:38 (Jim's real fill)
  assert.strictEqual(gate.aiAutoAllowed({}, at('2026-11-26T15:00:00Z')), true);
  assert.strictEqual(gate.aiAutoAllowed({}, at('2026-11-26T17:38:00Z')), true);
  //                                CT 12:00 — the halt
  assert.strictEqual(gate.aiAutoAllowed({}, at('2026-11-26T18:00:00Z')), false);
});

test('the morning TVCM wrongly refused is now a morning it analyses', () => {
  // 09:00-09:59 CT on Thanksgiving: 0 permitted minutes before, 60 after.
  let allowed = 0;
  for (let m = 0; m < 60; m++) {
    if (gate.aiAutoAllowed({}, at('2026-11-26T15:00:00Z') + m * 60_000)) allowed += 1;
  }
  assert.strictEqual(allowed, 60);
  // And the afternoon is still refused, because the exchange really has shut.
  let afternoon = 0;
  for (let m = 0; m < 60; m++) {
    if (gate.aiAutoAllowed({}, at('2026-11-26T19:00:00Z') + m * 60_000)) afternoon += 1;
  }
  assert.strictEqual(afternoon, 0, 'CT 13:00-13:59 is past the 12:00 halt');
});

test('Thanksgiving 2027 is an early close too', () => {
  assert.strictEqual(cal.isFullClose('2027-11-25'), false);
  assert.strictEqual(cal.earlyCloseMinutes('2027-11-25'), 12 * 60);
});

test('every CME half-day settles Equity at 12:00 CT, Christmas Eve included', () => {
  // CME's 2026 Christmas advisory: Equity & Crypto settle 12:00:00 CT on 2026-12-24.
  // This table carried 12:15, which would have let the scheduler spend for 15 minutes
  // after the exchange had stopped.
  for (const d of Object.keys(cal.EARLY_CLOSES)) {
    assert.strictEqual(cal.earlyCloseMinutes(d), 12 * 60, `${d} should close at 12:00 CT`);
  }
  assert.strictEqual(cal.earlyCloseMinutes('2026-12-24'), 12 * 60);
  assert.strictEqual(cal.earlyCloseMinutes('2026-11-27'), 12 * 60);
});

test('the days that really are shut are still shut', () => {
  for (const d of ['2026-12-25', '2027-01-01', '2026-04-03', '2027-03-26']) {
    assert.strictEqual(cal.isFullClose(d), true, d);
  }
  // And Thanksgiving no longer appears among them.
  assert.ok(!Object.keys(cal.FULL_CLOSES).includes('2026-11-26'));
  assert.ok(!Object.keys(cal.FULL_CLOSES).includes('2027-11-25'));
});
