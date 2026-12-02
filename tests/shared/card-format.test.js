'use strict';

// A bad card must never freeze the panel (TVCM-60).
//
// On 2026-12-02 at 13:07:24 the model answered a valid_long card with its trade plan
// written as PROSE instead of numbers. `formatPrice` null-checked but did not type-check,
// `.toFixed(2)` threw, the ErrorBoundary caught it — and because the boundary had no reset
// on new props, the next 43 healthy analyses could not clear the frozen card. Jim saw a
// panel that had "lost connection" for about fifteen minutes while everything behind it
// was running perfectly (TVCM-59).
//
// The strings below are VERBATIM from that card, read back out of trades.db row 15815.
// They are the regression fixture: if these ever throw again, this test fails first.
//
// Two implementations of one rule are tested here, and the last test is the one that keeps
// them honest. `numeric-field.js` is CommonJS because the main process sanitises the card
// as it arrives; `card-format.mjs` is ESM because the renderer formats it and the renderer
// may not load CommonJS (TVCM-46). They must never disagree.

const { test, before } = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const url    = require('url');

const nf = require(path.join(__dirname, '../../src/shared/numeric-field.js'));

let cf;
before(async () => {
  cf = await import(url.pathToFileURL(path.join(__dirname, '../../src/shared/card-format.mjs')).href);
});

// ── The real card, verbatim ──────────────────────────────────────────────

const TVCM59 = {
  entry:  "7425.75-7426.5 (pullback re-entry after current bar's advance)",
  stop:   '7423.75 (1 tick below MA; tight stop for 1-min scalp)',
  target: '7430.5 (first target, +4-5 ticks), then 7433 (second target, +6-7 ticks)',
  rr:     2.5,
};

test('the card that froze the panel formats without throwing', () => {
  for (const [field, value] of Object.entries(TVCM59)) {
    assert.doesNotThrow(() => cf.formatPrice(value), `formatPrice(${field})`);
    assert.doesNotThrow(() => cf.formatRR(value),    `formatRR(${field})`);
  }
});

test('and what it shows is the model’s own words, not a dash and not a lie', () => {
  // Dropping the text would throw away the only useful thing in the field: a human can
  // read "7425.75-7426.5 (pullback re-entry)" and act on it.
  assert.strictEqual(cf.formatPrice(TVCM59.entry), TVCM59.entry);
  assert.strictEqual(cf.formatPrice(TVCM59.stop),  TVCM59.stop);
  assert.strictEqual(cf.formatRR(TVCM59.rr), '2.5R', 'rr was a real number and still formats');
});

test('a healthy card right after the bad one formats normally', () => {
  // Row 15820, 13:12:19 — the next valid_long, all numeric. The panel must come straight
  // back; this is the half of the bug that turned a glitch into a fifteen-minute outage.
  assert.strictEqual(cf.formatPrice(7425), '7425.00');
  assert.strictEqual(cf.formatPrice(7423.75), '7423.75');
  assert.strictEqual(cf.formatRR(2), '2.0R');
});

// ── The coercion rule ────────────────────────────────────────────────────

const CASES = [
  // [input,                              number,   text]
  [7425.75,                                7425.75, null],
  [7425,                                   7425,    null],
  [0,                                      0,       null],
  [-3.5,                                   -3.5,    null],
  ['7349.25',                              7349.25, null],   // numeric string -> number
  ['  7349.25  ',                          7349.25, null],
  ['7,425.75',                             7425.75, null],   // thousands separator
  ['$7425.75',                             7425.75, null],
  ['-5',                                   -5,      null],   // negative, not a range
  ['7349-7351',                            null,    '7349-7351'],          // a range stays text
  [TVCM59.entry,                           null,    TVCM59.entry],
  [TVCM59.stop,                            null,    TVCM59.stop],
  [TVCM59.target,                          null,    TVCM59.target],
  ['around 7430',                          null,    'around 7430'],
  ['',                                     null,    null],
  ['   ',                                  null,    null],
  [null,                                   null,    null],
  [undefined,                              null,    null],
  [NaN,                                    null,    null],
  [Infinity,                               null,    null],
  [{},                                     null,    null],
  [[],                                     null,    null],
  [true,                                   null,    null],
];

test('numbers pass, numeric strings convert, ranges and prose stay text', () => {
  for (const [input, num, text] of CASES) {
    const got = nf.coerceNumericField(input);
    assert.strictEqual(got.number, num, `number for ${JSON.stringify(input)}`);
    assert.strictEqual(got.text,   text, `text for ${JSON.stringify(input)}`);
  }
});

test('a range is never silently turned into one of its ends', () => {
  // The dangerous failure: "7349-7351" parsing as 7349 and being drawn on the chart as a
  // precise level the model never gave.
  const got = nf.coerceNumericField('7349-7351');
  assert.strictEqual(got.number, null);
  assert.strictEqual(got.text, '7349-7351');
  assert.strictEqual(nf.coerceNumericField('7425.75-7426.5').number, null);
});

// ── The formatters ───────────────────────────────────────────────────────

test('formatPrice type-checks rather than null-checks', () => {
  // The exact shape of the TVCM-59 bug: `n != null` is true for a string.
  assert.strictEqual(cf.formatPrice(7425.5), '7425.50');
  assert.strictEqual(cf.formatPrice('7425.5'), '7425.50', 'a numeric string is still a price');
  assert.strictEqual(cf.formatPrice(null), '—');
  assert.strictEqual(cf.formatPrice(undefined), '—');
  assert.strictEqual(cf.formatPrice(NaN), '—');
  for (const bad of [{}, [], true, Infinity, -Infinity]) {
    assert.doesNotThrow(() => cf.formatPrice(bad), JSON.stringify(bad));
    assert.strictEqual(cf.formatPrice(bad), '—', JSON.stringify(bad));
  }
});

test('formatRR does the same, and keeps the R', () => {
  assert.strictEqual(cf.formatRR(2.5), '2.5R');
  assert.strictEqual(cf.formatRR('2.5'), '2.5R');
  assert.strictEqual(cf.formatRR(null), '—');
  assert.strictEqual(cf.formatRR('about two to one'), 'about two to one');
  for (const bad of [{}, [], NaN, Infinity]) {
    assert.doesNotThrow(() => cf.formatRR(bad));
    assert.strictEqual(cf.formatRR(bad), '—');
  }
});

test('a long piece of prose can be shortened for a narrow slot, without losing the full text', () => {
  const short = cf.formatPrice(TVCM59.target, { maxLength: 24 });
  assert.ok(short.length <= 24, `"${short}" is ${short.length} chars`);
  assert.ok(short.endsWith('…'), 'a shortened value must say it was shortened');
  assert.strictEqual(cf.formatPrice(TVCM59.target), TVCM59.target, 'the full text is still available');
});

test('a level price is formatted the same way and never throws', () => {
  assert.strictEqual(cf.formatLevelPrice(7423.5), '7423.50');
  assert.strictEqual(cf.formatLevelPrice('7423.5'), '7423.50');
  for (const bad of [null, undefined, NaN, {}, 'near the MA']) {
    assert.doesNotThrow(() => cf.formatLevelPrice(bad), JSON.stringify(bad));
  }
});

// ── The boundary reset ───────────────────────────────────────────────────

test('a new analysis clears a tripped boundary; the same one does not', () => {
  // TVCM-59: 43 healthy analyses arrived and none could clear the frozen card, because
  // the boundary only reset when Jim pressed something.
  assert.strictEqual(cf.resetKeysChanged([1796239260], [1796239320]), true, 'next bar -> reset');
  assert.strictEqual(cf.resetKeysChanged([1796239260], [1796239260]), false, 're-render -> no reset');
  assert.strictEqual(cf.resetKeysChanged([], []), false);
  assert.strictEqual(cf.resetKeysChanged(undefined, undefined), false);
  assert.strictEqual(cf.resetKeysChanged([1, 'a'], [1, 'b']), true);
  assert.strictEqual(cf.resetKeysChanged([1], [1, 2]), true, 'a different shape is a change');
  assert.strictEqual(cf.resetKeysChanged(undefined, [1]), true);
  assert.strictEqual(cf.resetKeysChanged([null], [null]), false);
});

// ── The two implementations must not drift ───────────────────────────────

test('the main process and the renderer agree on every case, always', () => {
  // numeric-field.js (CJS, sanitises the card as it arrives) and card-format.mjs (ESM,
  // formats it in the panel) implement the same rule in two languages because the
  // renderer may not load CommonJS. If they ever disagree, one of them is wrong.
  for (const [input] of CASES) {
    const a = nf.coerceNumericField(input);
    const b = cf.coerceNumericField(input);
    assert.deepStrictEqual(b, a, `disagreement on ${JSON.stringify(input)}`);
  }
});

// ── The wiring. These read the source, because the panel has no render harness ──
//
// Honest about what this is: the tests above prove the RULE, these prove it is actually
// plugged in. A real DOM render test would be better and the repo has no harness for one
// (there is no tests/renderer); that gap is written up in the TVCM-60 report.

const fs = require('fs');

const read = (rel) => fs.readFileSync(path.join(__dirname, '../../', rel), 'utf8');

test('no model-supplied number is formatted with a bare .toFixed any more', () => {
  const app = read('src/renderer/App.tsx');
  // Strip comments so the explanations of the old bug do not count as the bug.
  const code = app.split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
  for (const bad of ['tp.entry.toFixed', 'tp.stop.toFixed', 'tp.target.toFixed', 'tp.rr.toFixed',
                     'lvl.price.toFixed', 'trade_plan.entry.toFixed']) {
    assert.ok(!code.includes(bad), `${bad} is the TVCM-59 crash — it must not come back`);
  }
  assert.ok(!/\bn\s*!=\s*null\s*\?\s*n\.toFixed/.test(code),
    'the null-only check that threw must not come back');
});

test('the analysis card and every section inside it reset on a new analysis', () => {
  const app = read('src/renderer/App.tsx');
  assert.match(app, /section="analysis card" resetKeys=\{\[result\.closedBarTime\]\}/,
    'the card boundary must reset on the analysis id');
  for (const section of ['patterns', 'best setup', 'levels', 'trade plan']) {
    assert.ok(app.includes(`section="${section}" resetKeys={[resetKey]}`),
      `the ${section} section needs its own resetting boundary`);
  }
  // Every boundary inside the card is paired.
  const opens  = (app.match(/<ErrorBoundary /g) || []).length;
  const closes = (app.match(/<\/ErrorBoundary>/g) || []).length;
  assert.strictEqual(opens, closes, 'every ErrorBoundary must be closed');
});

test('the boundary clears itself in componentDidUpdate, not only on a button', () => {
  const eb = read('src/renderer/ErrorBoundary.tsx');
  assert.match(eb, /componentDidUpdate/, 'without this a tripped section never heals');
  assert.match(eb, /resetKeysChanged/);
  assert.match(eb, /TVCM-UI-CARD-ERROR/, 'the banner must carry a code Jim can quote');
});

test('the main process sanitises the trade plan before anyone can format it', () => {
  const c = read('src/shared/commentary.js');
  assert.match(c, /coerceNumericField/);
  assert.match(c, /TRADE_PLAN_NUMERICS/);
  // key_levels was always guarded; trade_plan is the one that was missed.
  assert.ok(c.includes("'entry', 'stop', 'target', 'rr'"), 'all four numerics must be covered');
});
