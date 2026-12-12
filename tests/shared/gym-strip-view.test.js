'use strict';

// GYM-STRIP-SHOW — what the Setup strip says, decided outside the component tree.
//
// Jim will not click a Setup button, so the strip SHOWS rather than ASKS. The wording for
// each state is a pure function of one status read, which is how it can be tested at all —
// TVCM has no React harness, and the project's convention is to keep display rules in a
// shared module (pnl-view.mjs, show-panel.js) and leave the component to render them.

const { test, before } = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const url    = require('url');

// gym-strip-view is ESM (the panel loads it natively through Vite), so it is imported
// rather than required — the same shape as pnl-view.test.js.
let strip;
before(async () => {
  strip = await import(url.pathToFileURL(
    path.join(__dirname, '../../src/shared/gym-strip-view.mjs')).href);
});

/** The status the panel polls, with a finished critique on the last trade. */
const withCritique = (over) => ({
  positionOpen: false,
  lastClosed: {
    trade_key: 'k', exit_time: '2026-12-11 15:04:01', side: 'long', contracts: 5,
    net_pnl: 0.35,
    setupLabel: 'TREND_PULLBACK',
    critique: {
      verdict: 'Trend pullback against the app’s "wait"; made $0.35, closed by hand.',
      supports: ['trend pullback: gave back 30% of a 17.25-point swing',
                 '1 of 5 patterns before entry pointed this way (Bullish Engulfing)'],
      against: ['the app read "wait" before the entry, not this direction, 1 min old'],
    },
  },
  ...over,
});

// ── In a trade ────────────────────────────────────────────────────────

test('while a position is open the strip says so and asks for nothing', () => {
  const v = strip.stripView({ positionOpen: true, lastClosed: withCritique().lastClosed });
  assert.strictEqual(v.mode, strip.IN_TRADE);
  assert.match(v.headline, /in a trade/i);
  assert.match(v.headline, /named when it closes/i);
  assert.strictEqual(v.expandable, false, 'nothing to open mid-trade');
  assert.deepStrictEqual(v.supports, []);
  assert.deepStrictEqual(v.against, []);
});

test('nothing in the open state invites a click', () => {
  const v = strip.stripView({ positionOpen: true, lastClosed: null });
  const words = `${v.headline} ${v.detail ?? ''}`.toLowerCase();
  for (const ask of ['pick', 'choose', 'tag', 'click', 'select']) {
    assert.ok(!words.includes(ask), `the strip must not say "${ask}"`);
  }
});

// ── Flat, with a critique ─────────────────────────────────────────────

test('when flat it shows the last trade: time, side, net and the setup in plain words', () => {
  const v = strip.stripView(withCritique());
  assert.strictEqual(v.mode, strip.SHOWING);
  assert.match(v.headline, /15:04/);
  assert.match(v.headline, /long/);
  assert.match(v.headline, /\$0\.35/);
  assert.match(v.headline, /trend pullback/i, 'the label is words, not a CONSTANT');
  assert.ok(!v.headline.includes('TREND_PULLBACK'), 'never the raw label');
});

test('the verdict is the detail line, and the two lists are there to open', () => {
  const v = strip.stripView(withCritique());
  assert.match(v.detail, /made \$0\.35/);
  assert.strictEqual(v.expandable, true);
  assert.strictEqual(v.supports.length, 2);
  assert.strictEqual(v.against.length, 1);
});

test('a losing trade is marked as one, so the row reads at a glance', () => {
  const v = strip.stripView(withCritique({
    lastClosed: { ...withCritique().lastClosed, net_pnl: -155.90 } }));
  assert.strictEqual(v.tone, 'loss');
  assert.match(v.headline, /-\$155\.90/);
  assert.strictEqual(strip.stripView(withCritique()).tone, 'win');
});

test('a trade the app could not name says so rather than inventing a setup', () => {
  const v = strip.stripView(withCritique({
    lastClosed: { ...withCritique().lastClosed, setupLabel: 'UNCLASSIFIED' } }));
  assert.match(v.headline, /not a standard setup|unclassified/i);
  assert.ok(!/trend pullback/i.test(v.headline));
});

test('a trade with no setup reading at all simply omits it', () => {
  const v = strip.stripView(withCritique({
    lastClosed: { ...withCritique().lastClosed, setupLabel: null } }));
  assert.match(v.headline, /15:04/, 'the rest of the row still shows');
  assert.ok(!/unknown|null/i.test(v.headline));
});

// ── Flat, still waiting ───────────────────────────────────────────────

test('a trade whose critique has not been written yet says to wait, not nothing', () => {
  const v = strip.stripView(withCritique({
    lastClosed: { ...withCritique().lastClosed, setupLabel: null, critique: null } }));
  assert.strictEqual(v.mode, strip.WAITING);
  assert.match(v.detail, /critique in a few minutes/i);
  assert.strictEqual(v.expandable, false);
  assert.match(v.headline, /15:04/, 'the trade itself is still named');
});

test('an empty critique is the same as none — never an empty expander', () => {
  const v = strip.stripView(withCritique({
    lastClosed: { ...withCritique().lastClosed,
                  critique: { verdict: '', supports: [], against: [] } } }));
  assert.strictEqual(v.mode, strip.WAITING);
  assert.strictEqual(v.expandable, false);
});

// ── Nothing at all ────────────────────────────────────────────────────

test('with no trades yet the strip says that plainly', () => {
  const v = strip.stripView({ positionOpen: false, lastClosed: null });
  assert.strictEqual(v.mode, strip.EMPTY);
  assert.match(v.headline, /no trades yet/i);
  assert.strictEqual(v.expandable, false);
});

test('a status that never arrived is treated as nothing, not as an error', () => {
  for (const bad of [null, undefined, {}]) {
    const v = strip.stripView(bad);
    assert.ok(strip.MODES.includes(v.mode), JSON.stringify(bad));
    assert.strictEqual(typeof v.headline, 'string');
    assert.ok(v.headline.length > 0);
  }
});

// ── No buttons anywhere ───────────────────────────────────────────────

test('no state ever offers a setup to pick', () => {
  const states = [
    { positionOpen: true, lastClosed: null },
    withCritique(),
    withCritique({ lastClosed: { ...withCritique().lastClosed, critique: null } }),
    { positionOpen: false, lastClosed: null },
  ];
  for (const s of states) {
    const v = strip.stripView(s);
    assert.ok(!('setups' in v), 'the view has no list of setups to render as buttons');
    assert.ok(!('pendingSetupId' in v));
  }
});

// ── Wording helpers ───────────────────────────────────────────────────

test('labels become plain words', () => {
  assert.strictEqual(strip.labelWords('TREND_PULLBACK'), 'trend pullback');
  assert.strictEqual(strip.labelWords('MOMENTUM_SPIKE'), 'momentum spike');
  assert.strictEqual(strip.labelWords('RANGE_FADE'), 'range fade');
  assert.strictEqual(strip.labelWords(null), null);
});

test('the clock is read straight off the stored stamp, with no conversion', () => {
  assert.strictEqual(strip.clockOf('2026-12-11 15:04:01'), '15:04');
  assert.strictEqual(strip.clockOf(null), '');
});
