'use strict';

/**
 * Is this field a number, or is it the model talking? (TVCM-60)
 *
 * On 2026-12-02 the model answered a trade plan with `entry` set to
 * "7425.75-7426.5 (pullback re-entry after current bar's advance)". The renderer called
 * `.toFixed(2)` on it, the panel's analysis card threw, and because the error boundary had
 * no reset the next 43 healthy analyses could not clear it (TVCM-59).
 *
 * `commentary.js` already did exactly the right thing for `key_levels_to_watch[].price`,
 * with a comment naming the hazard — it was simply never extended to `trade_plan`, which
 * is rendered the same way. This is that rule, pulled out so both halves can share it.
 *
 * **A range is never reduced to one of its ends.** "7349-7351" stays text. Parsing it as
 * 7349 would invent a precise level the model never gave, and that level can be drawn on
 * the chart and traded against.
 *
 * CommonJS because the main process sanitises the card as it arrives. The renderer's half
 * is `card-format.mjs`, which may not load CommonJS (TVCM-46); a test asserts the two
 * agree on every case.
 */

/** A bare number and nothing else: optional sign, digits, optional single decimal part. */
const BARE_NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

/**
 * Split a field into the number it really is and the text it really said.
 *
 * Returns `{ number, text }`. A usable number gives `{ number, text: null }`; anything the
 * model wrote in words gives `{ number: null, text }` so the panel can still show it; an
 * empty or absent field gives both null.
 */
function coerceNumericField(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { number: value, text: null } : { number: null, text: null };
  }
  if (typeof value !== 'string') return { number: null, text: null };

  const text = value.trim();
  if (text === '') return { number: null, text: null };

  // Money as people write it: a leading currency mark and thousands separators are
  // formatting, not meaning. Everything else that is not a bare number stays text.
  const bare = text.replace(/^[$€£]\s*/, '').replace(/,/g, '');
  if (BARE_NUMBER.test(bare)) {
    const n = Number(bare);
    if (Number.isFinite(n)) return { number: n, text: null };
  }
  return { number: null, text };
}

module.exports = { BARE_NUMBER, coerceNumericField };
