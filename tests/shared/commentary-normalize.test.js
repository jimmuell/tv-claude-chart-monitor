// The card contract says `objective` is a string, but the prompt describes it
// as "2-4 short bullet sentences" and a sibling field (steps_what_happened)
// genuinely IS an array. Claude Haiku reads that and returns `objective` as an
// array; Gemini happened to return a string. Nothing enforced it, so the shape
// depended on the model — and the renderer's splitBullets(objective) threw
// "text.split is not a function", which unmounted the whole panel.
//
// normalizeCard() makes the card match its declared types whatever the model did.

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const { normalizeCard } =
  require(path.join(__dirname, '..', '..', 'src/shared/commentary'));

test('an array objective is joined into a string', () => {
  const card = normalizeCard({ objective: ['First sentence.', 'Second sentence.'] });
  assert.strictEqual(typeof card.objective, 'string');
  // Newline-joined on purpose: the UI's splitBullets() splits on newlines, so
  // the model's bullets round-trip to exactly the bullets it intended.
  assert.strictEqual(card.objective, 'First sentence.\nSecond sentence.');
});

test('a string objective is left exactly as-is', () => {
  const card = normalizeCard({ objective: 'Already a string.' });
  assert.strictEqual(card.objective, 'Already a string.');
});

test('every declared string field is coerced, not just objective', () => {
  const card = normalizeCard({
    headline: ['a', 'b'],
    what_now: ['do this'],
    what_not: ['not that'],
    bottom_line: ['the point'],
    structure_read: ['structure'],
  });
  for (const f of ['headline', 'what_now', 'what_not', 'bottom_line', 'structure_read']) {
    assert.strictEqual(typeof card[f], 'string', `${f} should be a string`);
  }
});

test('nullable string fields keep null rather than becoming "null"', () => {
  const card = normalizeCard({ entry_was: null, next_trigger: null, key_lesson: null });
  assert.strictEqual(card.entry_was, null);
  assert.strictEqual(card.next_trigger, null);
  assert.strictEqual(card.key_lesson, null);
});

test('steps_what_happened returned as a string becomes an array', () => {
  // The mirror-image failure: the renderer maps over this one.
  const card = normalizeCard({ steps_what_happened: 'One thing.\nAnother thing.' });
  assert.deepStrictEqual(card.steps_what_happened, ['One thing.', 'Another thing.']);
});

test('an array steps_what_happened is left alone', () => {
  const card = normalizeCard({ steps_what_happened: ['a', 'b'] });
  assert.deepStrictEqual(card.steps_what_happened, ['a', 'b']);
});

test('a non-string scalar is stringified rather than crashing the renderer', () => {
  const card = normalizeCard({ objective: 42 });
  assert.strictEqual(card.objective, '42');
});

test('nested arrays of non-strings are dropped, not rendered as [object Object]', () => {
  const card = normalizeCard({ objective: ['real text', { junk: 1 }, 'more text'] });
  assert.strictEqual(card.objective, 'real text\nmore text');
});

test('normalizing a card with no recognised fields is a no-op', () => {
  const card = normalizeCard({ confidence: 0.8, trade_plan: null });
  assert.strictEqual(card.confidence, 0.8);
  assert.strictEqual(card.trade_plan, null);
});

test('a null or non-object card is passed through untouched', () => {
  assert.strictEqual(normalizeCard(null), null);
  assert.strictEqual(normalizeCard(undefined), undefined);
});

// ── TVCM-11B: presence, not just type ─────────────────────────────────────
// normalizeCard used to coerce field TYPES but never guarantee a field was
// PRESENT. The renderer maps over these fields unconditionally, so an omitted
// field threw in render and blanked the panel.

test('an omitted steps_what_happened becomes an empty array, not undefined', () => {
  const card = normalizeCard({ headline: 'x' });
  assert.ok(Array.isArray(card.steps_what_happened));
  assert.strictEqual(card.steps_what_happened.length, 0);
});

test('a non-array steps_what_happened becomes an array', () => {
  assert.deepStrictEqual(normalizeCard({ steps_what_happened: 42 }).steps_what_happened, []);
  assert.deepStrictEqual(normalizeCard({ steps_what_happened: null }).steps_what_happened, []);
});

test('a key level with no usable price is dropped rather than thrown on', () => {
  const card = normalizeCard({
    key_levels_to_watch: [
      { price: 6012.25, label: 'ORB high', action: 'watch' },
      { label: 'missing price', action: 'watch' },
      { price: 'not a number', label: 'bad', action: 'watch' },
      null,
    ],
  });
  assert.strictEqual(card.key_levels_to_watch.length, 1);
  assert.strictEqual(card.key_levels_to_watch[0].price, 6012.25);
  // Every survivor must render: price is a number and label is a string.
  for (const lvl of card.key_levels_to_watch) {
    assert.strictEqual(typeof lvl.price, 'number');
    assert.strictEqual(typeof lvl.label, 'string');
  }
});

test('a string price is coerced rather than dropped', () => {
  const card = normalizeCard({ key_levels_to_watch: [{ price: '6012.25', label: 'VWAP' }] });
  assert.strictEqual(card.key_levels_to_watch[0].price, 6012.25);
});

test('a null key_levels_to_watch stays null — the renderer guards that case', () => {
  assert.strictEqual(normalizeCard({ key_levels_to_watch: null }).key_levels_to_watch, null);
});

// ── TVCM-60: a trade plan written in prose must not reach anything numeric ──
//
// 2026-12-02 13:07:24, verbatim from trades.db row 15815. The model answered a valid_long
// card with its entry, stop and target written as sentences. `key_levels_to_watch[].price`
// was already sanitised here — with a comment naming the exact hazard — but `trade_plan`
// never was, although it is rendered the same way and goes further than the panel:
//
//   * App.tsx formatPrice -> .toFixed()       threw, and froze the card for 15 minutes
//   * index.ts:366        -> writeTradePlan() would have put prose on Jim's chart bracket
//   * recommendation-store -> entry/stop REAL  stored it as TEXT; row 15815 really is
//                                              typeof(entry)='text' in a REAL column
//
// So the fix is not "stop the panel throwing", it is "make the field match its type".

const PROSE = {
  entry:  "7425.75-7426.5 (pullback re-entry after current bar's advance)",
  stop:   '7423.75 (1 tick below MA; tight stop for 1-min scalp)',
  target: '7430.5 (first target, +4-5 ticks), then 7433 (second target, +6-7 ticks)',
  rr:     2.5,
};

test('a prose trade plan comes out as nulls, with the words kept for display', () => {
  const card = normalizeCard({
    setup_verdict: 'valid_long',
    trade_plan: { direction: 'long', confidence: 'medium', rationale: 'x', ...PROSE },
  });
  const tp = card.trade_plan;
  assert.strictEqual(tp.entry,  null, 'entry must not stay a string');
  assert.strictEqual(tp.stop,   null);
  assert.strictEqual(tp.target, null);
  assert.strictEqual(tp.rr,     2.5, 'rr was a real number and must survive');
  // The words are the only useful thing in the field — a human can act on them.
  assert.strictEqual(tp.entry_text,  PROSE.entry);
  assert.strictEqual(tp.stop_text,   PROSE.stop);
  assert.strictEqual(tp.target_text, PROSE.target);
});

test('the gate that feeds the chart bracket now refuses that card', () => {
  // index.ts:366 and App.tsx:858 both test `tp.entry != null && tp.stop != null && ...`.
  // With prose left in place that gate PASSED and handed sentences to writeTradePlan().
  const card = normalizeCard({
    setup_verdict: 'valid_long',
    trade_plan: { direction: 'long', confidence: 'medium', rationale: 'x', ...PROSE },
  });
  const tp = card.trade_plan;
  assert.strictEqual(tp.entry != null && tp.stop != null && tp.target != null, false,
    'a plan with no numbers must not be drawable');
});

test('a numeric string is converted, so a good plan is not thrown away', () => {
  const card = normalizeCard({
    setup_verdict: 'valid_short',
    trade_plan: { direction: 'short', entry: '7425.75', stop: '7,430.00', target: 7419, rr: '2.0' },
  });
  const tp = card.trade_plan;
  assert.strictEqual(tp.entry, 7425.75);
  assert.strictEqual(tp.stop, 7430);
  assert.strictEqual(tp.target, 7419);
  assert.strictEqual(tp.rr, 2);
  assert.strictEqual(tp.entry_text, undefined, 'nothing to keep when it was a number');
});

test('a healthy numeric plan passes through untouched', () => {
  // Row 15820, the analysis five minutes after the bad one.
  const plan = { direction: 'long', entry: 7428, stop: 7424.25, target: 7433.5, rr: 1.65,
                 confidence: 'medium', rationale: 'x' };
  const card = normalizeCard({ setup_verdict: 'valid_long', trade_plan: { ...plan } });
  for (const k of ['entry', 'stop', 'target', 'rr']) {
    assert.strictEqual(card.trade_plan[k], plan[k], k);
  }
});

test('a range is never reduced to one of its ends', () => {
  // The dangerous silent failure: "7425.75-7426.5" becoming 7425.75 and being drawn as a
  // precise bracket the model never gave, then traded against.
  const card = normalizeCard({
    setup_verdict: 'valid_long',
    trade_plan: { direction: 'long', entry: '7425.75-7426.5', stop: 7423.75, target: 7430.5, rr: 2 },
  });
  assert.strictEqual(card.trade_plan.entry, null);
  assert.strictEqual(card.trade_plan.entry_text, '7425.75-7426.5');
});

test('no trade plan at all is still no trade plan', () => {
  for (const tp of [null, undefined]) {
    const card = normalizeCard({ setup_verdict: 'wait', trade_plan: tp });
    assert.ok(card.trade_plan === null || card.trade_plan === undefined);
  }
  // And a trade_plan that is not an object must not throw.
  assert.doesNotThrow(() => normalizeCard({ setup_verdict: 'wait', trade_plan: 'none' }));
});
