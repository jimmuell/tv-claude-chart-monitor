'use strict';

/**
 * TVCM-67 — the panel opened onto a Space Jim was not on, and vanished when he went there.
 *
 * Thu 2026-12-10 ~09:00 CT. Everything was healthy: Vite serving on 5173, the main process
 * and its renderer alive since Mon 13:04, the window present at the saved geometry with
 * full alpha on the floating level, and not one error in three days of logs. The tray said
 * "Show Panel", so Electron agreed the window was hidden, and pressing it ran
 * `showInactive()`. Jim's own words:
 *
 *     "The panel is not showing on the desktop but on another desktop, when I navigate to
 *      that desktop the panel hides."
 *
 * The window is created with
 *
 *     setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false })
 *
 * **once, at creation**, and never again. After three days of Space changes, sleeps and a
 * full-screen RustDesk session, macOS had the window collected onto another Space; and
 * because `visibleOnFullScreen` is false it is ordered straight back out on arrival at a
 * full-screen one. From the active Space `CGWindowListCopyWindowInfo` reported
 * `onscreen=false` for the whole observation, which is what a window living on another
 * Space looks like from here.
 *
 * So the pinning is re-asserted every time the panel is shown, not once when it is built.
 * It is one call and it is idempotent; the cost of making it every time is nothing, and
 * the cost of making it once is a panel nobody can reach without restarting the app.
 */

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const { showOnCurrentSpace, panelLoadFailureHtml, LOAD_FAILURE_TITLE } =
  require(path.join(__dirname, '../../src/shared/show-panel.js'));

/** A BrowserWindow stand-in that records every call made to it, in order. */
function fakeWindow({ minimized = false, destroyed = false } = {}) {
  const calls = [];
  return {
    calls,
    isMinimized: () => minimized,
    isDestroyed: () => destroyed,
    destroy() { destroyed = true; },
    restore() { minimized = false; calls.push('restore'); },
    setVisibleOnAllWorkspaces(on, opts) {
      calls.push(`setVisibleOnAllWorkspaces(${on},fullScreen=${opts ? opts.visibleOnFullScreen : undefined})`);
    },
    showInactive() { calls.push('showInactive'); },
    moveTop()      { calls.push('moveTop'); },
  };
}

// ── The fix: re-assert the Space, then show ─────────────────────────────

test('the Space pinning is re-asserted BEFORE the window is shown', () => {
  const win = fakeWindow();
  showOnCurrentSpace(win);
  assert.deepStrictEqual(win.calls, [
    'setVisibleOnAllWorkspaces(true,fullScreen=true)',
    'showInactive',
    'moveTop',
  ]);
});

test('visibleOnFullScreen is now TRUE — that is the half that stranded it', () => {
  // With it false, arriving at a full-screen Space orders the window straight back out,
  // which is exactly what Jim saw: "when I navigate to that desktop the panel hides".
  const win = fakeWindow();
  showOnCurrentSpace(win);
  assert.ok(win.calls[0].includes('fullScreen=true'),
    `got ${win.calls[0]} — a panel that cannot be shown over a full-screen app is a panel ` +
    'a remote-desktop user never sees');
});

test('a minimized panel is restored first, or it is shown while still in the Dock', () => {
  const win = fakeWindow({ minimized: true });
  showOnCurrentSpace(win);
  assert.strictEqual(win.calls[0], 'restore');
  assert.ok(win.calls.includes('showInactive'));
});

test('showInactive, never show — the panel must not steal focus mid-trade', () => {
  const win = fakeWindow();
  showOnCurrentSpace(win);
  assert.ok(!win.calls.includes('show'), 'focus belongs to whatever Jim is typing in');
  assert.ok(!win.calls.includes('focus'));
});

test('a destroyed or missing window is a no-op, not a throw', () => {
  const dead = fakeWindow({ destroyed: true });
  showOnCurrentSpace(dead);
  assert.deepStrictEqual(dead.calls, []);
  showOnCurrentSpace(null);
  showOnCurrentSpace(undefined);
});

test('a window too old to know moveTop still gets shown', () => {
  // Defensive: the ordering call is the optional one, the showing is not.
  const win = fakeWindow();
  delete win.moveTop;
  showOnCurrentSpace(win);
  assert.ok(win.calls.includes('showInactive'));
});

// ── Task 3: a page that cannot load must say so ─────────────────────────
//
// Not this bug — the page loaded fine for three days — but a real gap beside it. In dev
// the renderer comes from a Vite server started in a terminal; close the terminal and the
// panel has nothing to load while the tray keeps working. Today that paints the window's
// background colour and nothing else: a dark rectangle with no explanation.

test('the fallback names the problem and what to do about it', () => {
  const html = panelLoadFailureHtml(-102, 'ERR_CONNECTION_REFUSED', 'http://localhost:5173/');
  assert.match(html, /Panel can.{1,3}t load/i);
  assert.match(html, /dev server/i, 'the cause a dev user can act on');
  assert.match(html, /restart TVCM/i, 'and the action itself');
  assert.match(html, /ERR_CONNECTION_REFUSED/, 'the real error, for the next person reading it');
  assert.match(html, /localhost:5173/);
});

test('the fallback is a whole document, styled like the panel it replaces', () => {
  const html = panelLoadFailureHtml(-102, 'ERR_CONNECTION_REFUSED', 'http://localhost:5173/');
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /#1e222d/, "the panel's own background, so it is not a white flash");
  assert.match(html, /<\/html>/);
  assert.ok(html.includes(LOAD_FAILURE_TITLE));
});

test('a packaged build is not told to restart a dev server it never had', () => {
  const html = panelLoadFailureHtml(-6, 'ERR_FILE_NOT_FOUND', 'file:///Applications/TVCM.app/index.html',
    { packaged: true });
  assert.ok(!/dev server/i.test(html), 'that advice would send Jim looking for nothing');
  assert.match(html, /ERR_FILE_NOT_FOUND/);
  assert.match(html, /reinstall|restart/i, 'it still has to say what to do');
});

test('anything that arrives is rendered safely, including markup in the message', () => {
  const html = panelLoadFailureHtml(-1, '<script>alert(1)</script>', 'http://x/<img>');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'a page that cannot load must not run code');
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img&gt;/);
});

test('missing details still produce a usable page', () => {
  for (const args of [[], [null, null, null], [undefined, '', '']]) {
    const html = panelLoadFailureHtml(...args);
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /Panel can.{1,3}t load/i);
  }
});
