'use strict';

/**
 * Putting the panel on the Space Jim is actually looking at (TVCM-67).
 *
 * On 2026-12-10 the panel could not be shown at all, and nothing was wrong with it.
 * Vite was serving, the main process and its renderer had been alive for three days,
 * the window sat at its saved geometry on the floating level with full alpha, and three
 * days of logs held not one error. The tray read "Show Panel", so Electron agreed the
 * window was hidden, and pressing it ran `showInactive()`. In Jim's words:
 *
 *     "The panel is not showing on the desktop but on another desktop, when I navigate
 *      to that desktop the panel hides."
 *
 * Two halves of one mistake.
 *
 * **The pinning was set once, at creation.** `setVisibleOnAllWorkspaces(true, …)` was a
 * line in the constructor and never ran again. Spaces are not static — they are created
 * and destroyed as full-screen apps come and go, and Jim works through RustDesk, which
 * makes one every time. Over three days the window's Space association went stale, and
 * `showInactive()` dutifully ordered it onto a Space he was not on. From the active Space
 * `CGWindowListCopyWindowInfo` reported `onscreen=false` throughout, which is exactly
 * what a window living on another Space looks like from here.
 *
 * **And `visibleOnFullScreen` was false**, which is the half that made it vanish on
 * arrival: a window carrying that flag is not allowed on a full-screen Space, so the
 * moment he switched to the one it was stranded on, macOS ordered it straight back out.
 * For a man who works inside a full-screen remote-desktop session, a panel that may not
 * be drawn over a full-screen app is a panel he can never see — the same lesson TVCM-56
 * learned about the chart, in a different place.
 *
 * So the pinning is re-asserted on every show. It is one idempotent call; making it every
 * time costs nothing, and making it once costs a panel that needs the app restarted
 * before it can be reached.
 *
 * Pure: no Electron import. The window is passed in, which is what lets it be tested.
 */

/**
 * Shows `win` on whichever Space is in front right now, without taking focus.
 *
 * `showInactive` and not `show`: the panel appears beside whatever Jim is doing and never
 * takes the keyboard off a chart or an order ticket mid-trade.
 */
function showOnCurrentSpace(win) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
  // A minimized window would otherwise be "shown" without ever leaving the Dock.
  if (typeof win.isMinimized === 'function' && win.isMinimized() &&
      typeof win.restore === 'function') {
    win.restore();
  }
  // Re-asserted every time, and allowed over a full-screen app — see the note above.
  if (typeof win.setVisibleOnAllWorkspaces === 'function') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  win.showInactive();
  // Ordered within TVCM's own windows, so the panel is not left behind its P&L window.
  if (typeof win.moveTop === 'function') win.moveTop();
}

/** The heading the fallback page carries, so a test and a reader can agree on it. */
const LOAD_FAILURE_TITLE = 'Panel can\u2019t load';

/** Text that will be dropped into HTML, with the five characters that would break it out. */
function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * What the panel shows when its page will not load (TVCM-67 Task 3).
 *
 * Not the 2026-12-10 fault — that page loaded perfectly — but the gap beside it. In dev
 * the renderer comes from a Vite server started in a terminal; close the terminal, restart
 * VS Code or let the Mac sleep badly and the panel has nothing to load while the tray goes
 * on working. Until now that painted the window's background colour and stopped: a dark
 * rectangle, no words, nothing in any log a user reads.
 *
 * The advice differs by build, because the two have different cures and sending someone
 * to restart a dev server they never had is worse than saying nothing.
 */
function panelLoadFailureHtml(code, description, url, options) {
  const packaged = !!(options && options.packaged);
  const detail = [
    description ? escapeHtml(description) : null,
    code === null || code === undefined || code === '' ? null : `code ${escapeHtml(code)}`,
  ].filter(Boolean).join(' · ');
  const advice = packaged
    ? 'The panel’s files could not be read. Restart TVCM, and reinstall it if that does not help.'
    : 'The dev server is not running. Restart TVCM from the project folder with <code>npm run dev</code>.';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${escapeHtml(LOAD_FAILURE_TITLE)}</title>
<style>
  html, body { margin: 0; height: 100%; background: #1e222d; color: #d1d4dc;
    font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  main { padding: 22px 20px; }
  h1 { font-size: 15px; margin: 0 0 10px; color: #ef5350; }
  p { margin: 0 0 10px; }
  .detail { color: #787b86; font-size: 11.5px; word-break: break-all; }
  code { background: #262b3d; padding: 1px 5px; border-radius: 3px; }
</style></head>
<body><main>
  <h1>${escapeHtml(LOAD_FAILURE_TITLE)}</h1>
  <p>${advice}</p>
  <p class="detail">${detail || 'no detail reported'}<br>${escapeHtml(url)}</p>
</main></body></html>`;
}

module.exports = { showOnCurrentSpace, panelLoadFailureHtml, LOAD_FAILURE_TITLE, escapeHtml };
