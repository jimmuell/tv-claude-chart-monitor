'use strict';

/**
 * Noticing that Jim changed the chart underneath TVCM's own drawings (TVCM-64).
 *
 * Everything TVCM draws is pinned to a bar TIME and a PRICE: the session marks from
 * "Today's patterns" and the single box from a pattern card. Both are answers to a
 * question that includes the chart's identity — which instrument, on which timeframe.
 *
 * Change the timeframe and the times no longer land on any candle: a mark that read
 * "19:50" on a 1-minute chart points at the middle of a 5-minute bar, stacked at a
 * spacing computed for bars five times narrower. Change the symbol and the prices belong
 * to a different instrument entirely. In both cases the drawing outlives the chart it
 * described, and a wrong mark on a learning tool is worse than no mark.
 *
 * So the identity is watched, and the moment it changes TVCM's own drawings come off and
 * the panel is told, so it can re-scan and redraw for the chart that is actually there.
 *
 * Two rules decide whether this helps or hurts:
 *
 *   1. **A reading TVCM could not take is not a change.** A CDP blip, a parked renderer
 *      and a chart mid-load all answer with nothing. Reading that as "the symbol changed"
 *      would wipe the marks every time the connection hiccuped, which is more often than
 *      Jim changes the timeframe.
 *   2. **A sweep that fails must not wedge the watcher.** The panel is still told, the
 *      other sweep is still attempted, and the next real change is still noticed —
 *      otherwise one bad sweep strands stale marks for the rest of the day.
 *
 * Pure: no Electron, no CDP, no I/O. The caller supplies the reading and the sweeps.
 */

/** A chart's identity as two comparable strings, or null when it could not be read. */
function identityOf(reading) {
  if (!reading || typeof reading !== 'object') return null;
  const symbol = reading.symbol === null || reading.symbol === undefined ? '' : String(reading.symbol);
  const timeframe = reading.timeframe === null || reading.timeframe === undefined ? '' : String(reading.timeframe);
  if (symbol === '' || timeframe === '') return null;
  return { symbol, timeframe };
}

/** Whether two identities describe the same chart. A missing one is never the same. */
function sameChart(a, b) {
  if (!a || !b) return false;
  return a.symbol === b.symbol && a.timeframe === b.timeframe;
}

/**
 * A watcher that remembers which chart TVCM last drew on.
 *
 * `see(reading)` is fed whatever the chart answered — it is already being read every few
 * seconds for the price-crossing alerts, so this costs no extra round trip. It returns
 * the change, or null when there is nothing to do.
 */
function createChartWatch(deps) {
  const d = deps || {};
  const call = async (fn) => {
    if (typeof fn !== 'function') return;
    // One sweep that cannot reach the chart must not stop the other, or the notify.
    try { await fn(); } catch (_e) { /* the next change will try again */ }
  };
  let seen = null;

  return {
    /** The chart this watcher believes TVCM's drawings belong to. */
    current() { return seen; },

    async see(reading) {
      const next = identityOf(reading);
      if (!next) return null;                 // unreadable: not a change, ever
      if (!seen) { seen = next; return null; } // the first look is the baseline
      if (sameChart(seen, next)) return null;

      const change = {
        from: seen,
        to: next,
        symbolChanged:    seen.symbol !== next.symbol,
        timeframeChanged: seen.timeframe !== next.timeframe,
      };
      seen = next;
      await call(d.clearSessionMarks);
      await call(d.clearCardBox);
      if (typeof d.notify === 'function') {
        try { d.notify(change); } catch (_e) { /* a dead window must not throw here */ }
      }
      return change;
    },
  };
}

/**
 * What the panel should do about a change: redraw the marks it is showing, or just
 * re-read so its counts and its "found on 5m" line describe the new chart.
 */
function panelActionFor(change, marksShown) {
  if (!change) return 'nothing';
  return marksShown ? 'redraw' : 'rescan';
}

module.exports = { identityOf, sameChart, createChartWatch, panelActionFor };
