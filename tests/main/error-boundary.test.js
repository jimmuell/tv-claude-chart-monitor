'use strict';

// Known-positive for the blank-panel fix: force a render throw and prove the
// panel shows an error card instead of nothing, and that TVCM-UI-RENDER plus
// the component stack ends up in the always-on log file.
//
// The boundary is a .tsx file in the renderer bundle, so it is transpiled here
// with esbuild rather than read from dist/ (which only holds the main process).

const { test, before } = require('node:test');
const assert  = require('node:assert');
const url     = require('url');
const fs      = require('fs');
const os      = require('os');
const path    = require('path');
const Module  = require('module');
const esbuild = require('esbuild');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tvcm-eb-'));
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return { app: { getPath: () => userData } };
  return originalLoad.apply(this, arguments);
};

const React        = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const logger       = require(path.join(__dirname, '../../dist/main/main/logger'));

/**
 * Compile the real ErrorBoundary.tsx and hand back its exports.
 *
 * It imports `../shared/card-format.mjs`, which is ESM and cannot be `require`d, so the
 * namespace is loaded with a dynamic import and injected into the transpiled module's
 * require. The component under test is still the real one, unmodified.
 */
function loadBoundary(deps) {
  const file = path.join(__dirname, '../../src/renderer/ErrorBoundary.tsx');
  const { code } = esbuild.transformSync(fs.readFileSync(file, 'utf8'), {
    loader: 'tsx', format: 'cjs', target: 'node18',
  });
  const mod = { exports: {} };
  const req = (id) => (deps && Object.prototype.hasOwnProperty.call(deps, id)) ? deps[id] : require(id);
  new Function('require', 'module', 'exports', code)(req, mod, mod.exports);
  return mod.exports.ErrorBoundary;
}

let ErrorBoundary;
before(async () => {
  const cardFormat = await import(
    url.pathToFileURL(path.join(__dirname, '../../src/shared/card-format.mjs')).href);
  ErrorBoundary = loadBoundary({ '../shared/card-format.mjs': cardFormat });
});

/** A boundary instance with setState stubbed, since nothing is mounted here. */
function makeInstance(props) {
  const inst = new ErrorBoundary(props);
  inst.setState = (patch) => { inst.state = { ...inst.state, ...patch }; };
  return inst;
}

test('with no error the boundary is transparent — children render untouched', () => {
  const inst = makeInstance({ section: 'analysis card', children: 'THE REAL CARD' });
  assert.strictEqual(inst.render(), 'THE REAL CARD');
});

test('a render throw swaps in the error card instead of a blank panel', () => {
  const state = ErrorBoundary.getDerivedStateFromError(new Error('boom'));
  assert.ok(state.error instanceof Error, 'the boundary must capture the error');
  assert.ok(state.at, 'the card must carry the time it failed');

  const inst = makeInstance({ section: 'analysis card', children: 'THE REAL CARD' });
  inst.state = { error: new Error('Cannot read properties of undefined'), stack: '', at: '07:30:00' };
  const html = renderToStaticMarkup(inst.render());

  assert.ok(html.includes('TVCM-UI-CARD-ERROR'), 'the banner must show the error code');
  assert.ok(html.includes('07:30:00'), 'the card must show the time');
  assert.ok(html.includes('Reload panel'), 'the card must offer a reload');
  assert.ok(html.includes('analysis card'), 'the card must name the section that failed');
  assert.ok(!html.includes('THE REAL CARD'), 'the throwing children must not be rendered');
  assert.ok(html.length > 0, 'the panel is not blank');
});

test('TVCM-UI-RENDER and the component stack reach the log file', () => {
  // Silence the console first, then let the logger wrap it, so the forced
  // error is written to the file without polluting the test output.
  console.error = () => {};
  logger.initLogger();

  const inst = makeInstance({ section: 'analysis card', resetKeys: [1796238240], children: null });
  const err  = new Error('Cannot read properties of undefined (reading \'toFixed\')');
  inst.componentDidCatch(err, { componentStack: '\n    at CommentaryCard\n    at App' });

  const text = fs.readFileSync(logger.logFilePath(), 'utf8');
  assert.ok(text.includes('TVCM-UI-RENDER'), 'the code must be in the log');
  assert.ok(text.includes('analysis card'), 'the failing section must be in the log');
  assert.ok(text.includes("reading 'toFixed'"), 'the error message must be in the log');
  assert.ok(text.includes('component stack:'), 'the component stack must be in the log');
  assert.ok(text.includes('at CommentaryCard'), 'the stack frames must be in the log');
  // TVCM-60: finding the offending card in TVCM-59 took a database query. The analysis id
  // is in the log line now, so the row in trades.db can be looked up directly.
  assert.ok(text.includes('1796238240'), "the failing card's id must be in the log");
});

test('the component stack is recorded on state so a retry can show it', () => {
  const inst = makeInstance({ section: 'panel', children: null });
  inst.componentDidCatch(new Error('x'), { componentStack: '\n    at Thing' });
  assert.ok(inst.state.stack.includes('at Thing'));
});


// ── TVCM-60: the boundary must heal itself ──────────────────────────────
//
// TVCM-59: one bad card tripped this boundary at 13:07:24 and the next 43 healthy
// analyses could not clear it, because the error was only ever dropped when Jim pressed
// something. The panel looked dead for fifteen minutes while the back end was fine.

test('a NEW analysis clears a tripped boundary all by itself', () => {
  const inst = makeInstance({ section: 'analysis card', resetKeys: [1796238240], children: 'CARD' });
  inst.state = { error: new Error('n.toFixed is not a function'), stack: '', at: '13:07:24' };

  // The next bar arrives. Nobody pressed anything.
  inst.props = { section: 'analysis card', resetKeys: [1796238300], children: 'CARD' };
  inst.componentDidUpdate({ section: 'analysis card', resetKeys: [1796238240], children: 'CARD' });

  assert.strictEqual(inst.state.error, null, 'the error must be gone');
  assert.strictEqual(inst.render(), 'CARD', 'and the real card must be back');
});

test('re-rendering the SAME analysis does not clear it, so the banner cannot flicker', () => {
  const props = { section: 'analysis card', resetKeys: [1796238240], children: 'CARD' };
  const inst  = makeInstance(props);
  inst.state  = { error: new Error('boom'), stack: '', at: '13:07:24' };
  inst.componentDidUpdate(props);
  assert.ok(inst.state.error instanceof Error, 'the same card must stay in the error state');
});

test('with no resetKeys at all the old behaviour is unchanged', () => {
  // The settings boundary has no analysis to key off; it must not reset on every update.
  const props = { section: 'settings', children: 'SETTINGS' };
  const inst  = makeInstance(props);
  inst.state  = { error: new Error('boom'), stack: '', at: '13:07:24' };
  inst.componentDidUpdate(props);
  assert.ok(inst.state.error instanceof Error);
});

test('the banner says it will clear itself, and names the section', () => {
  const inst = makeInstance({ section: 'trade plan', resetKeys: [1], children: 'X' });
  inst.state = { error: new Error('n.toFixed is not a function'), stack: '', at: '13:07:24' };
  const html = renderToStaticMarkup(inst.render());
  assert.ok(html.includes('TVCM-UI-CARD-ERROR'));
  assert.ok(html.includes('trade plan'), 'it must name the section, not just "panel"');
  assert.ok(/clear itself|next analysis/.test(html), 'it must tell Jim it recovers on its own');
  assert.ok(!html.includes('X'), 'the throwing children must not be rendered');
});
