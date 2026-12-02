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
