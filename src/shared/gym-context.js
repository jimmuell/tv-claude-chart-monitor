'use strict';

/**
 * What TVCM was saying at the moment a trade was entered (GYM-CONTEXT-SNAP).
 *
 * `gym_trades` says what happened and `gym_trade_candles` says what it looked like. This
 * says what Jim could have known — so the coach can tell him "you went long against the
 * AI's bearish read" or "that was in the first five minutes", instead of only "that one
 * lost".
 *
 * **One rule governs everything here: nothing from after the entry.** A read published at
 * 09:31 is not context for a 09:30 entry, however tempting the extra data is; using it
 * would let the coach grade a decision against information the trader did not have. Every
 * lookup below is strictly "the latest thing before".
 *
 * **Time of day deliberately does no zone arithmetic.** The entry stamps already come out
 * of the engine as Chicago wall-clock ("2026-12-11 12:24:14"), so the hour and minute are
 * read straight off the string. Prompt 73 lost half a day to an inverted Chicago→UTC sign;
 * the safest conversion is the one that is not performed. It is also DST-proof by
 * construction — 09:30 CT is 09:30 CT in July and December alike.
 *
 * Pure: no SQLite, no CDP, no Electron. The caller supplies the stored history.
 */

/** When the regular session opens, in minutes past midnight Chicago. */
const SESSION_OPEN_MINUTES = 8 * 60 + 30;   // 08:30 CT

/** The hour, minute and second of a "YYYY-MM-DD HH:MM:SS" Chicago stamp, or null. */
function clockPartsOf(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(stamp || ''));
  if (!m) return null;
  return { hour: Number(m[4]), minute: Number(m[5]), second: Number(m[6]) };
}

/**
 * The time of day a trade was entered, and how far into the regular session it was.
 *
 * `minutesSinceOpen` is negative before 08:30 — an overnight entry is a real thing and
 * saying "-310" is more useful than refusing to answer.
 */
function timeOfDay(entryStamp) {
  const p = clockPartsOf(entryStamp);
  if (!p) return { timeOfDay: null, minutesSinceOpen: null };
  const minutes = p.hour * 60 + p.minute;
  return {
    timeOfDay: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`,
    minutesSinceOpen: minutes - SESSION_OPEN_MINUTES,
  };
}

/**
 * The newest item published STRICTLY BEFORE a moment, from a list carrying epoch-ms times.
 *
 * Shared by every lookup here so the "nothing from after the entry" rule exists once. An
 * item stamped exactly at the entry is excluded: it was not available to decide with.
 */
function latestBefore(items, beforeMs, timeOf) {
  const at = Number(beforeMs);
  if (!Array.isArray(items) || !Number.isFinite(at)) return null;
  let best = null, bestAt = -Infinity;
  for (const it of items) {
    if (!it) continue;
    const t = Number(typeof timeOf === 'function' ? timeOf(it) : it.created_at);
    if (!Number.isFinite(t) || t >= at) continue;
    if (t > bestAt) { bestAt = t; best = it; }
  }
  return best;
}

/** The AI's last word before the entry, with how stale it already was. Null when none. */
function aiReadBefore(recommendations, entryMs) {
  const rec = latestBefore(recommendations, entryMs, r => r.created_at);
  if (!rec) return null;
  const ageMinutes = Math.round((Number(entryMs) - Number(rec.created_at)) / 60_000);
  return {
    verdict:    rec.verdict == null ? null : String(rec.verdict),
    direction:  rec.direction == null ? null : String(rec.direction),
    confidence: rec.confidence == null ? null : Number(rec.confidence),
    structure:  rec.structure == null ? null : String(rec.structure),
    atMs:       Number(rec.created_at),
    ageMinutes,
  };
}

/**
 * The patterns that had completed before the entry, newest first.
 *
 * Taken from hits the detector already produced — this never classifies a candle itself,
 * because `patterns.js` is the one place that decides what a pattern is.
 */
function patternsBefore(hits, entrySeconds, limit) {
  const at = Number(entrySeconds);
  if (!Array.isArray(hits) || !Number.isFinite(at)) return [];
  const want = Number(limit) > 0 ? Math.floor(Number(limit)) : 5;
  return hits
    .filter(h => h && Number.isFinite(Number(h.endTime)) && Number(h.endTime) < at)
    .sort((a, b) => Number(b.endTime) - Number(a.endTime))
    .slice(0, want)
    .map(h => ({
      tag: h.tag || null,
      title: h.title || null,
      signal: h.signal || null,
      endTime: Number(h.endTime),
    }));
}

/**
 * The patterns that had completed before the entry, found by running TVCM's own detector
 * over the bars already saved for this trade (GYM-CONTEXT-MORE).
 *
 * **The bars are truncated before the detector ever sees them.** It is handed only candles
 * that closed strictly before the entry, so the entry candle itself cannot influence what
 * the coach says Jim could have seen. The hits are then filtered through `patternsBefore`
 * as well — belt and braces, so a detector that looked ahead could not smuggle hindsight
 * through either.
 *
 * `scan` is injected rather than required, so `session-patterns.js` stays the one place
 * that decides what a pattern is and this file keeps no copy of that rule.
 *
 * Returns **null when there were no bars to look at** — which is not the same answer as
 * `[]`, "we looked and there was nothing". A coach that cannot tell those apart would call
 * a missing snapshot a clean chart.
 */
function patternsFromBars(bars, entrySeconds, options) {
  const o = options || {};
  const at = Number(entrySeconds);
  const rows = (Array.isArray(bars) ? bars : [])
    .filter(b => b && Number.isFinite(Number(b.time)) && Number(b.time) < at);
  if (!Number.isFinite(at) || rows.length === 0) return null;
  if (typeof o.scan !== 'function') return null;
  try {
    const out = o.scan(rows.slice().sort((a, b) => Number(a.time) - Number(b.time)),
      { sessionDate: o.sessionDate ?? null, outcomeBars: 1 });
    return patternsBefore(out && out.hits, at, o.limit);
  } catch (_e) {
    // A detector that throws costs the patterns, never the rest of the context.
    return null;
  }
}

/** The row stored for one trade's context, with a note for anything that was not available. */
function contextRow(tradeKey, input) {
  const i = input || {};
  const tod = timeOfDay(i.entryStamp);
  const ai = i.aiRead || null;
  // null/undefined means nobody looked; [] means we looked and found none. The two are
  // stored differently on purpose — see patternsFromBars.
  const patterns = Array.isArray(i.patterns) ? i.patterns : null;
  const missing = [];
  if (!tod.timeOfDay) missing.push('entry time unreadable');
  if (!ai) missing.push('no AI read stored before this entry');
  if (patterns === null) missing.push('no bars stored for this trade, so patterns were not looked for');
  else if (patterns.length === 0) missing.push('no completed patterns before this entry');
  return {
    trade_key:          String(tradeKey),
    entry_time_of_day:  tod.timeOfDay,
    minutes_since_open: tod.minutesSinceOpen,
    ai_verdict:         ai ? ai.verdict : null,
    ai_direction:       ai ? ai.direction : null,
    ai_confidence:      ai ? ai.confidence : null,
    ai_structure:       ai ? ai.structure : null,
    ai_at:              ai ? ai.atMs : null,
    ai_age_minutes:     ai ? ai.ageMinutes : null,
    patterns_json:      patterns === null ? null : JSON.stringify(patterns),
    pattern_count:      patterns === null ? null : patterns.length,
    notes:              missing.length ? missing.join('; ') : null,
  };
}

module.exports = {
  SESSION_OPEN_MINUTES,
  clockPartsOf, timeOfDay, latestBefore, aiReadBefore, patternsBefore,
  patternsFromBars, contextRow,
};
