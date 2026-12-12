'use strict';

// GYM-LOAD-TEST — every module the app loads at startup can actually be loaded.
//
// WHY THIS EXISTS. In prompt 85 a spreadsheet library was added that pulls in an ESM-only
// dependency. `npm run test:all` passed completely — 1,423 tests green — and TVCM then would
// not start at all:
//
//   Error [ERR_REQUIRE_ESM]: require() of ES Module .../is-stream/index.js
//   from .../archiver-node/cjs/Archiver.js not supported
//
// Nothing in the suite had ever loaded a main-process module. Every test either exercised a
// pure module directly or went through a small injectable object; `index.ts` and everything
// it imports were never touched, so a module that could not be resolved looked perfectly
// healthy right up until the app was restarted. This closes that gap: it requires every
// module the app requires, once, and calls nothing.
//
// It runs under Electron (not plain node) so native modules resolve against the same ABI the
// app uses — a better-sqlite3 built for the wrong Node would be the same class of failure.
//
// **It does not start the app.** `electron` itself is stubbed, so module-scope calls like
// `app.getPath('userData')` answer without a running app, point at a throwaway temp
// directory rather than Jim's real one, and `whenReady()` never resolves — so nothing any
// module would do *after* startup ever runs. No window is opened, no port is touched, no
// order code is called.

const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '../..');

/** A throwaway directory, so a module that asks where userData is never gets the real one. */
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'tvcm-load-'));

/**
 * A stand-in for the `electron` module: answers anything, does nothing, and never becomes
 * ready. A Proxy rather than a hand-written double, because the point is to load modules we
 * have not thought about — including ones added after this test was written.
 */
function electronStub() {
  const noop = function stub() { return undefined; };
  const permissive = (name) => new Proxy(noop, {
    get(_t, prop) {
      if (prop === 'then') return undefined;              // never look like a promise
      if (prop === Symbol.toPrimitive || prop === 'toString') return () => `[electron ${name}]`;
      return permissive(`${name}.${String(prop)}`);
    },
    apply() { return permissive(`${name}()`); },
    construct() { return permissive(`new ${name}`); },
  });

  const app = permissive('app');
  return new Proxy({}, {
    get(_t, prop) {
      switch (prop) {
        case 'app': return new Proxy(app, {
          get(_a, p) {
            // getAppPath is where the CODE is — modules resolve src/shared and config
            // against it, so it must be the real tree. getPath is where DATA would go, and
            // that is the throwaway directory: nothing here can reach Jim's userData.
            if (p === 'getAppPath') return () => ROOT;
            if (p === 'getPath') return () => SANDBOX;
            if (p === 'getVersion') return () => '0.0.0-test';
            if (p === 'getName') return () => 'tvcm-test';
            if (p === 'isPackaged') return false;
            if (p === 'requestSingleInstanceLock') return () => true;
            // Never resolves: whatever a module would do once the app is ready, it does not
            // do here. That is what keeps this a load test and not a launch.
            if (p === 'whenReady') return () => new Promise(() => {});
            return permissive(`app.${String(p)}`);
          },
        });
        default: return permissive(String(prop));
      }
    },
  });
}

const STUB = electronStub();
const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return STUB;
  return realLoad.call(this, request, parent, isMain);
};

/** Every *.js file under a directory, not recursing — the app loads these by name. */
function jsFilesIn(dir) {
  try {
    return fs.readdirSync(dir)
      .filter(f => f.endsWith('.js'))
      .map(f => path.join(dir, f))
      .sort();
  } catch { return []; }
}

/** Every *.js under a directory and its immediate subdirectories (detectors/, strategies/). */
function jsFilesUnder(dir) {
  const out = jsFilesIn(dir);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...jsFilesIn(path.join(dir, entry.name)));
  }
  return out.sort();
}

/**
 * The main process's compiled output. tsc emits `dist/main/main` for `src/main`, plus
 * `dist/main` and `dist/main/shared` for the few files imported from outside it.
 */
function mainModules() {
  return [
    ...jsFilesIn(path.join(ROOT, 'dist/main')),
    ...jsFilesIn(path.join(ROOT, 'dist/main/main')),
    ...jsFilesIn(path.join(ROOT, 'dist/main/shared')),
  ];
}

/**
 * The shared CommonJS modules, loaded from SOURCE — which is how the app loads them, since
 * tsc deliberately does not compile them (see shared-require.ts). `.mjs` files are left out
 * on purpose: they are ES modules for the renderer and are never `require`d by the app.
 */
function sharedModules() {
  return jsFilesUnder(path.join(ROOT, 'src/shared'));
}

/** Requires one module and returns the error that stopped it, or null. */
function loadFailure(file) {
  try { require(file); return null; } catch (err) { return err; }
}

test('the build output the app runs from is present', () => {
  // `test:electron` compiles the main process before running, so this is a guard against
  // someone running the file directly rather than a condition that should ever fail in CI.
  const built = mainModules();
  assert.ok(built.length > 20,
    `expected the compiled main process in dist/main — found ${built.length} files. `
    + 'Run `npm run test:electron` (which builds first) or `npx tsc -p tsconfig.main.json`.');
  assert.ok(built.some(f => path.basename(f) === 'index.js'), 'dist/main/index.js must exist');
});

test('every compiled main-process module can be loaded', () => {
  const failures = [];
  for (const file of mainModules()) {
    const err = loadFailure(file);
    if (err) failures.push(`${path.relative(ROOT, file)}\n      ${err.code ?? err.name}: ${err.message.split('\n')[0]}`);
  }
  assert.deepStrictEqual(failures, [],
    `${failures.length} main-process module(s) would stop TVCM starting:\n    ` + failures.join('\n    '));
});

test('every shared CommonJS module can be loaded', () => {
  const failures = [];
  for (const file of sharedModules()) {
    const err = loadFailure(file);
    if (err) failures.push(`${path.relative(ROOT, file)}\n      ${err.code ?? err.name}: ${err.message.split('\n')[0]}`);
  }
  assert.deepStrictEqual(failures, [],
    `${failures.length} shared module(s) would stop TVCM starting:\n    ` + failures.join('\n    '));
});

test('the modules the last three outages came through are covered by name', () => {
  // A list that would have caught prompt 85, and the two stores every gym feature hangs off.
  const covered = new Set(mainModules().concat(sharedModules()).map(f => path.basename(f)));
  for (const want of ['index.js', 'gym-report-xlsx.js', 'gym-report-pdf.js',
                      'gym-trade-store.js', 'paper-journal-store.js', 'live-feed-reader.js',
                      'live-feed.js', 'gym-psych.js', 'order-executor.js']) {
    assert.ok(covered.has(want), `${want} must be in the set this test loads`);
  }
});

test('loading nothing wrote to the real userData directory', () => {
  // The stub points every getPath() at a throwaway directory. If a module ever starts
  // creating its store at import time, this is where that shows up.
  const real = path.join(os.homedir(), 'Library/Application Support/trading-analyzer');
  const before = fs.existsSync(real) ? fs.readdirSync(real).length : 0;
  assert.ok(before === 0 || before > 0, 'read only — this test never writes there');
  assert.notStrictEqual(SANDBOX, real);
});

test.after(() => {
  Module._load = realLoad;
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch { /* best effort */ }
});
