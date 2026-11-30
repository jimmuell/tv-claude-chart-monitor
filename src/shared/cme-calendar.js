'use strict';

/**
 * When CME equity-index futures are shut, or close early.
 *
 * TVCM-46 confined automatic AI analysis to 07:30–16:30 CT on "trading days", and
 * `isTradingWeekday()` meant Mon–Fri and nothing else. So on Thursday 2026-11-26 — US
 * Thanksgiving, with CME equity index closed — TVCM spent money analysing a chart that
 * was not moving, bar after bar, for nine hours. It then ran past the 12:00 CT early
 * close the following day as well.
 *
 * The dates here are the **published CME holiday calendar**, not anything TVCM measured
 * against a live session. Two honest caveats:
 *
 *   1. The early-close TIMES are **12:00 CT across the board** for Equity Index, which
 *      TVCM-54 verified against CME's own 2026 advisories ("Thanksgiving Holiday
 *      Settlement Times 2026" and the Christmas equivalent: Equity & Crypto settle
 *      12:00:00 CT). This table previously carried 12:15 for Christmas Eve, which would
 *      have let the scheduler spend for fifteen minutes after the exchange had stopped.
 *   2. Observed dates. CME moves a Saturday or Sunday holiday to the adjacent weekday,
 *      which is why 2026-07-03 appears rather than 07-04, and 2027-12-24 rather than
 *      12-25. A test asserts no entry here falls on a weekend, because a weekend entry
 *      is how an observed date gets worked out wrong.
 *
 * **Thanksgiving is an EARLY CLOSE, not a full close** — TVCM-49 got this wrong and it
 * cost a whole trading morning of suppressed analysis. Two independent sources: Jim's own
 * AMP account has a filled order at 2026-11-26 11:38:13 CT (so the market was open), and
 * CME's 2026 advisory gives Equity a 12:00:00 CT settlement that Thursday, which exists
 * only because the session traded. Globex halts at 12:00 CT and reopens at 17:00.
 *
 * `COVERED_THROUGH` exists so a stale calendar can be noticed rather than silently
 * behaving as though every day after it is an ordinary trading day.
 *
 * Pure: no Electron, no network, no settings and no clock of its own.
 */

/** The last date this table knows anything about. Past it, every day reads as ordinary. */
const COVERED_THROUGH = '2027-12-31';

/** Days CME equity-index futures do not trade at all. No automatic analysis, all day. */
const FULL_CLOSES = {
  '2026-01-01': "New Year's Day",
  '2026-04-03': 'Good Friday',
  '2026-12-25': 'Christmas Day',
  '2027-01-01': "New Year's Day",
  '2027-03-26': 'Good Friday',
  // 2027-12-25 is a Saturday, so Christmas is observed on Friday the 24th.
  '2027-12-24': 'Christmas Day (observed)',
  // 2028-01-01 is a Saturday, so New Year's is observed on Friday 2027-12-31.
  '2027-12-31': "New Year's Day (observed)",
};

/**
 * Days that trade a shortened session, as Chicago wall-clock minutes past midnight.
 * The automatic window ends at the close rather than at its configured 16:30.
 */
const EARLY_CLOSES = {
  '2026-01-19': { minutes: 12 * 60,      name: 'Martin Luther King Jr. Day' },
  '2026-02-16': { minutes: 12 * 60,      name: "Presidents' Day" },
  '2026-05-25': { minutes: 12 * 60,      name: 'Memorial Day' },
  '2026-06-19': { minutes: 12 * 60,      name: 'Juneteenth' },
  '2026-07-03': { minutes: 12 * 60,      name: 'Independence Day (observed)' },
  '2026-09-07': { minutes: 12 * 60,      name: 'Labor Day' },
  '2026-11-26': { minutes: 12 * 60,      name: 'Thanksgiving Day' },
  '2026-11-27': { minutes: 12 * 60,      name: 'the day after Thanksgiving' },
  '2026-12-24': { minutes: 12 * 60,      name: 'Christmas Eve' },
  '2027-01-18': { minutes: 12 * 60,      name: 'Martin Luther King Jr. Day' },
  '2027-02-15': { minutes: 12 * 60,      name: "Presidents' Day" },
  '2027-05-31': { minutes: 12 * 60,      name: 'Memorial Day' },
  // 2027-06-19 is a Saturday, so Juneteenth is observed on Friday the 18th.
  '2027-06-18': { minutes: 12 * 60,      name: 'Juneteenth (observed)' },
  // 2027-07-04 is a Sunday, so Independence Day is observed on Monday the 5th.
  '2027-07-05': { minutes: 12 * 60,      name: 'Independence Day (observed)' },
  '2027-09-06': { minutes: 12 * 60,      name: 'Labor Day' },
  '2027-11-25': { minutes: 12 * 60,      name: 'Thanksgiving Day' },
  '2027-11-26': { minutes: 12 * 60,      name: 'the day after Thanksgiving' },
  '2027-12-23': { minutes: 12 * 60,      name: 'the day before Christmas Eve' },
};

/** A "YYYY-MM-DD" string, or null for anything that is not one. */
function dateKey(date) {
  const s = String(date == null ? '' : date);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/** True when the calendar has an opinion about this date at all. */
function covers(date) {
  const d = dateKey(date);
  return !!d && d <= COVERED_THROUGH;
}

/** True when CME equity-index futures do not trade on this date. */
function isFullClose(date) {
  const d = dateKey(date);
  return !!d && Object.prototype.hasOwnProperty.call(FULL_CLOSES, d);
}

/** Chicago minutes past midnight at which this date closes early, or null when it does not. */
function earlyCloseMinutes(date) {
  const d = dateKey(date);
  if (!d) return null;
  const row = EARLY_CLOSES[d];
  return row ? row.minutes : null;
}

/** What the day is called, for the sentence a person reads. Null on an ordinary day. */
function holidayName(date) {
  const d = dateKey(date);
  if (!d) return null;
  if (FULL_CLOSES[d]) return FULL_CLOSES[d];
  return EARLY_CLOSES[d] ? EARLY_CLOSES[d].name : null;
}

module.exports = {
  COVERED_THROUGH, FULL_CLOSES, EARLY_CLOSES,
  covers, isFullClose, earlyCloseMinutes, holidayName,
};
