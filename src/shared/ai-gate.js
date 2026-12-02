'use strict';

/**
 * When TVCM may spend money on an LLM.
 *
 * Jim's recommendation scorecard was below break-even and the Anthropic bill was
 * climbing, so on 2026-11-17 he cut the spending — but **not to zero** (15:59): AI
 * analysis runs **automatically 07:30–16:30 CT on trading days** and is **manual the rest
 * of the time**. TVCM-44 built the first version of that instruction, which said off
 * entirely; this is the one he actually asked for.
 *
 * The distinction that matters is not on/off, it is **who asked**:
 *
 *   AUTOMATIC — the scheduler, on bar close. Costs money without anybody deciding to
 *   spend it, so it is confined to the window. Outside it the scheduler makes no call
 *   at all; it does not queue one, it does not make one late.
 *
 *   MANUAL — the Refresh button, in the panel or the tray. Always allowed, because Jim
 *   pressing it IS the decision to spend. One press, one analysis.
 *
 * The P&L half of the app — live feed, menu bar, Order History window, corrections — has
 * never made an LLM call and is untouched by any of this.
 *
 * Pure: no Electron, no network, no settings file and no clock of its own — the caller
 * passes what it has, so the same rules can be tested in milliseconds, across a DST
 * boundary, without waiting for one.
 */

/** Shown wherever commentary would have been, when AI is switched off entirely. */
const AI_OFF_MESSAGE = 'AI analysis is off';

/** The longer form, for a status line or a thrown error. */
const AI_OFF_REASON =
  'AI analysis is off — turn it on in Settings if you want chart commentary again';

/** Raised when something asks for an analysis while AI is off. */
const AI_OFF_CODE = 'TVCM-AI-OFF';

/** Raised when the SCHEDULER asks for one outside the automatic window. */
const AI_OUTSIDE_WINDOW_CODE = 'TVCM-AI-OUTSIDE-WINDOW';

/** Logged when automatic off-hours analysis switches itself off (TVCM-61). */
const OFF_HOURS_STOPPED_CODE = 'TVCM-AI-OFFHOURS-STOPPED';

const cme = require('./cme-calendar.js');

/** The window's defaults, in America/Chicago, as Jim gave them. */
const DEFAULT_AUTO_START = '07:30';
const DEFAULT_AUTO_END   = '16:30';

/** "HH:MM" as minutes past midnight, or null when it is not a time at all. */
function parseHhMm(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text == null ? '' : text).trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** "7:30" from "07:30", for a sentence rather than a field. */
function spokenTime(text) {
  const mins = parseHhMm(text);
  if (mins === null) return String(text);
  const h24 = Math.floor(mins / 60), m = mins % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')}`;
}

/**
 * The Chicago wall clock at an instant, as {minutes, weekday}. Read through the calendar
 * rather than by subtracting an offset, so it is right on both sides of a DST change.
 */
function chicagoClock(now) {
  const at = new Date(now == null ? Date.now() : now);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', hour12: false,
    hour: '2-digit', minute: '2-digit', weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(at);
  const get = (type) => (parts.find(p => p.type === type) || {}).value;
  const hour = Number(get('hour')) % 24;      // en-US can render midnight as 24
  const minute = Number(get('minute'));
  const names = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    minutes: hour * 60 + minute,
    weekday: names[get('weekday')],
    // The CALENDAR date in Chicago, which is what the holiday table is keyed by. Read
    // from the same formatToParts call so it cannot disagree with the clock beside it.
    date: `${get('year')}-${get('month')}-${get('day')}`,
  };
}

/** The window as configured, falling back to Jim's defaults when a field is unusable. */
function autoWindow(settings) {
  const s = settings || {};
  const start = parseHhMm(s.aiAutoWindowStart) === null ? DEFAULT_AUTO_START : s.aiAutoWindowStart;
  const end   = parseHhMm(s.aiAutoWindowEnd)   === null ? DEFAULT_AUTO_END   : s.aiAutoWindowEnd;
  return { start, end, startMinutes: parseHhMm(start), endMinutes: parseHhMm(end) };
}

/** Mon–Fri in Chicago. Says nothing about holidays — `isTradingDay` is the whole rule. */
function isTradingWeekday(now) {
  const d = chicagoClock(now).weekday;
  return d >= 1 && d <= 5;
}

/**
 * A day CME equity-index futures actually trade: a weekday that is not a full close.
 *
 * TVCM-46 had only the weekday half, so on Thursday 2026-11-26 — Thanksgiving, with the
 * exchange shut — TVCM analysed a chart that was not moving, bar after bar, for nine
 * hours, and paid for every one. An early close is still a trading day; it just ends
 * sooner, which `insideAutoWindow` handles.
 */
function isTradingDay(now) {
  if (!isTradingWeekday(now)) return false;
  return !cme.isFullClose(chicagoClock(now).date);
}

/**
 * Inside the automatic window: at or after the start and STRICTLY BEFORE the end, so
 * "07:30–16:30" means the 07:30 bar is analysed and the 16:30 one is not.
 *
 * On a CME early close the end is the CLOSE, not the configured 16:30 — there is nothing
 * to analyse after the exchange has stopped, and the window is a spending limit.
 */
function insideAutoWindow(settings, now) {
  const w = autoWindow(settings);
  const { minutes, date } = chicagoClock(now);
  const early = cme.earlyCloseMinutes(date);
  const end = early === null ? w.endMinutes : Math.min(w.endMinutes, early);
  return minutes >= w.startMinutes && minutes < end;
}

/**
 * True when TVCM may analyse **on its own**. Everything has to line up: AI is on at all,
 * it is a trading weekday, and the Chicago clock is inside the window.
 */
function aiAutoAllowed(settings, now) {
  if (!aiAllowed(settings)) return false;
  if (!isTradingDay(now)) return false;
  // TVCM-61: with the off-hours switch on, every bar counts — but only while the market
  // is actually trading. The switch can widen the hours; it can never make TVCM analyse a
  // chart that is not moving, which is what the window was there to prevent.
  if (settings && settings.autoOffHours) return marketOpen(now);
  return insideAutoWindow(settings, now);
}

/** True when Jim may ask for one himself. Pressing Refresh IS the decision to spend. */
function aiManualAllowed(settings) {
  return aiAllowed(settings);
}

/**
 * Whether AI is switched on at all. Since TVCM-46 the default is ON, because the
 * spending is bounded by the window rather than by the switch.
 */
function aiAllowed(settings) {
  return !settings || settings.aiAnalysisEnabled !== false;
}

/** The reason to show when AI is off, or null when it is on and there is nothing to say. */
function aiOffReason(settings) {
  return aiAllowed(settings) ? null : AI_OFF_REASON;
}

/** The sentence the panel shows outside the window, naming the hours and what to press. */
function autoWindowText(settings) {
  const w = autoWindow(settings);
  return `Auto-analysis ${spokenTime(w.start)}–${spokenTime(w.end)} CT — press Refresh for an update`;
}

/** One line for a log or a status bar: whether auto is live, and why not when it is not. */
function autoStatusText(settings, now) {
  if (!aiAllowed(settings)) return AI_OFF_MESSAGE;
  if (!isTradingWeekday(now)) return `${autoWindowText(settings)} (weekend)`;
  const { date } = chicagoClock(now);
  if (cme.isFullClose(date)) {
    return `${autoWindowText(settings)} (closed — ${cme.holidayName(date)})`;
  }
  if (!insideAutoWindow(settings, now)) {
    const early = cme.earlyCloseMinutes(date);
    return early === null ? autoWindowText(settings)
      : `${autoWindowText(settings)} (early close ${spokenTime(hhmm(early))} CT — ${cme.holidayName(date)})`;
  }
  return null;
}

/** "12:15" from 735 minutes past midnight, for the sentence above. */
function hhmm(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// TVCM-61 — what mode is TVCM in, and saying so plainly
// ---------------------------------------------------------------------------
//
// Outside the window nothing happened on its own and the panel never said so. A quiet
// panel looks exactly like a broken one — which is how TVCM-59 began — so the mode is
// decided once here and displayed in both the panel strip and the tray.

/** The weekday index at which the futures week ends, and the hours that bound it. */
const SESSION_OPEN_HOUR  = 17;   // Sunday 17:00 CT the week opens
const DAILY_CLOSE_HOUR   = 16;   // 16:00-17:00 CT is the maintenance break

/**
 * Is the futures market actually trading at this instant? The weekly shape (Sun 17:00 CT
 * to Fri 16:00 CT less the daily break) AND the CME calendar, which `session-clock.js`
 * does not know about: a holiday is a weekday on which nothing trades.
 */
function marketOpen(now) {
  const { minutes, weekday, date } = chicagoClock(now);
  const hour = Math.floor(minutes / 60);
  if (cme.isFullClose(date)) return false;
  if (weekday === 6) return false;                               // Saturday
  if (weekday === 0) return hour >= SESSION_OPEN_HOUR;           // Sunday opens at 17:00
  if (weekday === 5 && hour >= DAILY_CLOSE_HOUR) return false;   // Friday shuts at 16:00
  if (hour >= DAILY_CLOSE_HOUR && hour < SESSION_OPEN_HOUR) return false;  // daily break
  const early = cme.earlyCloseMinutes(date);
  if (early !== null && minutes >= early) return false;          // the day ended sooner
  return true;
}

/** Why the market is shut, in words Jim can act on, or null while it is trading. */
function marketClosedWhy(now) {
  const { minutes, weekday, date } = chicagoClock(now);
  const hour = Math.floor(minutes / 60);
  if (cme.isFullClose(date)) return cme.holidayName(date) || 'holiday';
  if (weekday === 6) return 'weekend';
  if (weekday === 0 && hour < SESSION_OPEN_HOUR) return 'weekend';
  if (weekday === 5 && hour >= DAILY_CLOSE_HOUR) return 'weekend';
  if (hour >= DAILY_CLOSE_HOUR && hour < SESSION_OPEN_HOUR) return 'daily break';
  const early = cme.earlyCloseMinutes(date);
  if (early !== null && minutes >= early) {
    return `early close ${spokenTime(hhmm(early))} CT — ${cme.holidayName(date) || 'early close'}`;
  }
  return null;
}

/** The Chicago wall-clock time the automatic window ends today, as minutes past midnight. */
function autoEndMinutes(settings, now) {
  const w = autoWindow(settings);
  const early = cme.earlyCloseMinutes(chicagoClock(now).date);
  return early === null ? w.endMinutes : Math.min(w.endMinutes, early);
}

/** "9:17 AM CT" for an instant, or a plain phrase when there is nothing to show. */
function clockLabel(at) {
  if (at === null || at === undefined || !Number.isFinite(Number(at))) return 'none yet';
  const { minutes } = chicagoClock(Number(at));
  const h24 = Math.floor(minutes / 60), m = minutes % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h24 < 12 ? 'AM' : 'PM'} CT`;
}

/**
 * The one description of TVCM's analysis mode, for the panel strip and the tray.
 *
 * `extra.lastAnalysisAt` is an epoch-ms instant, shown in every mode because "when did
 * this last update" is the question a quiet panel raises.
 */
function describeMode(settings, now, extra) {
  const ex = extra || {};
  const offHoursOn = !!(settings && settings.autoOffHours);
  const lastAnalysisText = clockLabel(ex.lastAnalysisAt);
  const base = { autoOffHours: offHoursOn, lastAnalysisText,
                 callsText: typeof ex.callsText === 'string' ? ex.callsText : '',
                 manualAllowed: aiManualAllowed(settings), canAutoOffHours: false };

  if (!aiAllowed(settings)) {
    return { ...base, mode: 'off', manualAllowed: false,
             headline: 'AI ANALYSIS OFF · nothing is sent to a provider' };
  }
  const why = marketClosedWhy(now);
  if (why !== null) {
    return { ...base, mode: 'closed', headline: `MARKET CLOSED · ${why} · Refresh still works` };
  }
  if (isTradingDay(now) && insideAutoWindow(settings, now)) {
    const end = spokenTime(hhmm(autoEndMinutes(settings, now)));
    const ampm = autoEndMinutes(settings, now) < 720 ? 'AM' : 'PM';
    return { ...base, mode: 'auto', headline: `AUTO · every bar · until ${end} ${ampm} CT` };
  }
  if (offHoursOn) {
    const w = autoWindow(settings);
    const start = `${spokenTime(w.start)} ${w.startMinutes < 720 ? 'AM' : 'PM'}`;
    return { ...base, mode: 'auto-offhours', canAutoOffHours: true,
             headline: `AUTO off-hours ON · every bar · turns off at ${start}` };
  }
  return { ...base, mode: 'manual', canAutoOffHours: true,
           headline: 'MANUAL (off-hours) · press Refresh — or turn on Auto off-hours' };
}

/** The same state as one line for the tray menu. */
function trayModeLine(settings, now, extra) {
  const m = describeMode(settings, now, extra);
  return `${m.headline} · last ${m.lastAnalysisText}`.replace(/\s+/g, ' ').trim();
}

/** The epoch instant of a Chicago wall-clock time, correct on both sides of a DST change. */
function chicagoInstant(dateText, minutes) {
  const [y, m, d] = dateText.split('-').map(Number);
  const hh = Math.floor(minutes / 60), mm = minutes % 60;
  // CDT is UTC-5, CST is UTC-6. Try both and keep the one that reads back correctly;
  // 07:30 never falls inside the 02:00-03:00 transition, so exactly one will.
  for (const offset of [5, 6]) {
    const guess = Date.UTC(y, m - 1, d, hh + offset, mm);
    const c = chicagoClock(guess);
    if (c.date === dateText && c.minutes === minutes) return guess;
  }
  return Date.UTC(y, m - 1, d, hh + 6, mm);
}

/** The calendar day after a YYYY-MM-DD string. */
function dayAfter(dateText) {
  const [y, m, d] = dateText.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

/**
 * The next time the automatic window opens, strictly after `fromMs`.
 *
 * Wall-clock, not "+24 hours": across a DST change those differ by an hour, and this is
 * the instant the off-hours switch turns itself off at.
 */
function nextAutoStart(settings, fromMs) {
  const startMinutes = autoWindow(settings).startMinutes;
  let date = chicagoClock(fromMs).date;
  for (let i = 0; i < 9; i++) {
    const at = chicagoInstant(date, startMinutes);
    if (at > fromMs) return at;
    date = dayAfter(date);
  }
  return null;
}

/**
 * Should automatic off-hours analysis switch itself off right now, and why?
 *
 * Two stops, both about not spending money unattended. At one call per bar a switch left
 * on from Sunday evening to Friday afternoon is tens of thousands of calls, so it ends at
 * the next window start — where the normal hours take over — and whenever CME shuts.
 * Returns the reason, or null to keep running.
 */
function offHoursShouldStop(settings, now) {
  if (!settings || !settings.autoOffHours) return null;
  if (!marketOpen(now)) return 'the market closed';
  const setAt = Number(settings.autoOffHoursSetAt);
  // A settings file with no recorded start — an older build, or hand-edited — must still
  // expire. Treating it as "switched on a moment ago" would let it run for ever.
  const from = Number.isFinite(setAt) ? setAt : 0;
  const due = nextAutoStart(settings, from);
  if (due !== null && now >= due) {
    const w = autoWindow(settings);
    return `the ${spokenTime(w.start)} ${w.startMinutes < 720 ? 'AM' : 'PM'} window took over`;
  }
  return null;
}

module.exports = {
  AI_OFF_MESSAGE, AI_OFF_REASON, AI_OFF_CODE, AI_OUTSIDE_WINDOW_CODE, OFF_HOURS_STOPPED_CODE,
  DEFAULT_AUTO_START, DEFAULT_AUTO_END,
  parseHhMm, spokenTime, chicagoClock, autoWindow, isTradingWeekday, isTradingDay,
  insideAutoWindow,
  aiAllowed, aiAutoAllowed, aiManualAllowed, aiOffReason, autoWindowText, autoStatusText,
  marketOpen, marketClosedWhy, autoEndMinutes, clockLabel, describeMode, trayModeLine,
  chicagoInstant, dayAfter, nextAutoStart, offHoursShouldStop,
};
