'use strict';

// Where the displayed number comes from when there are two sources: the live feed
// (current session) and the CSV import (past days, and the current session too if Jim
// happened to export mid-session).
//
// The rule that matters: when both have the current session and they disagree, the CSV
// wins, because that is the path reconciled against AMP's statement (TVCM-13). The feed
// is faster, not more authoritative.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const { mergePnl, feedUsable, DISAGREE_TOLERANCE } =
  require(path.join(__dirname, '../../src/shared/pnl-merge.js'));

const CT_OPEN = Date.parse('2026-11-13T20:00:00Z'); // Fri 14:00 CT — trading
const SAT     = Date.parse('2026-11-14T16:00:00Z'); // Sat 10:00 CT — shut
const MIN = 60_000;

/** A session summary in the shape both sources produce. */
function session(date, net, over = {}) {
  return {
    sessionDate: date, fillCount: 10, buys: 5, sells: 5, avgBuy: 7000, avgSell: 7010,
    grossPnl: net + 6, contractSides: 10, roundTrips: 5, fees: 6, netPnl: net,
    openPositionAtStart: 0, openPositionAtEnd: 0, ...over,
  };
}

/** A healthy live-feed state holding the current session. */
function feed(over = {}) {
  return {
    mode: 'live', brokerId: 'amp', available: true, state: 'ok',
    session: session('2026-11-13', 100), currentSession: '2026-11-13',
    executionCount: 10, readAt: CT_OPEN, lastAttemptAt: CT_OPEN,
    errorCode: null, errorMessage: null, reason: null, warn: false, ...over,
  };
}

/** A CSV import state holding the same or an earlier session. */
function csv(over = {}) {
  return {
    session: session('2026-11-13', 100), isFallback: false, currentSession: '2026-11-13',
    importedAt: CT_OPEN - 10 * MIN, fileName: 'amp-order-history-all.csv',
    errorCode: null, errorMessage: null, lastAttemptAt: CT_OPEN - 10 * MIN, ...over,
  };
}

// ── Which source wins ─────────────────────────────────────────────────────

test('they agree: the feed drives the current session and says so', () => {
  const m = mergePnl({ feed: feed(), csv: csv(), now: CT_OPEN });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.session.netPnl, 100);
  assert.strictEqual(m.disagreement, null);
  assert.strictEqual(m.asOf, CT_OPEN, 'as of = the feed\'s last successful read');
  assert.strictEqual(m.warn, false);
});

test('they disagree about TODAY: the feed wins and the difference is reported', () => {
  // TVCM-35 reverses TVCM-26 for the current session only: a mid-session export is a
  // photograph, and letting it win froze Jim's menu bar for a whole session (TVCM-34).
  const m = mergePnl({ feed: feed({ session: session('2026-11-13', 250) }), csv: csv(), now: CT_OPEN });
  assert.strictEqual(m.source, 'feed', 'the live number owns today');
  assert.strictEqual(m.session.netPnl, 250);
  assert.ok(m.exportDiffers, 'the difference must still be visible');
  assert.strictEqual(m.disagreement, null, 'it is no longer a fault');
  assert.strictEqual(m.errorCode, null);
  assert.strictEqual(m.warn, false);
});

test('a rounding-sized difference is not a disagreement', () => {
  const m = mergePnl({ feed: feed({ session: session('2026-11-13', 100.004) }), csv: csv(), now: CT_OPEN });
  assert.strictEqual(m.disagreement, null);
  assert.strictEqual(m.source, 'feed');
  assert.ok(DISAGREE_TOLERANCE > 0 && DISAGREE_TOLERANCE < 0.01, `tolerance=${DISAGREE_TOLERANCE}`);
});

test('a difference just past the tolerance is reported, without taking over the number', () => {
  const m = mergePnl({ feed: feed({ session: session('2026-11-13', 100.02) }), csv: csv(), now: CT_OPEN });
  assert.ok(m.exportDiffers);
  assert.strictEqual(m.session.netPnl, 100.02, 'the feed still owns today');
});

test('feed down: the CSV carries it alone', () => {
  // readAt null because the reader clears it whenever the gate closes.
  const m = mergePnl({ feed: feed({ available: false, session: null, readAt: null, state: 'replay', reason: 'not available in replay' }),
                       csv: csv(), now: CT_OPEN });
  assert.strictEqual(m.source, 'csv');
  assert.strictEqual(m.session.netPnl, 100);
  assert.strictEqual(m.asOf, CT_OPEN - 10 * MIN, 'as of = the CSV import time');
  assert.strictEqual(m.disagreement, null);
});

test('no CSV at all: the feed carries it alone', () => {
  const m = mergePnl({ feed: feed(), csv: { session: null, isFallback: false, currentSession: null,
                                            importedAt: null, errorCode: null, errorMessage: null }, now: CT_OPEN });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.session.netPnl, 100);
});

test('neither has anything: no number is invented', () => {
  const m = mergePnl({
    feed: feed({ available: false, session: null }),
    csv:  { session: null, isFallback: false, currentSession: '2026-11-13', importedAt: null, errorCode: null, errorMessage: null },
    now: CT_OPEN });
  assert.strictEqual(m.source, 'none');
  assert.strictEqual(m.session, null);
  assert.strictEqual(m.asOf, null);
});

// ── The feed only ever owns the CURRENT session ───────────────────────────

test('a feed session that is not the current one is never shown as today', () => {
  const m = mergePnl({
    feed: feed({ session: session('2026-11-12', 999), currentSession: '2026-11-13' }),
    csv: csv(), now: CT_OPEN });
  assert.notStrictEqual(m.session && m.session.netPnl, 999, 'yesterday must not read as today');
  // The feed read today and found nothing for it, so today is a dash rather than a stale
  // export number (TVCM-35).
  assert.strictEqual(m.source, 'none');
});

test('with the market shut the CSV fallback still shows the last session with fills', () => {
  const m = mergePnl({
    feed: feed({ session: null, currentSession: '2026-11-16' }),
    csv:  csv({ session: session('2026-11-13', 896.65), isFallback: true, currentSession: '2026-11-16' }),
    now: SAT });
  assert.strictEqual(m.source, 'csv');
  assert.strictEqual(m.isFallback, true);
  assert.strictEqual(m.session.netPnl, 896.65);
});

test('a CSV fallback is never compared against the feed as if it were today', () => {
  const m = mergePnl({
    feed: feed({ session: session('2026-11-13', 100) }),
    csv:  csv({ session: session('2026-11-12', 7777), isFallback: true }),
    now: CT_OPEN });
  assert.strictEqual(m.disagreement, null, 'different sessions are not a disagreement');
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.session.netPnl, 100);
});

// ── Staleness now applies to the feed ─────────────────────────────────────

test('a feed that stopped reading goes stale, and keeps today as last known', () => {
  const stale = feed({ readAt: CT_OPEN - 31 * MIN });
  assert.strictEqual(feedUsable(stale, CT_OPEN, 30), false);
  const m = mergePnl({ feed: stale, csv: csv(), now: CT_OPEN, staleMinutes: 30 });
  assert.strictEqual(m.feedStale, true);
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.lastKnown, true, 'TVCM-35: an export snapshot of today is never shown');
});

test('the same gap outside market hours is not stale — nothing was happening', () => {
  const quiet = feed({ readAt: SAT - 10 * 60 * MIN, currentSession: '2026-11-16', session: session('2026-11-16', 5) });
  assert.strictEqual(feedUsable(quiet, SAT, 30), true);
});

test('the staleness threshold is the setting, not a constant', () => {
  const f = feed({ readAt: CT_OPEN - 10 * MIN });
  assert.strictEqual(feedUsable(f, CT_OPEN, 5), false);
  assert.strictEqual(feedUsable(f, CT_OPEN, 60), true);
});

test('a feed that has never read is not usable', () => {
  assert.strictEqual(feedUsable(feed({ readAt: null, session: null }), CT_OPEN, 30), false);
  assert.strictEqual(feedUsable(null, CT_OPEN, 30), false);
  assert.strictEqual(feedUsable(undefined, CT_OPEN, 30), false);
});

test('a read error does not drop the feed instantly — it goes stale like anything else', () => {
  const blip = feed({ errorCode: 'TVCM-LF-READ-FAILED', lastAttemptAt: CT_OPEN, readAt: CT_OPEN - 2 * MIN });
  assert.strictEqual(feedUsable(blip, CT_OPEN, 30), true, 'one failed poll must not flip the source');
  const m = mergePnl({ feed: blip, csv: csv(), now: CT_OPEN });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.errorCode, 'TVCM-LF-READ-FAILED', 'but the failure is still reported');
});

// ── The account gate reaches the merged state ─────────────────────────────

test('an account mismatch warns and keeps BOTH sources out of the number', () => {
  // Superseded in TVCM-53: this used to assert `source === 'csv'`, i.e. the export
  // supplied a day while the account could not be read at all. That is what put
  // "Fri 11/13 +$903.31 ⚠" on the menu bar on 2026-11-30 with a fortnight-old figure.
  // The feed was always kept out; now the export is too.
  const m = mergePnl({
    feed: feed({ available: false, session: null, readAt: null, state: 'mismatch', warn: true,
                 errorCode: 'TVCM-LF-ACCOUNT-MISMATCH',
                 reason: 'TradingView is on Paper Trading but Paper mode is off',
                 switchHint: 'Turn Paper mode on, or switch TradingView to AMP Live.' }),
    csv: csv(), now: CT_OPEN });
  assert.strictEqual(m.source, 'none');
  assert.strictEqual(m.session, null);
  assert.strictEqual(m.accountGateShut, true);
  assert.strictEqual(m.warn, true);
  assert.strictEqual(m.errorCode, 'TVCM-LF-ACCOUNT-MISMATCH');
  assert.match(m.errorMessage, /Paper mode/);
  assert.match(m.switchHint, /Turn Paper mode on/);
});

test('replay warns about nothing — it is a normal state', () => {
  const m = mergePnl({
    feed: feed({ available: false, session: null, readAt: null, state: 'replay', warn: false, errorCode: null,
                 reason: 'not available in replay — TradingView is in Bar Replay' }),
    csv: csv(), now: CT_OPEN });
  assert.strictEqual(m.warn, false);
  assert.strictEqual(m.errorCode, null);
  assert.strictEqual(m.source, 'csv');
  assert.match(m.feedReason, /replay/);
});

test('a CSV import failure is reported even when the feed is carrying the number', () => {
  const m = mergePnl({ feed: feed(), csv: csv({ errorCode: 'TVCM-OH-BAD-HEADER', errorMessage: 'missing column Fill quantity' }),
                       now: CT_OPEN });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.errorCode, 'TVCM-OH-BAD-HEADER');
  assert.match(m.errorMessage, /Fill quantity/);
});

test('a feed complaint still surfaces even when an export disagrees about today', () => {
  const m = mergePnl({
    feed: feed({ session: session('2026-11-13', 250), errorCode: 'TVCM-LF-READ-FAILED', errorMessage: 'blip' }),
    csv:  csv({ errorCode: 'TVCM-OI-SKIPPED-ROWS', errorMessage: 'some rows' }),
    now: CT_OPEN });
  assert.strictEqual(m.errorCode, 'TVCM-LF-READ-FAILED');
  assert.ok(m.exportDiffers);
});

// ── Paper and live are never mixed ────────────────────────────────────────

test('a paper feed result can never be merged into a live view', () => {
  const m = mergePnl({ feed: feed({ mode: 'paper' }), csv: csv(), now: CT_OPEN, mode: 'live' });
  assert.strictEqual(m.source, 'csv', 'a paper reading must not reach a live display');
  assert.strictEqual(m.errorCode, 'TVCM-LF-MODE-MISMATCH');
  assert.strictEqual(m.warn, true);
});

test('in paper mode the live CSV never supplies the number', () => {
  const m = mergePnl({ feed: feed({ mode: 'paper', brokerId: 'paper' }), csv: csv(), now: CT_OPEN, mode: 'paper' });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.session.netPnl, 100);
  assert.strictEqual(m.pastSessionsSource, null, 'the AMP CSV holds live money and has no place in paper mode');
});

test('in paper mode with no feed result there is no number at all, not the live one', () => {
  const m = mergePnl({ feed: feed({ mode: 'paper', available: false, session: null }), csv: csv(), now: CT_OPEN, mode: 'paper' });
  assert.strictEqual(m.source, 'none');
  assert.strictEqual(m.session, null, 'showing the live CSV while in paper mode would be the worst possible bug');
});

// ── Back into the shape the three renderers already read ──────────────────

const { mergedToImportState } = require(path.join(__dirname, '../../src/shared/pnl-merge.js'));

test('a feed-sourced view reports the feed as its source and its read time as "as of"', () => {
  const f = feed();
  const m = mergePnl({ feed: f, csv: csv(), now: CT_OPEN });
  const st = mergedToImportState(m, csv(), f);
  assert.strictEqual(st.session.netPnl, 100);
  assert.strictEqual(st.importedAt, CT_OPEN, '"as of" must be the feed read, not the CSV import');
  assert.match(st.fileName, /live feed/);
  assert.strictEqual(st.errorCode, null);
});

test('a CSV-sourced view keeps the file name, so the window still says which export', () => {
  const f = feed({ available: false, session: null, readAt: null });
  const m = mergePnl({ feed: f, csv: csv(), now: CT_OPEN });
  const st = mergedToImportState(m, csv(), f);
  assert.strictEqual(st.fileName, 'amp-order-history-all.csv');
  assert.strictEqual(st.importedAt, CT_OPEN - 10 * MIN);
});

test('an export that disagrees about today does not reach the tray as a fault', () => {
  const f = feed({ session: session('2026-11-13', 250) });
  const m = mergePnl({ feed: f, csv: csv(), now: CT_OPEN });
  const st = mergedToImportState(m, csv(), f);
  assert.strictEqual(st.errorCode, null, 'this is what put a permanent warning on the menu bar');
  assert.strictEqual(st.session.netPnl, 250, 'the live number must be the one shown');
});

test('nothing anywhere flattens to an empty state, not a zero', () => {
  const empty = { session: null, isFallback: false, currentSession: null, importedAt: null,
                  errorCode: null, errorMessage: null };
  const m = mergePnl({ feed: feed({ available: false, session: null }), csv: empty, now: CT_OPEN });
  const st = mergedToImportState(m, empty, feed({ available: false, session: null }));
  assert.strictEqual(st.session, null);
  assert.strictEqual(st.importedAt, null);
});

// ── The feed needs the same "market shut" fallback the CSV has ────────────
// On a Saturday a trader wants Friday's result, not a dash. The CSV path has
// always done this; without it, paper mode — which has no CSV to fall back on —
// shows a dash all weekend even though the account has a history.

test('with the market shut the feed falls back to its newest session', () => {
  const m = mergePnl({
    mode: 'paper',
    feed: feed({ mode: 'paper', brokerId: 'paper', session: null, currentSession: '2026-11-16',
                 fallbackSession: session('2026-11-11', 275), readAt: SAT }),
    csv: csv(), now: SAT });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.session.netPnl, 275);
  assert.strictEqual(m.isFallback, true, 'an earlier session must be flagged as a fallback');
});

// REVERSED in TVCM-39. This test used to assert that an empty current session stayed a
// dash while the market was open, on the reasoning that an earlier number mid-session
// would be read as today's. TVCM-38 measured the opposite: the CSV branch had no such
// gate, so a two-day-old export supplied the menu bar at 17:00 while the feed held the
// complete figure for the session that had just ended — and showed it UNMARKED, which is
// the thing this test was trying to prevent. The protection is now the marking, so the
// assertion is that the number appears AND cannot be mistaken for today's.
test('an empty current session shows the newest day there is, plainly marked', () => {
  const m = mergePnl({
    mode: 'paper',
    feed: feed({ mode: 'paper', brokerId: 'paper', session: null, currentSession: '2026-11-13',
                 fallbackSession: session('2026-11-11', 275), readAt: CT_OPEN }),
    csv: csv(), now: CT_OPEN });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.session.netPnl, 275);
  assert.strictEqual(m.session.sessionDate, '2026-11-11');
  assert.strictEqual(m.isFallback, true,
    'an earlier session mid-session is only safe because it is marked as one');
  assert.notStrictEqual(m.session.sessionDate, m.currentSession,
    'and it must never be presented under the current session\u2019s name');
});

test('a real current session always outranks the fallback', () => {
  const m = mergePnl({
    mode: 'paper',
    feed: feed({ mode: 'paper', brokerId: 'paper', session: session('2026-11-16', 10),
                 currentSession: '2026-11-16', fallbackSession: session('2026-11-11', 275), readAt: SAT }),
    csv: csv(), now: SAT });
  assert.strictEqual(m.session.netPnl, 10);
  assert.strictEqual(m.isFallback, false);
});

test('the feed fallback never overrides the CSV in live mode', () => {
  const m = mergePnl({
    mode: 'live',
    feed: feed({ session: null, currentSession: '2026-11-16', fallbackSession: session('2026-11-11', 275), readAt: SAT }),
    csv:  csv({ session: session('2026-11-13', 896.65), isFallback: true, currentSession: '2026-11-16' }),
    now: SAT });
  assert.strictEqual(m.source, 'csv', 'the export is the record for anything but today');
  assert.strictEqual(m.session.netPnl, 896.65);
});

test('in paper mode the live export file name never reaches the display', () => {
  const m = mergePnl({ mode: 'paper', feed: feed({ mode: 'paper', available: false, session: null }), csv: csv(), now: CT_OPEN });
  const st = mergedToImportState(m, csv(), feed({ mode: 'paper' }));
  assert.strictEqual(st.fileName, null, 'naming the AMP export in a paper view is a leak');
  assert.strictEqual(st.session, null);
});

// ── Never show a different day in the menu bar (TVCM-32 Task 2b) ─────────
// Observed 2026-11-16 09:33 CT: the Mac was disconnected (the iPhone held Jim's
// single AMP connection) and the menu bar fell back to the CSV's last session —
// FRIDAY, +$896.65 — instead of today's last known live result, +$169.30 at
// 08:03. A stale number for today is honest; a different day is not.

const TODAY = '2026-11-13';   // the CT_OPEN fixtures all sit in this session

test('a disconnected feed keeps TODAY rather than falling back to another day', () => {
  const m = mergePnl({
    feed: feed({ readAt: CT_OPEN - 90 * MIN, errorCode: 'TVCM-LF-NOT-CONNECTED',
                 errorMessage: 'WebSocket is not open', lastAttemptAt: CT_OPEN }),
    csv:  csv({ session: session('2026-11-12', 896.65), isFallback: true }),
    now: CT_OPEN, staleMinutes: 30 });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.session.sessionDate, TODAY, 'the menu bar showed a different day');
  assert.strictEqual(m.session.netPnl, 100);
  assert.strictEqual(m.lastKnown, true, 'it must be flagged as last known, not live');
  assert.strictEqual(m.warn, true, 'a number that is not being refreshed must be marked');
});

test('the last-known reason names the disconnection', () => {
  const m = mergePnl({
    feed: feed({ readAt: CT_OPEN - 90 * MIN, errorCode: 'TVCM-LF-NOT-CONNECTED', lastAttemptAt: CT_OPEN }),
    csv:  csv({ session: session('2026-11-12', 1), isFallback: true }), now: CT_OPEN });
  assert.match(m.errorMessage || m.feedReason || '', /disconnect|last known/i);
  assert.strictEqual(m.asOf, CT_OPEN - 90 * MIN, '"as of" must be when it was actually read');
});

test('connected → disconnected → reconnected keeps the same day throughout', () => {
  const connected = mergePnl({ feed: feed(), csv: csv(), now: CT_OPEN });
  assert.strictEqual(connected.source, 'feed');
  assert.strictEqual(connected.lastKnown, false);
  assert.strictEqual(connected.warn, false);

  const dropped = mergePnl({
    feed: feed({ readAt: CT_OPEN - 90 * MIN, errorCode: 'TVCM-LF-NOT-CONNECTED', lastAttemptAt: CT_OPEN }),
    csv: csv({ session: session('2026-11-12', 9999), isFallback: true }), now: CT_OPEN });
  assert.strictEqual(dropped.session.sessionDate, connected.session.sessionDate);
  assert.strictEqual(dropped.lastKnown, true);

  // The export has no current session here, so the recovered feed owns the number
  // outright — otherwise the (correct) disagreement rule would hand it to the export.
  const back = mergePnl({ feed: feed({ session: session(TODAY, 150) }),
                          csv: csv({ session: session('2026-11-12', 9999), isFallback: true }), now: CT_OPEN });
  assert.strictEqual(back.lastKnown, false, 'recovery must clear the marker');
  assert.strictEqual(back.session.netPnl, 150);
  assert.strictEqual(back.warn, false);
});

test('a disconnect that spans the 17:00 session change lets the old day go', () => {
  // Now is inside session 2026-11-16; the feed's last reading is for 2026-11-13.
  const laterSession = Date.parse('2026-11-16T20:00:00Z');   // Mon 14:00 CT
  const m = mergePnl({
    feed: feed({ session: session('2026-11-13', 100), currentSession: '2026-11-16',
                 readAt: laterSession - 20 * 60 * MIN, errorCode: 'TVCM-LF-NOT-CONNECTED' }),
    csv:  csv({ session: session('2026-11-13', 896.65), isFallback: true, currentSession: '2026-11-16' }),
    now: laterSession });
  assert.strictEqual(m.lastKnown, false, 'yesterday is not today\u2019s last known');
  assert.strictEqual(m.source, 'csv', 'once the session ends the export is the record again');
  assert.strictEqual(m.session.netPnl, 896.65);
});

test('even when the export has TODAY, a disconnected feed keeps its own last known', () => {
  const m = mergePnl({
    feed: feed({ readAt: CT_OPEN - 90 * MIN, errorCode: 'TVCM-LF-NOT-CONNECTED' }),
    csv:  csv(),   // has the current session, not a fallback
    now: CT_OPEN });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.lastKnown, true);
});

test('a feed that never read today has nothing to keep', () => {
  const m = mergePnl({
    feed: feed({ session: null, readAt: null, errorCode: 'TVCM-LF-NOT-CONNECTED' }),
    csv:  csv({ session: session('2026-11-12', 896.65), isFallback: true }), now: CT_OPEN });
  assert.strictEqual(m.source, 'csv');
  assert.strictEqual(m.lastKnown, false);
  assert.strictEqual(m.session.netPnl, 896.65);
});

test('last known never crosses modes', () => {
  const m = mergePnl({
    mode: 'live',
    feed: feed({ mode: 'paper', readAt: CT_OPEN - 90 * MIN, errorCode: 'TVCM-LF-NOT-CONNECTED' }),
    csv:  csv({ session: session('2026-11-12', 5), isFallback: true }), now: CT_OPEN });
  assert.strictEqual(m.lastKnown, false, 'a paper reading must never be kept in a live view');
  assert.strictEqual(m.source, 'csv');
});

// ── Today is always the live feed (TVCM-35 Task 1) ───────────────────────
// Jim exported at 12:13 and TVCM-26's "the export wins a disagreement" rule
// pinned the menu bar to that snapshot (+948.90 ⚠) for the rest of the session
// while the feed moved on. That rule was written for an END-OF-DAY export.

test('a mid-session export never overrides today, however much it disagrees', () => {
  const m = mergePnl({
    feed: feed({ session: session(TODAY, 1652.65) }),
    csv:  csv({ session: session(TODAY, 948.90) }),   // the 12:13 snapshot
    now: CT_OPEN });
  assert.strictEqual(m.source, 'feed', 'the export froze the display for a whole session');
  assert.strictEqual(m.session.netPnl, 1652.65);
  assert.strictEqual(m.warn, false, 'a stale export is not a reason to alarm Jim');
});

test('the difference against a mid-session export is still reported, as information', () => {
  const m = mergePnl({
    feed: feed({ session: session(TODAY, 1652.65) }),
    csv:  csv({ session: session(TODAY, 948.90) }), now: CT_OPEN });
  assert.ok(m.exportDiffers, 'the export disagreeing about today is worth saying');
  assert.strictEqual(m.errorCode, null, 'but it is not a fault');
});

test('an export still owns an ENDED day', () => {
  const m = mergePnl({
    feed: feed({ session: null, currentSession: '2026-11-17' }),
    csv:  csv({ session: session('2026-11-13', 896.65), isFallback: true, currentSession: '2026-11-17' }),
    now: Date.parse('2026-11-17T20:00:00Z') });
  assert.strictEqual(m.source, 'csv');
  assert.strictEqual(m.session.netPnl, 896.65);
});

test('feed down: today’s last known, never the export’s snapshot of today', () => {
  const m = mergePnl({
    feed: feed({ readAt: CT_OPEN - 90 * MIN, errorCode: 'TVCM-LF-NOT-CONNECTED', lastAttemptAt: CT_OPEN }),
    csv:  csv({ session: session(TODAY, 948.90) }), now: CT_OPEN, staleMinutes: 30 });
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.lastKnown, true);
  assert.strictEqual(m.session.netPnl, 100, 'the export’s today must not be shown');
});

test('with no feed at all the export may still supply today', () => {
  // The no-live-feed configuration (liveFeedEnabled false) must keep working.
  const m = mergePnl({ feed: null, csv: csv({ session: session(TODAY, 494) }), now: CT_OPEN });
  assert.strictEqual(m.source, 'csv');
  assert.strictEqual(m.session.netPnl, 494);
});

test('once the feed has read today, the export never supplies today again', () => {
  const m = mergePnl({
    feed: feed({ session: null, readAt: CT_OPEN }),        // read fine, genuinely flat
    csv:  csv({ session: session(TODAY, 948.90) }), now: CT_OPEN });
  assert.notStrictEqual(m.source, 'csv');
  assert.strictEqual(m.session, null, 'a flat day is a dash, not a stale export number');
});

test('the menu bar still never shows another day for today', () => {
  const m = mergePnl({
    feed: feed({ readAt: CT_OPEN - 90 * MIN, errorCode: 'TVCM-LF-NOT-CONNECTED' }),
    csv:  csv({ session: session('2026-11-12', 7777), isFallback: true }), now: CT_OPEN });
  assert.strictEqual(m.session.sessionDate, TODAY);
});

// ── An empty new day shows yesterday, marked (TVCM-38 §4 Fix 2 / TVCM-39) ─
//
// At 17:00:00 on 2026-11-16 the session rolled to 2026-11-17 with nothing in it. The feed
// held Monday complete — 78 fills, +$964.15, reconciling to AMP to the cent — and the menu
// bar showed the EXPORT's idea of a session instead, unmarked. These pin both halves:
// the newest day either source has answers, and it is always flagged as a past day.

const NEW_DAY = Date.parse('2026-11-16T23:09:00Z'); // Mon 17:09 CT — the new session, open

test('a new session with nothing in it does not inherit a stale day as today', () => {
  const m = mergePnl({
    feed: feed({ session: null, currentSession: '2026-11-17', readAt: NEW_DAY,
                 fallbackSession: session('2026-11-16', 964.15) }),
    csv:  csv({ session: session('2026-11-13', 896.65), currentSession: '2026-11-16',
                isFallback: true, importedAt: NEW_DAY - 40 * MIN }),
    now: NEW_DAY });
  assert.strictEqual(m.session.sessionDate, '2026-11-16', 'the newest day either source has');
  assert.strictEqual(m.session.netPnl, 964.15);
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.isFallback, true, 'and it must never be shown as if it were today');
});

test('the export still wins when the export has the newer day', () => {
  const m = mergePnl({
    feed: feed({ session: null, currentSession: '2026-11-17', readAt: NEW_DAY,
                 fallbackSession: session('2026-11-11', 275) }),
    csv:  csv({ session: session('2026-11-13', 896.65), currentSession: '2026-11-16',
                isFallback: true, importedAt: NEW_DAY - 40 * MIN }),
    now: NEW_DAY });
  assert.strictEqual(m.source, 'csv', 'newest day wins, whichever source holds it');
  assert.strictEqual(m.session.netPnl, 896.65);
  assert.strictEqual(m.isFallback, true);
});

test('a tie on the date goes to the feed — that is how the phantom won', () => {
  // TVCM-38: the export's only Monday row was a correction, so both sources offered a
  // session dated 2026-11-16 and the export's -$3.00 outranked the feed's +$964.15.
  const m = mergePnl({
    feed: feed({ session: null, currentSession: '2026-11-17', readAt: NEW_DAY,
                 fallbackSession: session('2026-11-16', 964.15) }),
    csv:  csv({ session: session('2026-11-16', -3), currentSession: '2026-11-16',
                isFallback: false, importedAt: NEW_DAY - 40 * MIN }),
    now: NEW_DAY });
  assert.strictEqual(m.session.netPnl, 964.15, 'the live record of the day that just ended');
  assert.strictEqual(m.source, 'feed');
});

test('a past day is marked as a fallback whichever branch chose it', () => {
  // The invariant, not the branch: anything that is not the current session is a fallback.
  const m = mergePnl({
    feed: feed({ available: false, session: null, readAt: null, currentSession: '2026-11-17' }),
    csv:  csv({ session: session('2026-11-13', 896.65), currentSession: '2026-11-17',
                isFallback: false, importedAt: NEW_DAY - 40 * MIN }),
    now: NEW_DAY });
  assert.strictEqual(m.source, 'csv');
  assert.strictEqual(m.isFallback, true, 'the export did not call it a fallback; the merge must');
});

test('a real current session is never marked as a fallback', () => {
  const m = mergePnl({
    feed: feed({ session: session('2026-11-17', 40.25), currentSession: '2026-11-17', readAt: NEW_DAY }),
    csv:  csv({ session: session('2026-11-13', 896.65), currentSession: '2026-11-17', isFallback: true }),
    now: NEW_DAY });
  assert.strictEqual(m.session.netPnl, 40.25);
  assert.strictEqual(m.isFallback, false);
});

test('the first fill of the new session takes the number straight off the fallback', () => {
  const args = (feedOver) => ({
    feed: feed({ currentSession: '2026-11-17', readAt: NEW_DAY,
                 fallbackSession: session('2026-11-16', 964.15), ...feedOver }),
    csv:  csv({ session: session('2026-11-13', 896.65), currentSession: '2026-11-16', isFallback: true }),
    now: NEW_DAY });
  const before = mergePnl(args({ session: null }));
  const after  = mergePnl(args({ session: session('2026-11-17', 40.25) }));
  assert.strictEqual(before.session.sessionDate, '2026-11-16');
  assert.strictEqual(before.isFallback, true);
  assert.strictEqual(after.session.sessionDate, '2026-11-17');
  assert.strictEqual(after.isFallback, false, 'and the marking goes with it');
});

// ── TVCM-53: a shut account gate must not show another day's money ──────
//
// Measured 2026-11-30 (TVCM-51 attempt 3): TradingView was on Paper Trading with Paper
// mode off, so TVCM could read no account at all — and the menu bar showed
// "Fri 11/13 +$903.31 ⚠", the newest day in the CSV export. It is labelled with its day
// and marked, so it is not strictly a lie, but it is a fortnight-old figure occupying
// the one place Jim glances at mid-trade, and it says nothing about the one thing he
// needs to do. When TVCM cannot read the account, the answer is the instruction.

/** A feed reading with the account gate shut, as brokerAvailability() produces it. */
const gateShut = (over) => ({
  mode: 'live', brokerId: 'paper', account: '7151291',
  available: false, state: 'mismatch',
  reason: 'TradingView is on Paper Trading but Paper mode is off',
  switchHint: 'Turn Paper mode on, or switch TradingView to AMP Live.',
  session: null, fallbackSession: null, currentSession: '2026-11-30',
  errorCode: 'TVCM-LF-ACCOUNT-MISMATCH', errorMessage: 'TradingView is on Paper Trading but Paper mode is off',
  readAt: null, lastAttemptAt: Date.parse('2026-11-30T16:47:00Z'), warn: true, ...over,
});

/** An export holding a fortnight-old day, exactly as Jim's does. */
const staleCsv = {
  session: { sessionDate: '2026-11-13', netPnl: 903.31, grossPnl: 1296.25, fees: 392.94,
             contractSides: 666, roundTrips: 333, openPositionAtEnd: 0 },
  isFallback: false, currentSession: '2026-11-30',
  importedAt: Date.parse('2026-11-30T14:46:00Z'), fileName: 'amp-order-history-all.csv',
  errorCode: null, errorMessage: null,
};

test('a shut gate shows no session at all, from either source', () => {
  const m = mergePnl({ feed: gateShut(), csv: staleCsv, now: Date.now(), mode: 'live' });
  assert.strictEqual(m.accountGateShut, true);
  assert.strictEqual(m.session, null, 'a fortnight-old day is not an answer to "which account"');
  assert.strictEqual(m.source, 'none');
  assert.strictEqual(m.errorCode, 'TVCM-LF-ACCOUNT-MISMATCH');
  assert.strictEqual(m.warn, true);
  assert.match(m.switchHint, /Paper mode on|AMP Live/);
});

test('the feed’s own fallback day is suppressed too, not just the export’s', () => {
  const withFallback = gateShut({
    fallbackSession: { sessionDate: '2026-11-27', netPnl: 12, grossPnl: 13, fees: 1,
                       contractSides: 2, roundTrips: 1, openPositionAtEnd: 0 },
  });
  const m = mergePnl({ feed: withFallback, csv: staleCsv, now: Date.now(), mode: 'live' });
  assert.strictEqual(m.session, null);
  assert.strictEqual(m.source, 'none');
});

test('it fires in both directions, and the wording follows the mode', () => {
  // live mode, TradingView on paper
  const a = mergePnl({ feed: gateShut(), csv: staleCsv, now: Date.now(), mode: 'live' });
  assert.strictEqual(a.accountGateShut, true);
  assert.match(a.switchHint, /switch TradingView to AMP Live/i);
  // paper mode, TradingView on AMP — the mirror image
  const b = mergePnl({
    feed: gateShut({ mode: 'paper', brokerId: 'amp',
      reason: 'TradingView is on AMP Live but Paper mode is on',
      switchHint: 'Turn Paper mode off, or switch TradingView to Paper Trading.' }),
    csv: staleCsv, now: Date.now(), mode: 'paper',
  });
  assert.strictEqual(b.accountGateShut, true);
  assert.strictEqual(b.session, null);
  assert.match(b.switchHint, /switch TradingView to Paper Trading/i);
});

test('no broker and an unrecognised broker are shut gates as well', () => {
  for (const [state, code] of [['absent', 'TVCM-LF-NO-BROKER'], ['unknown', 'TVCM-LF-UNKNOWN-BROKER']]) {
    const m = mergePnl({ feed: gateShut({ state, errorCode: code }), csv: staleCsv,
                         now: Date.now(), mode: 'live' });
    assert.strictEqual(m.accountGateShut, true, state);
    assert.strictEqual(m.session, null, state);
  }
});

test('BAR REPLAY is not a shut gate — it is a state, and it keeps the export', () => {
  // brokerAvailability gives replay no errorCode and no warning on purpose: it is normal,
  // not a fault, and nothing is wrong with the day the export is showing.
  const replay = gateShut({ state: 'replay', errorCode: null, errorMessage: null, warn: false,
    reason: 'not available in replay — TradingView is in Bar Replay',
    switchHint: 'Leave Bar Replay to resume the live feed.' });
  const m = mergePnl({ feed: replay, csv: staleCsv, now: Date.now(), mode: 'live' });
  assert.strictEqual(m.accountGateShut, false);
  assert.ok(m.session, 'the export still answers in replay');
  assert.strictEqual(m.session.sessionDate, '2026-11-13');
});

test('a healthy gate is untouched by any of this', () => {
  const ok = { mode: 'live', brokerId: 'amp', available: true, state: 'ok', errorCode: null,
    reason: null, switchHint: null, currentSession: '2026-11-30', readAt: Date.now(),
    session: { sessionDate: '2026-11-30', netPnl: 50, grossPnl: 52, fees: 2,
               contractSides: 4, roundTrips: 2, openPositionAtEnd: 0 },
    fallbackSession: null, warn: false };
  const m = mergePnl({ feed: ok, csv: staleCsv, now: Date.now(), mode: 'live' });
  assert.strictEqual(m.accountGateShut, false);
  assert.strictEqual(m.source, 'feed');
  assert.strictEqual(m.session.netPnl, 50);
});
