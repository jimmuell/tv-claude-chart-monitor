'use strict';

// What mode is TVCM in, and does the panel say so? (TVCM-61)
//
// Jim's complaint behind this: outside 07:30–16:30 CT nothing happens on its own, and the
// panel never said so plainly — a quiet panel looks identical to a broken one, which is
// exactly how TVCM-59 started. So the mode is now computed in one place and shown in two
// (the panel strip and the tray), and it is tested here rather than being worked out again
// in each of them.
//
// Every instant below is built from UTC so the test does not depend on the machine's
// timezone. December is CST (UTC-6); March and November cross the DST boundaries on
// purpose, because "turns off at the next 7:30" is wall-clock arithmetic and that is where
// wall-clock arithmetic goes wrong.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const gate = require(path.join(__dirname, '../../src/shared/ai-gate.js'));

// 2026-12-02 is a Wednesday, 2026-12-04 a Friday, 2026-12-05 a Saturday,
// 2026-12-06 a Sunday, 2026-12-25 Christmas Day (a Friday, full close).
const CST = (y, m, d, hh, mm = 0) => Date.UTC(y, m - 1, d, hh + 6, mm);   // Chicago CST
const CDT = (y, m, d, hh, mm = 0) => Date.UTC(y, m - 1, d, hh + 5, mm);   // Chicago CDT

const ON  = { aiAnalysisEnabled: true };
const OFF = { aiAnalysisEnabled: false };

// ── Is the market even open? ─────────────────────────────────────────────

test('the futures week: Sunday 17:00 CT to Friday 16:00 CT, minus the daily break', () => {
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 2, 9, 0)),  true,  'Wed 09:00');
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 2, 18, 0)), true,  'Wed 18:00 — overnight');
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 2, 3, 0)),  true,  'Wed 03:00 — overnight');
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 2, 16, 30)), false, 'Wed 16:30 — daily break');
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 4, 16, 30)), false, 'Fri 16:30 — week over');
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 5, 10, 0)), false, 'Saturday');
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 6, 12, 0)), false, 'Sunday before 17:00');
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 6, 18, 0)), true,  'Sunday after 17:00');
});

test('a CME holiday is closed even though it is a weekday', () => {
  // 2026-12-25, Christmas Day, a Friday. The whole point of TVCM-49: on Thanksgiving 2026
  // TVCM analysed a chart that was not moving for nine hours and paid for every bar.
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 25, 9, 0)), false, 'Christmas Day');
  assert.strictEqual(gate.marketOpen(CST(2026, 4, 3, 9, 0)),   false, 'Good Friday (CDT)');
});

test('an early close shuts the market at the close, not at 16:00', () => {
  // 2026-12-24, Christmas Eve, closes 12:00 CT.
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 24, 10, 0)), true,  'before the early close');
  assert.strictEqual(gate.marketOpen(CST(2026, 12, 24, 13, 0)), false, 'after the early close');
});

// ── The mode ─────────────────────────────────────────────────────────────

test('inside the window the mode is AUTO', () => {
  const m = gate.describeMode(ON, CST(2026, 12, 2, 9, 0));
  assert.strictEqual(m.mode, 'auto');
  assert.match(m.headline, /^AUTO/);
  assert.match(m.headline, /every bar/);
  assert.match(m.headline, /4:30 PM CT/, 'it must say when it stops');
});

test('on an early-close day AUTO says the earlier time, not 4:30', () => {
  const m = gate.describeMode(ON, CST(2026, 12, 24, 10, 0));
  assert.strictEqual(m.mode, 'auto');
  assert.match(m.headline, /12:00 PM CT/);
  assert.ok(!m.headline.includes('4:30'), m.headline);
});

test('outside the window, market open, switch off: MANUAL and it says what to do', () => {
  const m = gate.describeMode(ON, CST(2026, 12, 2, 18, 0));
  assert.strictEqual(m.mode, 'manual');
  assert.match(m.headline, /^MANUAL \(off-hours\)/);
  assert.match(m.headline, /press Refresh/);
  assert.match(m.headline, /Auto off-hours/, 'it must point at the switch');
  assert.strictEqual(m.canAutoOffHours, true, 'the switch is meaningful here');
});

test('when CME is shut the mode is MARKET CLOSED, and Refresh is still allowed', () => {
  for (const at of [CST(2026, 12, 5, 10, 0), CST(2026, 12, 25, 9, 0), CST(2026, 12, 2, 16, 30)]) {
    const m = gate.describeMode(ON, at);
    assert.strictEqual(m.mode, 'closed', new Date(at).toISOString());
    assert.match(m.headline, /^MARKET CLOSED/);
    assert.strictEqual(m.manualAllowed, true, 'Jim may still press Refresh');
    assert.strictEqual(m.canAutoOffHours, false, 'the switch cannot help while the market is shut');
  }
});

test('the closed strip says WHY — a holiday is not a weekend', () => {
  assert.match(gate.describeMode(ON, CST(2026, 12, 25, 9, 0)).headline, /Christmas/);
  assert.match(gate.describeMode(ON, CST(2026, 12, 5, 10, 0)).headline, /weekend/i);
  assert.match(gate.describeMode(ON, CST(2026, 12, 2, 16, 30)).headline, /break/i);
});

test('AI switched off beats everything else', () => {
  const m = gate.describeMode(OFF, CST(2026, 12, 2, 9, 0));
  assert.strictEqual(m.mode, 'off');
  assert.match(m.headline, /OFF/);
  assert.strictEqual(m.manualAllowed, false, 'nothing is sent to a provider at all');
});

// ── The last analysis is always shown ────────────────────────────────────

test('the strip always carries the time of the last analysis, in Chicago', () => {
  const at = CST(2026, 12, 2, 9, 17);
  const m = gate.describeMode(ON, CST(2026, 12, 2, 9, 18), { lastAnalysisAt: at });
  assert.strictEqual(m.lastAnalysisText, '9:17 AM CT');
});

test('with nothing analysed yet it says so rather than showing an empty gap', () => {
  const m = gate.describeMode(ON, CST(2026, 12, 2, 9, 18), { lastAnalysisAt: null });
  assert.match(m.lastAnalysisText, /none yet|never/i);
  // And in every mode, the field exists.
  for (const at of [CST(2026, 12, 5, 10, 0), CST(2026, 12, 2, 18, 0)]) {
    assert.strictEqual(typeof gate.describeMode(ON, at).lastAnalysisText, 'string');
  }
});

// ── One line for the tray ────────────────────────────────────────────────

test('the tray gets the same state in one line', () => {
  const inWindow = gate.trayModeLine(ON, CST(2026, 12, 2, 9, 0));
  const offHours = gate.trayModeLine(ON, CST(2026, 12, 2, 18, 0));
  const closed   = gate.trayModeLine(ON, CST(2026, 12, 5, 10, 0));
  for (const line of [inWindow, offHours, closed]) {
    assert.ok(line.length > 0 && !line.includes('\n'), `one line, got ${JSON.stringify(line)}`);
  }
  assert.match(inWindow, /AUTO/);
  assert.match(offHours, /MANUAL/);
  assert.match(closed,   /CLOSED/);
});

// ── TVCM-61 Task 2: the off-hours switch, and the safety that turns it off ──
//
// The switch exists so Jim can analyse the overnight session. The danger it creates is a
// switch left on: at one AI call per bar, a 1-minute chart left running from Sunday
// evening to Friday afternoon is tens of thousands of calls nobody asked for. So it turns
// itself off at the next window start, and whenever the market shuts.
//
// "one per bar" is counted by walking real minutes through the real gate, which is the
// thing the scheduler actually asks.

const ON_OFFHOURS = { aiAnalysisEnabled: true, autoOffHours: true };

/** How many bars in the hour after `from` the gate would allow an analysis on. */
const barsAllowedInHour = (settings, from) => {
  let n = 0;
  for (let i = 0; i < 60; i++) if (gate.aiAutoAllowed(settings, from + i * 60_000)) n++;
  return n;
};

test('off-hours with the switch OFF costs nothing — not one call in an hour', () => {
  assert.strictEqual(barsAllowedInHour(ON, CST(2026, 12, 2, 18, 0)), 0, 'Wed 18:00-19:00');
  assert.strictEqual(barsAllowedInHour(ON, CST(2026, 12, 2, 2, 0)), 0, 'Wed 02:00-03:00');
});

test('off-hours with the switch ON runs every bar, exactly as in-window', () => {
  assert.strictEqual(barsAllowedInHour(ON_OFFHOURS, CST(2026, 12, 2, 18, 0)), 60);
  assert.strictEqual(barsAllowedInHour(ON_OFFHOURS, CST(2026, 12, 2, 2, 0)), 60);
  // And in-window behaviour is untouched by the switch.
  assert.strictEqual(barsAllowedInHour(ON, CST(2026, 12, 2, 9, 0)), 60);
  assert.strictEqual(barsAllowedInHour(ON_OFFHOURS, CST(2026, 12, 2, 9, 0)), 60);
});

test('the switch never runs while CME is shut', () => {
  assert.strictEqual(barsAllowedInHour(ON_OFFHOURS, CST(2026, 12, 5, 10, 0)), 0, 'Saturday');
  assert.strictEqual(barsAllowedInHour(ON_OFFHOURS, CST(2026, 12, 25, 9, 0)), 0, 'Christmas Day');
  // 16:00-16:59 is entirely inside the maintenance break; the market reopens at 17:00,
  // so an hour started at 16:10 would correctly include the first ten minutes back.
  assert.strictEqual(barsAllowedInHour(ON_OFFHOURS, CST(2026, 12, 2, 16, 0)), 0, 'daily break');
  assert.strictEqual(gate.aiAutoAllowed(ON_OFFHOURS, CST(2026, 12, 2, 17, 0)), true,
    'and it comes straight back when the new session opens');
  assert.strictEqual(barsAllowedInHour(ON_OFFHOURS, CST(2026, 12, 4, 17, 0)), 0, 'after Friday close');
});

test('a holiday costs nothing even with the switch on — the TVCM-49 lesson', () => {
  // Thanksgiving 2026 cost nine hours of calls on a chart that was not moving.
  for (let h = 0; h < 24; h++) {
    assert.strictEqual(gate.aiAutoAllowed(ON_OFFHOURS, CST(2026, 12, 25, h, 0)), false, `hour ${h}`);
  }
});

// ── Turning itself off ───────────────────────────────────────────────────

test('it turns itself off at the next window start, and says why', () => {
  const setAt = CST(2026, 12, 2, 18, 0);                   // switched on Wed evening
  const s = { aiAnalysisEnabled: true, autoOffHours: true, autoOffHoursSetAt: setAt };
  assert.strictEqual(gate.offHoursShouldStop(s, CST(2026, 12, 2, 23, 0)), null, 'still the evening');
  assert.strictEqual(gate.offHoursShouldStop(s, CST(2026, 12, 3, 7, 29)), null, 'one minute to go');
  const why = gate.offHoursShouldStop(s, CST(2026, 12, 3, 7, 30));
  assert.ok(why, 'at 7:30 the normal window takes over');
  assert.match(why, /7:30|window/i, why);
});

test('it turns itself off when the market closes', () => {
  const setAt = CST(2026, 12, 4, 10, 0);                   // switched on Friday morning
  const s = { aiAnalysisEnabled: true, autoOffHours: true, autoOffHoursSetAt: setAt };
  const why = gate.offHoursShouldStop(s, CST(2026, 12, 4, 16, 1));
  assert.ok(why, 'Friday 16:00 ends the week');
  assert.match(why, /closed|market/i, why);
});

test('with the switch off there is nothing to stop', () => {
  assert.strictEqual(gate.offHoursShouldStop(ON, CST(2026, 12, 3, 9, 0)), null);
  assert.strictEqual(gate.offHoursShouldStop({}, CST(2026, 12, 3, 9, 0)), null);
});

test('a switch with no recorded start time still expires at the next 7:30', () => {
  // A settings file written by an older build, or hand-edited. It must not run for ever.
  const s = { aiAnalysisEnabled: true, autoOffHours: true, autoOffHoursSetAt: null };
  assert.ok(gate.offHoursShouldStop(s, CST(2026, 12, 3, 7, 30)), 'must still stop');
});

// ── Wall-clock arithmetic across the DST boundaries ──────────────────────

test('"the next 7:30" is wall-clock, so it survives spring forward', () => {
  // 2027-03-14 is the Sunday the US moves to CDT at 02:00. Switched on Sunday evening,
  // the next 7:30 CT is Monday morning — 12:30 UTC in CDT, not 13:30.
  const setAt = CDT(2027, 3, 14, 18, 0);
  assert.strictEqual(gate.nextAutoStart(ON, setAt), CDT(2027, 3, 15, 7, 30));
});

test('and autumn fall back', () => {
  // 2026-11-01 is the Sunday the US returns to CST at 02:00.
  const setAt = CST(2026, 11, 1, 18, 0);
  assert.strictEqual(gate.nextAutoStart(ON, setAt), CST(2026, 11, 2, 7, 30));
});

test('switched on before 7:30 the same morning, it stops that morning', () => {
  const setAt = CST(2026, 12, 2, 3, 0);
  assert.strictEqual(gate.nextAutoStart(ON, setAt), CST(2026, 12, 2, 7, 30));
});

test('switched on exactly at 7:30 it runs to the NEXT one, not instantly', () => {
  // Otherwise flipping the switch inside the window would cancel it the same second.
  const setAt = CST(2026, 12, 2, 7, 30);
  assert.strictEqual(gate.nextAutoStart(ON, setAt), CST(2026, 12, 3, 7, 30));
});
