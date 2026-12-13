/**
 * What the cleaner main panel shows (GYM-PANEL-SHELL, layout B — "coach first").
 *
 * Jim chose this on 13 December: the panel opens on what the app has to say, and the chart
 * detail goes behind four buttons. **Nothing is deleted** — every section the old panel had
 * still renders, just inside a button's area — and a "Classic panel" setting brings the old
 * layout back exactly, as a safety net.
 *
 * The layout rules live here rather than in the component because TVCM has no React test
 * harness; `pnl-view.mjs` and `gym-strip-view.mjs` are the same arrangement. ESM, because
 * the panel loads it natively through Vite and the renderer may not load CommonJS (TVCM-46).
 */

/** Jim drives this from a treadmill over RustDesk, often on a phone. */
export const MIN_TOUCH_PX = 44;

/** The safety net is off unless Jim turns it on. */
export const CLASSIC_DEFAULT = false;

/**
 * The buttons under the last-trade row. `opens` says what a click does: reveal a section
 * in place, switch the whole view, or open the other window.
 */
export const BUTTONS = [
  { key: 'chart',    label: 'Chart read', opens: 'section' },
  { key: 'patterns', label: 'Patterns',   opens: 'section' },
  { key: 'reports',  label: 'Reports',    opens: 'window' },
  { key: 'settings', label: 'Settings',   opens: 'view' },
];

/** Every section the old panel rendered, by the name this module knows it as. */
export const ALL_SECTIONS = [
  'verdict', 'patterns', 'todaysPatterns', 'bestSetup', 'levels',
  'tradePlan', 'whatNow', 'details', 'bottomLine',
];

/**
 * Which button each old section now lives behind.
 *
 * Only the pattern sections were named for their own button; everything else goes under
 * "Chart read" rather than being dropped or given a button Jim did not ask for. A test
 * holds this against ALL_SECTIONS so a section cannot go missing.
 */
export const SECTION_GROUPS = {
  patterns: ['patterns', 'todaysPatterns'],
  chart: ['verdict', 'bestSetup', 'levels', 'tradePlan', 'whatNow', 'details', 'bottomLine'],
};

/** Which section group is open — null when the panel is on its clean face. */
export function openSection(current) {
  return current ?? null;
}

/** Clicking a button opens it, or closes it if it was already open. */
export function nextOpen(current, key) {
  return current === key ? null : key;
}

/**
 * Classic panel ignores which button is open and renders everything, which is what makes it
 * the old layout exactly rather than an approximation of it.
 */
export function groupFor(classic, open) {
  return classic ? 'all' : (open ?? null);
}

/** Whether one old section renders right now. */
export function showsSection(group, section) {
  if (group === 'all') return true;
  if (!group) return false;
  return (SECTION_GROUPS[group] ?? []).includes(section);
}

/** A number, or null — a missing reading is not a zero. */
function measured(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** "+$142.50" / "-$155.90" — the sign is shown, because the day's direction is the point. */
function signedMoney(n) {
  const v = measured(n);
  if (v === null) return '—';
  const s = `$${Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  return v < 0 ? `-${s}` : `+${s}`;
}

/** The header: what this is, and which money it is. */
export function headerOf(snapshot) {
  const s = snapshot || {};
  const badge = s.accountType === 'paper' ? 'PAPER'
    : s.accountType === 'amp_live' ? 'LIVE' : null;
  return { title: 'TradingGYM', badge };
}

/**
 * The one compact line under the header: today's money, what is open, how many trades.
 *
 * When the feed cannot read the account this says so rather than showing zeros — a flat
 * zero and "we cannot see it" are different facts, and the panel has confused them before.
 */
export function todayLine(snapshot, session) {
  const s = snapshot || {};
  if (s.dataAvailable === false) {
    return { net: '—', tone: 'none', position: 'Not reading the account', trades: '—' };
  }
  // The money comes from the SESSION the tray shows, not from the panel's own snapshot:
  // PnlSnapshot.netPnl is TradingView's cumulative DOM reading, which is not today's. Put
  // on screen beside "no trades yet" it read as a day's profit that had not happened.
  const today = session && session.session ? session.session : null;
  const net = today ? measured(today.netPnl) : measured(s.netPnl);
  // The session carries roundTrips (contract-sides / 2), which is NOT a count of trades —
  // 45 trades of 5 lots is 265 round trips. It is called "RT" everywhere else in TVCM, so
  // it is called that here rather than relabelled as something it is not.
  const count = today ? (measured(today.roundTrips) ?? 0) : (measured(s.tradeCount) ?? 0);
  const unit = today ? 'round trip' : 'trade';
  const open = s.openPosition || null;
  const unrealized = measured(s.unrealizedPnl);

  let position = 'Flat';
  if (open && open.side) {
    const qty = measured(open.qty);
    position = `${open.side}${qty === null ? '' : ` ${Math.abs(qty)}`}`;
    if (unrealized !== null) position += ` · ${signedMoney(unrealized)} open`;
  }
  return {
    net: net === null ? '—' : signedMoney(net),
    tone: net === null ? 'none' : (net < 0 ? 'loss' : 'win'),
    position,
    trades: count === 0 ? 'no trades yet' : `${count} ${unit}${count === 1 ? '' : 's'}`,
  };
}

/**
 * The coach card before GYM-PANEL-COACH fills it. A bordered area with a heading, saying
 * plainly that it is not written yet — an empty box would read as something broken.
 */
export function coachPlaceholder() {
  return {
    heading: 'Coach',
    body: 'The coaching line goes here once the day has something to say about it.',
  };
}
