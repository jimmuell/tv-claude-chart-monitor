'use strict';

// GYM-PANEL-SHELL — what the cleaner main panel shows, decided outside the component tree.
//
// Jim chose layout B ("coach first") on 13 December: the panel opens on what it has to say,
// and the chart detail goes behind buttons. Nothing is deleted — every old section still
// renders, just inside a button's area — and a "Classic panel" setting brings the old layout
// back exactly, as a safety net.
//
// TVCM has no React harness, so the layout rules live here and the component renders them,
// the same arrangement pnl-view.mjs and gym-strip-view.mjs use.

const { test, before } = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const url    = require('url');

let shell;
before(async () => {
  shell = await import(url.pathToFileURL(
    path.join(__dirname, '../../src/shared/gym-panel-shell.mjs')).href);
});

const snap = (over) => ({
  netPnl: 142.5, tradeCount: 4, accountType: 'paper',
  openPosition: null, unrealizedPnl: 0, dataAvailable: true, ...over,
});

// ── The buttons ───────────────────────────────────────────────────────

test('there are four buttons, in the order Jim chose', () => {
  assert.deepStrictEqual(shell.BUTTONS.map(b => b.key),
    ['chart', 'patterns', 'reports', 'settings']);
  assert.deepStrictEqual(shell.BUTTONS.map(b => b.label),
    ['Chart read', 'Patterns', 'Reports', 'Settings']);
});

test('nothing is open by default — the panel opens on the coach, not on detail', () => {
  assert.strictEqual(shell.openSection(null), null);
  assert.strictEqual(shell.nextOpen(null, 'chart'), 'chart');
});

test('clicking the open button closes it again', () => {
  assert.strictEqual(shell.nextOpen('chart', 'chart'), null);
  assert.strictEqual(shell.nextOpen('chart', 'patterns'), 'patterns',
    'and clicking another swaps rather than stacking');
});

test('Reports is not a section — it opens the P&L window', () => {
  const reports = shell.BUTTONS.find(b => b.key === 'reports');
  assert.strictEqual(reports.opens, 'window');
  for (const k of ['chart', 'patterns']) {
    assert.strictEqual(shell.BUTTONS.find(b => b.key === k).opens, 'section');
  }
  assert.strictEqual(shell.BUTTONS.find(b => b.key === 'settings').opens, 'view');
});

test('every button is big enough to hit from a phone over RustDesk', () => {
  assert.ok(shell.MIN_TOUCH_PX >= 44, 'Jim drives this from a treadmill');
});

// ── Which old section lives behind which button ───────────────────────

test('every old section still has a home — none was dropped', () => {
  const homes = Object.values(shell.SECTION_GROUPS).flat();
  for (const section of shell.ALL_SECTIONS) {
    assert.ok(homes.includes(section), `${section} has nowhere to live`);
  }
  assert.strictEqual(new Set(homes).size, homes.length, 'and none lives in two places');
});

test('the pattern sections are behind Patterns, the rest behind Chart read', () => {
  assert.deepStrictEqual(shell.SECTION_GROUPS.patterns, ['patterns', 'todaysPatterns']);
  for (const s of ['bestSetup', 'levels', 'details', 'tradePlan', 'whatNow', 'bottomLine',
                   'verdict']) {
    assert.ok(shell.SECTION_GROUPS.chart.includes(s), `${s} should be under Chart read`);
  }
});

test('a section is shown only when its group is the open one', () => {
  assert.strictEqual(shell.showsSection('chart', 'levels'), true);
  assert.strictEqual(shell.showsSection('patterns', 'levels'), false);
  assert.strictEqual(shell.showsSection(null, 'levels'), false, 'nothing open, nothing shown');
  assert.strictEqual(shell.showsSection('all', 'levels'), true, 'classic shows everything');
  assert.strictEqual(shell.showsSection('all', 'patterns'), true);
});

// ── The one compact line ──────────────────────────────────────────────

test("the compact line is today's money, the position and the trade count", () => {
  const line = shell.todayLine(snap());
  assert.strictEqual(line.net, '+$142.50');
  assert.strictEqual(line.tone, 'win');
  assert.match(line.trades, /4 trades/);
  assert.strictEqual(line.position, 'Flat');
});

test('a losing day is marked as one', () => {
  const line = shell.todayLine(snap({ netPnl: -155.9 }));
  assert.strictEqual(line.net, '-$155.90');
  assert.strictEqual(line.tone, 'loss');
});

test('an open position shows its size, direction and open P&L', () => {
  const line = shell.todayLine(snap({
    openPosition: { side: 'long', qty: 5 }, unrealizedPnl: 62.5 }));
  assert.match(line.position, /long 5/i);
  assert.match(line.position, /\+\$62\.50/);
});

test('an open position with no P&L yet does not invent one', () => {
  const line = shell.todayLine(snap({ openPosition: { side: 'short', qty: 10 },
                                      unrealizedPnl: null }));
  assert.match(line.position, /short 10/i);
  assert.ok(!/\$/.test(line.position.replace(/short 10/i, '')), line.position);
});

test('one trade reads as one trade, and none reads as none', () => {
  assert.match(shell.todayLine(snap({ tradeCount: 1 })).trades, /^1 trade$/);
  assert.match(shell.todayLine(snap({ tradeCount: 0 })).trades, /no trades/i);
});

test('with no reading at all the line says so rather than showing zeros', () => {
  const line = shell.todayLine(snap({ dataAvailable: false }));
  assert.strictEqual(line.net, '—');
  assert.match(line.position, /not reading|unknown/i);
  assert.strictEqual(line.tone, 'none');
});

test('a missing snapshot is handled, not thrown on', () => {
  for (const bad of [null, undefined, {}]) {
    const line = shell.todayLine(bad);
    assert.strictEqual(typeof line.net, 'string');
    assert.ok(line.net.length > 0);
  }
});

test("the money comes from the session the tray shows, not the panel's own snapshot", () => {
  // PnlSnapshot.netPnl is TradingView's CUMULATIVE DOM reading. On a day with no trades it
  // read +$4,261.25 beside "no trades yet" — a day's profit that had not happened.
  const cumulative = snap({ netPnl: 4261.25, tradeCount: 0 });
  const session = { session: { netPnl: 0, roundTrips: 0 } };
  const line = shell.todayLine(cumulative, session);
  assert.strictEqual(line.net, '+$0.00', "today's net, not the record's");
  assert.match(line.trades, /no trades yet/);
});

test('a real session total is shown as it stands', () => {
  const line = shell.todayLine(snap(), { session: { netPnl: 1456.05, roundTrips: 265 } });
  assert.strictEqual(line.net, '+$1,456.05');
  // roundTrips is contract-sides / 2, NOT a count of trades: 45 trades of 5 lots is 265 of
  // these. TVCM calls them "RT" everywhere else, so the panel does not relabel them.
  assert.match(line.trades, /265 round trips/);
  assert.ok(!/265 trades/.test(line.trades));
});

test('with no session pushed yet it falls back to the snapshot, as before', () => {
  assert.strictEqual(shell.todayLine(snap(), null).net, '+$142.50');
  assert.strictEqual(shell.todayLine(snap()).net, '+$142.50');
});

// ── GYM-SHELL-COUNT: trades, not contracts, and which day they are ────
//
// Chat found this in the prompt-96/97 screenshots: the line read "265 round trips" for
// Friday 2026-12-11. That Friday had 45 trades and 265 contracts (530 contract-sides), so
// "265" is the CONTRACT figure — roundTrips is contract-sides / 2, which on a day of
// multi-lot trades equals contracts, never trades. The line also did not say the figures
// were Friday's while the panel was being read on a Sunday.

/** Friday as the session push describes it, with the day "now" belongs to alongside. */
const friday = (currentSession) => ({
  session: { sessionDate: '2026-12-11', netPnl: 1456.05, roundTrips: 265 },
  currentSession,
});

test('the count is trades from the record, never the session\'s round trips', () => {
  const line = shell.todayLine(snap(), friday('2026-12-11'),
                               { sessionDate: '2026-12-11', trades: 45 });
  assert.strictEqual(line.trades, '45 trades');
  assert.ok(!/265/.test(line.trades), line.trades);
});

test('one trade reads as one trade, and a recorded day with none says so', () => {
  assert.strictEqual(
    shell.todayLine(snap(), friday('2026-12-11'), { sessionDate: '2026-12-11', trades: 1 }).trades,
    '1 trade');
  assert.match(
    shell.todayLine(snap(), friday('2026-12-11'), { sessionDate: '2026-12-11', trades: 0 }).trades,
    /no trades yet/);
});

test("a count for another day is never shown against this one", () => {
  // A stale read must not be drawn on the wrong day; the line falls back to what it can
  // defend instead, which is the session's own round trips, called that.
  const line = shell.todayLine(snap(), friday('2026-12-11'),
                               { sessionDate: '2026-12-10', trades: 36 });
  assert.ok(!/36/.test(line.trades), line.trades);
  assert.match(line.trades, /265 round trips/);
});

test('the trade record holds paper only, so a live session never borrows its count', () => {
  const line = shell.todayLine(snap({ accountType: 'amp_live' }), friday('2026-12-11'),
                               { sessionDate: '2026-12-11', trades: 45 });
  assert.ok(!/45/.test(line.trades), line.trades);
  assert.match(line.trades, /265 round trips/);
});

test('an unreadable count is not a zero', () => {
  for (const bad of [null, undefined, { sessionDate: '2026-12-11', trades: null },
                     { sessionDate: '2026-12-11', trades: 'lots' }]) {
    assert.match(shell.todayLine(snap(), friday('2026-12-11'), bad).trades, /265 round trips/);
  }
});

test('figures from an earlier trading day are prefixed with that day', () => {
  // Read on Sunday, the newest session is Friday's: say so rather than let it read as today.
  const line = shell.todayLine(snap(), friday('2026-12-13'),
                               { sessionDate: '2026-12-11', trades: 45 });
  assert.strictEqual(line.day, 'Fri 12-11');
});

test("today's own figures carry no day prefix", () => {
  assert.strictEqual(shell.todayLine(snap(), friday('2026-12-11'),
                                     { sessionDate: '2026-12-11', trades: 45 }).day, null);
  // With no idea which day it is, the line does not guess one.
  assert.strictEqual(shell.todayLine(snap(), friday(null)).day, null);
  assert.strictEqual(shell.todayLine(snap(), null).day, null);
  assert.strictEqual(shell.todayLine(snap()).day, null);
});

// ── The header ────────────────────────────────────────────────────────

test('the header names the app and which money it is', () => {
  assert.strictEqual(shell.headerOf(snap()).title, 'TradingGYM');
  assert.strictEqual(shell.headerOf(snap()).badge, 'PAPER');
  assert.strictEqual(shell.headerOf(snap({ accountType: 'amp_live' })).badge, 'LIVE');
  assert.strictEqual(shell.headerOf(snap({ accountType: null })).badge, null,
    'an unknown account is not labelled either way');
});

// ── The coach card placeholder ────────────────────────────────────────

test('the coach card has a heading and says it is not filled in yet', () => {
  const card = shell.coachPlaceholder();
  assert.match(card.heading, /coach/i);
  assert.match(card.body, /.+/);
  assert.ok(!/error|broken|TODO/i.test(card.body), card.body);
});

// ── The safety net ────────────────────────────────────────────────────

test('Classic panel is off by default, and turning it on means the old layout', () => {
  assert.strictEqual(shell.CLASSIC_DEFAULT, false);
  assert.strictEqual(shell.groupFor(true, 'chart'), 'all',
    'classic ignores which button is open and shows everything');
  assert.strictEqual(shell.groupFor(false, 'chart'), 'chart');
  assert.strictEqual(shell.groupFor(false, null), null);
});

test('the ready-for-live bar is not built, and is not faked either', () => {
  const keys = shell.BUTTONS.map(b => b.key).join(' ') + JSON.stringify(shell.coachPlaceholder());
  assert.ok(!/ready.?for.?live|scorecard/i.test(keys), 'no placeholder for a later task');
});
