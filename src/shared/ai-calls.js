'use strict';

/**
 * What today's analyses cost, in calls (TVCM-61).
 *
 * The off-hours switch can multiply a day's AI calls several times over — the overnight
 * session is longer than the day session — so the count belongs in front of Jim rather
 * than in a log. In-window and off-hours are counted separately because they are the two
 * decisions he can make independently: the window is a standing setting, the switch is a
 * thing he turns on for an evening.
 *
 * Per CHICAGO calendar day, the clock everything else in TVCM uses, and it rolls over on
 * its own rather than needing anything to notice midnight.
 *
 * Pure: the main process owns the file this is read from and written to.
 */

const { chicagoClock } = require('./ai-gate.js');

/** A fresh tally with nothing counted yet. */
function emptyLog() {
  return { date: null, inWindow: 0, offHours: 0 };
}

/** The Chicago calendar date of an instant — the key the tally is kept under. */
function dayOf(now) {
  return chicagoClock(now).date;
}

/** A readable log, whatever was on disk. */
function safeLog(log) {
  if (!log || typeof log !== 'object') return emptyLog();
  const date = typeof log.date === 'string' ? log.date : null;
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0);
  return { date, inWindow: n(log.inWindow), offHours: n(log.offHours) };
}

/** Today's counts, or zeroes when the tally on disk is from another day. */
function todayCounts(log, now) {
  const l = safeLog(log);
  if (l.date !== dayOf(now)) return { inWindow: 0, offHours: 0 };
  return { inWindow: l.inWindow, offHours: l.offHours };
}

/** Add one call to the right bucket, starting a new day when the date has turned. */
function record(log, now, inWindow) {
  const today = dayOf(now);
  const l = safeLog(log);
  const base = l.date === today ? l : { date: today, inWindow: 0, offHours: 0 };
  return {
    date: today,
    inWindow: base.inWindow + (inWindow ? 1 : 0),
    offHours: base.offHours + (inWindow ? 0 : 1),
  };
}

/** The strip's line. Off-hours is only mentioned when there are some, to avoid clutter. */
function describeCalls(log, now) {
  const { inWindow, offHours } = todayCounts(log, now);
  return offHours > 0
    ? `AI today: ${inWindow} in-window · ${offHours} off-hours`
    : `AI today: ${inWindow}`;
}

module.exports = { emptyLog, dayOf, safeLog, todayCounts, record, describeCalls };
