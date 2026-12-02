// Showing a card's numbers without ever throwing (TVCM-60).
//
// The renderer's half of the TVCM-59 fix. `formatPrice` used to be
//
//     (n) => n != null ? n.toFixed(2) : '—'
//
// which null-checks but does not TYPE-check, so a trade plan written in prose took the
// whole analysis card down. These formatters answer for every input, including the ones
// nobody thought of, and fall back to showing what the model actually said.
//
// ESM because the renderer imports it and the renderer may not load CommonJS (TVCM-46).
// The main process's half is `numeric-field.js`; a test asserts the two agree on every
// case, because the same rule written twice is the thing most likely to drift.

/** A bare number and nothing else: optional sign, digits, optional single decimal part. */
const BARE_NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

/** The dash shown where there is no value at all. */
export const NO_VALUE = '—';

/**
 * Split a field into the number it really is and the text it really said. Mirrors
 * `numeric-field.js` exactly; a range such as "7349-7351" stays text rather than being
 * reduced to one of its ends.
 */
export function coerceNumericField(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { number: value, text: null } : { number: null, text: null };
  }
  if (typeof value !== 'string') return { number: null, text: null };

  const text = value.trim();
  if (text === '') return { number: null, text: null };

  const bare = text.replace(/^[$€£]\s*/, '').replace(/,/g, '');
  if (BARE_NUMBER.test(bare)) {
    const n = Number(bare);
    if (Number.isFinite(n)) return { number: n, text: null };
  }
  return { number: null, text };
}

/** Cut a long line down for a narrow slot, saying that it was cut. */
export function shorten(text, maxLength) {
  const max = Number(maxLength);
  if (!Number.isFinite(max) || max <= 1 || text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * A price for display: the number to two decimals, or the model's own words when it did
 * not give a number, or a dash when it gave nothing. Never throws, for any input.
 */
export function formatPrice(value, options) {
  const { number, text } = coerceNumericField(value);
  if (number !== null) return number.toFixed(2);
  if (text !== null) return shorten(text, options && options.maxLength);
  return NO_VALUE;
}

/** The same, for a key level's price. Kept separate so the two can diverge safely. */
export function formatLevelPrice(value, options) {
  return formatPrice(value, options);
}

/** Risk-reward: "2.5R", or whatever the model wrote, or a dash. Never throws. */
export function formatRR(value, options) {
  const { number, text } = coerceNumericField(value);
  if (number !== null) return `${number.toFixed(1)}R`;
  if (text !== null) return shorten(text, options && options.maxLength);
  return NO_VALUE;
}

/**
 * Should a tripped error boundary clear itself? True when the keys it was given have
 * changed — in the panel, when a NEW analysis has arrived.
 *
 * TVCM-59: without this, 43 healthy analyses in a row could not clear one frozen card,
 * and only Jim pressing something brought the panel back.
 */
export function resetKeysChanged(prev, next) {
  const a = Array.isArray(prev) ? prev : null;
  const b = Array.isArray(next) ? next : null;
  if (a === null && b === null) return false;
  if (a === null || b === null) return true;
  if (a.length !== b.length) return true;
  return a.some((v, i) => !Object.is(v, b[i]));
}
