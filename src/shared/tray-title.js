'use strict';

/**
 * The text in the macOS menu bar. There is no icon beside it: macOS draws a status
 * item's title to the RIGHT of its image and Electron's TitleOptions exposes only
 * `fontType`, so the only way to put the number first is to have nothing before it.
 *
 * Because the title is the whole status item, it must never be empty — an empty
 * title with no image leaves nothing to see or click.
 *
 * Two further rules drive it. First, never show a number the trader could mistake for
 * today's: with no usable import the title is a dash, never "$0.00", because a
 * fake flat day and a real flat day look identical and only one of them is safe
 * to act on. Second, a warning marker when the number cannot be trusted — either the
 * numbers have gone stale *while the market is open* (a stale figure on a Saturday is
 * simply Friday's result and needs no warning), or the most recent import ATTEMPT
 * failed, which is marked at once: a failure that only reached the tooltip left the
 * menu bar showing an old number with nothing to say it had stopped being refreshed.
 */

const { isMarketOpen } = require('./session-clock.js');

/** The dash shown when there is nothing trustworthy to display. */
const NO_DATA_TITLE = 'P&L —';

/** Appended when the number cannot be trusted — stale during trading, or a failed import. */
const STALE_MARKER = ' ⚠';

/**
 * Codes that describe a problem with numbers that ARE current. Everything else means the
 * read failed and what is on screen is the last good result.
 */
const LIVE_FAULT_CODES = new Set(['TVCM-LF-POSITION-MISMATCH']);

/** How much of an error message the tooltip will carry before cutting it short. */
const MAX_TOOLTIP_REASON = 120;

/**
 * Prefixed when TVCM is running on a non-default userData profile. A test copy puts a
 * second tray in the menu bar next to the real one, and three prompts running they were
 * read as the same thing. This makes them impossible to confuse.
 */
const TEST_PREFIX = 'TEST ';

/**
 * Prefixed while Paper mode is on. Paper money and real money render identically
 * otherwise, and the whole point of the menu bar is to be glanced at — so the label goes
 * where the glance lands, not in a tooltip nobody opens mid-trade.
 */
const PAPER_PREFIX = 'PAPER ';

const DEFAULT_STALE_MINUTES = 30;

/**
 * What the menu bar says when the account gate is shut for any reason OTHER than the
 * broker being the wrong one. It names no action, because there is none for Jim to take
 * — TVCM re-reads every five seconds and the tooltip carries the real reason.
 */
const UNREADABLE_INSTRUCTION = "Can't read TradingView — retrying";

/** The missing fill TVCM worked out, as one tooltip line Jim can act on. */
function suggestionLine(s) {
  if (!s || typeof s !== 'object') return null;
  if (typeof s.text === 'string' && s.text.trim() !== '') return s.text;
  const price = s.needsPrice || s.price == null ? '' : ` @ ${s.price}`;
  return `A fill is missing from TradingView's records — suggested: ${s.side} ${s.qty}${price}. ` +
         'Accept it in the Order History & P&L window to price today.';
}

/**
 * macOS tray titles render ANSI colour escapes (Electron documents setTitle as
 * "Support ANSI colors"), which is how a gain reads green and a loss red without
 * drawing an image.
 */
const ANSI = { green: '\u001b[32m', red: '\u001b[31m', reset: '\u001b[0m' };

/** The ANSI colour a net belongs in: green above zero, red below, plain at zero. */
function ansiFor(value) {
  const rounded = Math.round((Number(value) || 0) * 100) / 100;
  if (rounded > 0) return ANSI.green;
  if (rounded < 0) return ANSI.red;
  return '';
}

/**
 * Money with an explicit sign and no thousands separator, e.g. "+$896.65".
 * The sign is taken from the ROUNDED value, so a figure that rounds to zero
 * never renders as the nonsensical "-$0.00".
 */
function formatNet(value) {
  const n = Number(value) || 0;
  const rounded = Math.round(n * 100) / 100;
  return `${rounded < 0 ? '-' : '+'}$${Math.abs(rounded).toFixed(2)}`;
}

/**
 * True when the last import is older than the threshold AND the market is open,
 * which is the only combination where an old number is actually misleading.
 */
function isStale(importedAt, now, staleMinutes) {
  if (importedAt == null) return false;
  const minutes = staleMinutes == null ? DEFAULT_STALE_MINUTES : staleMinutes;
  if (!(minutes > 0)) return false;
  if (!isMarketOpen(now)) return false;
  return (Number(now) - Number(importedAt)) > minutes * 60_000;
}

/** Weekday names, indexed the way the calendar does it. */
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A session date as "Mon 11/16", read straight off the calendar with no conversion. */
function dayLabel(sessionDate) {
  const text = String(sessionDate == null ? '' : sessionDate);
  const [y, m, d] = text.split('-').map(Number);
  if (!y || !m || !d) return text;
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] || '?';
  return `${wd} ${text.slice(5, 7)}/${text.slice(8, 10)}`;
}

/** Whole calendar days from one "YYYY-MM-DD" to another, or null if either is unusable. */
function daysBetween(from, to) {
  const at = (text) => {
    const [y, m, d] = String(text || '').split('-').map(Number);
    return y && m && d ? Date.UTC(y, m - 1, d) : null;
  };
  const a = at(from), b = at(to);
  if (a === null || b === null) return null;
  return Math.round((b - a) / 86_400_000);
}

/**
 * What to call a session that is being shown while a different one is current.
 *
 * A trading session's predecessor is never more than three calendar days back — Friday's
 * session ends on the Friday and Monday's is the next one — so a gap of one to three days
 * is the session that has just ended. Anything longer means days went by without trading,
 * and "just ended" would be false.
 */
function fallbackNote(sessionDate, currentSession) {
  const gap = daysBetween(sessionDate, currentSession);
  const just = gap !== null && gap >= 1 && gap <= 3;
  return `${dayLabel(sessionDate)} — ${just ? 'the session just ended' : 'the last session with fills'}`;
}

/**
 * The two reasons TVCM cannot read TradingView, which need completely different actions
 * and so must never share a sentence.
 *
 *   - the PIPE is down (TVCM-CDP-LOST / TVCM-LF-NOT-CONNECTED): TradingView is not
 *     reachable. TVCM is already reconnecting and Jim need do nothing.
 *   - the BROKER is not connected (TVCM-LF-NO-BROKER-OBJECT): TradingView is reachable
 *     and answering, but is not logged in to AMP. No amount of reconnecting fixes that;
 *     Jim has to press Connect. Usually it is the iPhone holding his single allowed
 *     connection.
 *
 * Before TVCM-41 both arrived as "Last import failed: <code> — <reason>", which told him
 * neither which one it was nor whether he had to do anything.
 */
const PIPE_DOWN_CODES   = new Set(['TVCM-CDP-LOST', 'TVCM-LF-NOT-CONNECTED']);
const BROKER_DOWN_CODES = new Set(['TVCM-LF-NO-BROKER-OBJECT']);

/** A moment as a short Chicago clock reading, e.g. "7:04 PM CT". */
function clockAt(ms) {
  if (ms == null) return null;
  return new Date(Number(ms)).toLocaleTimeString('en-US',
    { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }) + ' CT';
}

/**
 * The one line about the connection, or null when there is nothing wrong with it.
 * The pipe outranks the broker: with no connection, what the broker is doing is unknown.
 */
function connectionNote(opts) {
  const o = opts || {};
  const pipeDown = o.cdpState === 'lost' || PIPE_DOWN_CODES.has(o.errorCode);
  if (pipeDown) {
    const when = clockAt(o.cdpLostAt);
    return `Lost connection to TradingView${when ? ` at ${when}` : ''} — reconnecting`;
  }
  if (BROKER_DOWN_CODES.has(o.errorCode)) {
    return 'TradingView has no broker connected — press Connect in TradingView';
  }
  return null;
}

/**
 * The short menu-bar instruction when TVCM cannot read any account at all.
 *
 * On 2026-11-30 this state put "Fri 11/13 +$903.31 ⚠" on the menu bar — the newest day
 * in an export a fortnight old. It was labelled and marked, so not a lie, but it filled
 * the one place Jim glances at mid-trade with a figure that could not answer the only
 * question that mattered: which account is TradingView on? (TVCM-51 attempt 3, TVCM-53.)
 *
 * Kept short because this is a menu bar, not a dialog — "TV" for TradingView. The whole
 * sentence, in the gate's own mode-aware words, is in the tooltip.
 */
function gateInstruction(opts) {
  const o = opts || {};
  const want = o.paperMode ? 'Paper' : 'AMP Live';
  if (o.gateState === 'absent')   return `Connect ${want}`;
  if (o.gateState === 'unknown')  return 'Unknown broker';
  if (o.gateState === 'mismatch') return `Switch TV to ${want}`;
  // TVCM-65. When the gate is shut because today's fills are short of the broker, TVCM
  // already knows which fill is missing and Jim can accept it in the panel. Telling him
  // to wait would be telling him to wait for something that never happens on its own.
  if (o.feedSuggestion) return 'Fill missing — fix in panel';
  // TVCM-64. Everything else is a read TVCM could not make sense of, and the DEFAULT
  // used to be the switch instruction. On 2026-12-07 Jim's chart was on AMP Live, flat,
  // answering — 103 orders, 500 of 650 history rows — and the feed still hard-failed
  // with TVCM-LF-TRUNCATED, because the capped history could not reach back to a day
  // that starts flat. State 'unreadable'; menu bar "⚠ Switch TV to AMP Live". The one
  // action it asked for was the one guaranteed not to help, and following it would have
  // cost him the live connection mid-session. The reason belongs in the tooltip; the
  // menu bar says what is true of every such state — TVCM is still trying.
  return UNREADABLE_INSTRUCTION;
}

/** The labels that go in front of the number: profile first, then account. */
function titlePrefix(opts) {
  return (opts.isTestProfile ? TEST_PREFIX : '') + (opts.paperMode ? PAPER_PREFIX : '');
}

/**
 * True when the most recent import attempt failed. The watcher clears `errorCode` on
 * every success and sets it on every failure, so a latched code *is* "the last attempt
 * failed" — there is no time threshold and no market-hours gate, because a number that
 * has stopped being refreshed is misleading at any hour.
 */
function hasFailedImport(state) {
  return !!(state && state.errorCode);
}

/** An error message shortened to fit one tooltip line, with an ellipsis when it was cut. */
function shortReason(message) {
  const text = String(message == null ? '' : message).replace(/\s+/g, ' ').trim();
  if (text.length <= MAX_TOOLTIP_REASON) return text;
  return text.slice(0, MAX_TOOLTIP_REASON - 1) + '…';
}

/**
 * Builds the menu-bar title from the import state: a signed net, a warning marker when
 * the import is stale or the last attempt failed, or a dash when there is nothing to show.
 */
function trayTitle(state, options) {
  const opts = options || {};
  const now = opts.now == null ? Date.now() : Number(opts.now);
  const prefix = titlePrefix(opts);
  const failed = hasFailedImport(state);

  // No account can be read. Not a dash and never another day's money: the one thing
  // worth the space is what to do about it (TVCM-53).
  if (opts.accountGateShut) {
    return `${prefix}${STALE_MARKER.trim()} ${gateInstruction(opts)}`;
  }

  // Nothing good to fall back on. The dash already says "do not act on this", but the
  // marker distinguishes "nothing imported yet" from "the import is broken".
  if (!state || !state.session || state.importedAt == null) {
    return prefix + NO_DATA_TITLE + (failed ? STALE_MARKER : '');
  }

  const base = formatNet(state.session.netPnl);
  const warn = failed || isStale(state.importedAt, now, opts.staleMinutes);
  // A past day's number carries its day on the face of the menu bar. TVCM-38: at 17:00 a
  // bare "-$3.00" was read as the new session's result when it belonged to the day before,
  // and the only place that said so was a tooltip nobody opens mid-trade.
  const day = state.isFallback && state.session.sessionDate
    ? `${dayLabel(state.session.sessionDate)} ` : '';
  return prefix + day + (warn ? base + STALE_MARKER : base);
}

/**
 * The title with ANSI colour applied — green for a gain, red for a loss, plain when
 * there is nothing to show. The uncoloured text is always `trayTitle()`, so stripping
 * the escapes can never change what the number says.
 */
function trayTitleColoured(state, options) {
  const plain = trayTitle(state, options);
  // An instruction has no P&L to be green or red about.
  if (options && options.accountGateShut) return plain;
  if (!state || !state.session || state.importedAt == null) return plain;
  const colour = ansiFor(state.session.netPnl);
  return colour ? `${colour}${plain}${ANSI.reset}` : plain;
}

/** Removes ANSI escapes, so a test (or a log line) can read the title as text. */
function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text == null ? '' : text).replace(/\u001b\[[0-9;]*m/g, '');
}

/**
 * Names where the displayed number came from, so "as of" is never ambiguous. The feed's
 * collection is named too: the two brokers keep their fills in different places and
 * reading the wrong one is the failure this whole line exists to make visible.
 */
function sourceLabel(source, feedSource, lastKnown) {
  if (source === 'feed' && lastKnown) return `Last known${feedSource ? ` (${feedSource})` : ''}, as of`;
  if (source === 'feed') return `Live feed${feedSource ? ` (${feedSource})` : ''} read`;
  if (source === 'csv')  return 'From the export, imported';
  return 'Imported';
}

/**
 * One line saying how the broker's own numbers compare with ours.
 *
 * A DIFFERENCE is informational and worded as such: TVCM-31 established that the broker's
 * figure goes absent, freezes and drifts, so it cannot be used to call ours wrong. BLIND
 * is a real fault and is reported through the failure line instead, so it is never said
 * twice.
 */
function crossCheckLine(check) {
  if (!check) return null;
  if (check.state === 'blind')       return null;   // said once, as a failure
  if (check.state === 'ok')          return 'Broker cross-check: OK';
  if (check.state === 'unavailable') return `Broker cross-check: not available — ${shortReason(check.message)}`;
  return `Broker cross-check: for information — ${shortReason(check.message)}`;
}

/** A longer line for the tray tooltip, where there is room to say which session it is. */
function trayTooltip(state, options) {
  const opts = options || {};
  const now = opts.now == null ? Date.now() : Number(opts.now);

  // The account gate is shut: say so, say why, and say what to do. Deliberately before
  // every other branch, so no stale figure can reach the tooltip either (TVCM-53).
  if (opts.accountGateShut) {
    const head = (opts.isTestProfile ? 'TEST PROFILE — ' : '') + (opts.paperMode ? 'PAPER — ' : '');
    return [
      head + 'No account is being read',
      opts.feedReason || 'TradingView is not on the account TVCM is set to read',
      opts.switchHint || null,
      // TVCM-65: the menu bar has room for four words; the fix itself goes here.
      opts.feedSuggestion ? suggestionLine(opts.feedSuggestion) : null,
      'No figure is shown because none would be this account\u2019s.',
    ].filter(Boolean).join('\n');
  }

  if (!state || !state.session || state.importedAt == null) {
    const head = (opts.isTestProfile ? 'TEST PROFILE — ' : '') + (opts.paperMode ? 'PAPER — ' : '');
    // An attempt that failed must not be reported as "nothing has happened yet".
    if (hasFailedImport(state)) {
      return head + 'Trading Analyzer — no usable order-history import\n' +
             `Last import failed: ${state.errorCode} — ${shortReason(state.errorMessage)}`;
    }
    return head + 'Trading Analyzer — no order-history import yet';
  }
  const s = state.session;
  const when = new Date(state.importedAt).toLocaleTimeString('en-US',
    { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
  const lines = [];
  if (opts.isTestProfile) lines.push('TEST PROFILE — not your everyday TVCM');
  if (opts.paperMode) lines.push('PAPER — paper account, not real money');
  lines.push(
    state.isFallback ? fallbackNote(s.sessionDate, state.currentSession) : `Session ${s.sessionDate}`,
    `Net ${formatNet(s.netPnl)}  ·  Gross ${formatNet(s.grossPnl)}  ·  Fees $${s.fees.toFixed(2)}`,
    `${s.contractSides} contract-sides (${s.roundTrips} RT)`,
    `${sourceLabel(opts.source, opts.feedSource, opts.lastKnown)} ${when} CT${isStale(state.importedAt, now, opts.staleMinutes) ? ' — stale' : ''}`,
  );
  // Only the feed is cross-checked; the export is the record, not a thing to check.
  if (opts.source === 'feed') {
    const line = crossCheckLine(opts.crossCheck);
    if (line) lines.push(line);
  }
  if (s.openPositionAtEnd !== 0) lines.push(`Open position ${s.openPositionAtEnd > 0 ? '+' : ''}${s.openPositionAtEnd}`);
  // A connection fault says what it is and what Jim should do, in its own words. It
  // replaces the generic failure pair below, which named a code and left him to guess
  // whether the problem was his to fix.
  const connection = connectionNote({
    cdpState: opts.cdpState, cdpLostAt: opts.cdpLostAt, errorCode: state.errorCode,
  });
  if (connection) {
    lines.push(connection);
    lines.push('Showing the last good reading — the number above is not being refreshed');
  } else if (hasFailedImport(state)) {
    // A fault does not always mean a stale number. A position mismatch is raised about
    // figures that were read the same second, so calling them "not being refreshed"
    // would be plainly false — the same wrongness TVCM-33 removed from the cross-check.
    if (LIVE_FAULT_CODES.has(state.errorCode)) {
      lines.push(`${state.errorCode}: ${shortReason(state.errorMessage)}`);
    } else {
      lines.push(`Last import failed: ${state.errorCode} — ${shortReason(state.errorMessage)}`);
      lines.push('Showing the last good import — the number above is not being refreshed');
    }
  }
  // TVCM-50: a paper day totalled across a reset is the right number, but a right number
  // nobody can explain is one Jim has to re-derive by hand. Paper only — a reset line on
  // a live money display is the one thing paper mode exists to prevent — and only when
  // there really was a split, because one segment is not a split.
  if (opts.paperMode) {
    for (const line of (opts.paperResets || [])) lines.push(line);
    const segs = opts.paperSegments || [];
    if (segs.length > 1) {
      lines.push(segs.map((seg, i) => {
        const label = i === 0 ? 'Before the reset' : (i === segs.length - 1 ? 'After' : `Segment ${i + 1}`);
        return `${label} ${formatNet(seg.netPnl)}`;
      }).join('  ·  '));
    }
  }
  // A number that includes a fill TVCM added is not purely TradingView's, and says so.
  const added = (opts.appliedCorrections || []).length;
  if (added > 0) lines.push(`Includes ${added} added fill${added === 1 ? '' : 's'} missing from TradingView\u2019s records`);
  if (opts.switchHint) lines.push(opts.switchHint);
  if (opts.feedReason) lines.push(`Live feed: ${shortReason(opts.feedReason)}`);
  return lines.join('\n');
}

module.exports = {
  NO_DATA_TITLE, STALE_MARKER, TEST_PREFIX, PAPER_PREFIX, LIVE_FAULT_CODES, gateInstruction,
  DEFAULT_STALE_MINUTES, MAX_TOOLTIP_REASON, ANSI,
  formatNet, ansiFor, isStale, hasFailedImport, shortReason, titlePrefix, sourceLabel, crossCheckLine,
  dayLabel, daysBetween, fallbackNote, connectionNote, clockAt,
  PIPE_DOWN_CODES, BROKER_DOWN_CODES,
  trayTitle, trayTitleColoured, stripAnsi, trayTooltip,
};
