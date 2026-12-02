// The renderer's half of "Show on chart" (TVCM-57).
//
// ESM on purpose: the renderer may never load CommonJS (TVCM-46), and the drawing itself
// lives in `chart-highlight.js`, which is CommonJS because only the main process evaluates
// the page expressions. This file holds the one decision the panel makes on its own —
// which card is marked — so the rule is written once and tested, rather than inlined as a
// ternary in a click handler where it cannot be.

/**
 * Which card is marked after a button press. At most one mark exists on the chart at a
 * time, so pressing a different card replaces the mark and pressing the marked card again
 * clears it. Compared with === so card 0 is a real card, not "nothing marked".
 */
export function nextMarkState(current, requested) {
  return current === requested ? null : requested;
}

/** Whether a card has candles behind it, and so whether its button can do anything. */
export function canMark(pattern) {
  const bars = pattern && pattern.view && pattern.view.bars;
  return Array.isArray(bars) && bars.length > 0;
}
