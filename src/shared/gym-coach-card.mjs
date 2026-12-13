/**
 * The coach card: the one costly habit worth leading with (GYM-COACH-CARD).
 *
 * Mockup B puts this at the top of the panel, so it has to be the single most useful true
 * sentence the record can produce. Facts, second person, **no AI** — fixed wording and the
 * numbers `gym-habits.js` already worked out.
 *
 * **Habit costs are never added together.** A trade can sit under more than one habit
 * (GYM-FLAGS-VIEW §7.3), so a total would double-count it and the card would lead with a
 * number that does not exist. One habit, one figure, and a test looks for the sum.
 *
 * Pure: no SQLite, no Electron. The caller supplies the period's habit rows.
 */

/** How many closed trades today needs before the card is about today alone. */
export const TODAY_MIN_TRADES = 5;

/** How many trading days to fall back to when today is too quiet to say anything. */
export const FALLBACK_DAYS = 3;

/** "$3,800.00" — the same money wording as the rest of the gym. */
function money(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  const s = `$${Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  return v < 0 ? `-${s}` : s;
}

/** "11:02" off a stored "2026-12-11 11:02:18" — already Chicago, so nothing is converted. */
function clockOf(stamp) {
  const m = /\d{2}:\d{2}/.exec(String(stamp ?? ''));
  return m ? m[0] : '';
}

/** "1 time", "14 times". */
function times(n) {
  return `${n} time${Number(n) === 1 ? '' : 's'}`;
}

/** "1 trade", "14 trades". */
function trades(n) {
  return `${n} trade${Number(n) === 1 ? '' : 's'}`;
}

/**
 * Which stretch the card is about: today once it has enough closed trades to say anything,
 * otherwise the last few days that actually traded — a weekend must not be counted as a
 * trading day and silently narrow the window to nothing.
 */
export function periodFor(input) {
  const i = input || {};
  const days = (Array.isArray(i.recentDays) ? i.recentDays : [])
    .filter(d => typeof d === 'string' && d !== '').slice().sort();
  const today = typeof i.today === 'string' ? i.today : null;
  const todayTrades = Number(i.todayTrades) || 0;

  if (today && todayTrades >= TODAY_MIN_TRADES) {
    return { from: today, to: today, label: 'today' };
  }
  if (days.length === 0) return null;
  const window = days.slice(-FALLBACK_DAYS);
  return {
    from: window[0],
    to: window[window.length - 1],
    label: `last ${window.length} trading day${window.length === 1 ? '' : 's'}`,
  };
}

/**
 * The card itself: heading, one bold sentence, one supporting sentence, and a button that
 * opens the trades behind it.
 *
 * `habits` is the block from `gym-habits.js` (rows already costliest-first), `worstTrade`
 * the single most expensive trade behind the chosen habit.
 */
export function coachCard(input) {
  const i = input || {};
  const period = i.period || null;
  const rows = (i.habits && Array.isArray(i.habits.rows)) ? i.habits.rows : [];

  if (!period) {
    return {
      heading: 'COACH · YOUR BIGGEST LEAK',
      headline: 'No trades yet to look at.',
      support: null, tone: 'clear', flag: null, cost: 0, trades: 0,
      button: null, open: null,
    };
  }

  const heading = `COACH · YOUR BIGGEST LEAK · ${period.label}`;
  // Costliest first, and a habit that cost nothing is not a leak however often it happened.
  const worst = rows.filter(r => Number(r.cost) > 0)
    .sort((a, b) => Number(b.cost) - Number(a.cost))[0] ?? null;

  if (!worst) {
    return {
      heading,
      headline: `No costly habits in ${period.label}.`,
      support: null, tone: 'clear', flag: null, cost: 0, trades: 0,
      button: null, open: null,
    };
  }

  const example = i.worstTrade || null;
  const support = example
    ? `${times(worst.trades)} — the worst was ${clockOf(example.exit_time)} `
      + `${example.side ?? ''} ${example.contracts ?? ''}`.trimEnd()
      + `: ${example.rule ?? 'flagged'} — ${money(example.cost_usd)}.`
    : `${times(worst.trades)} in ${period.label}.`;

  return {
    heading,
    // One habit, one number. Never a total across habits — see the note at the top.
    headline: `${worst.label} cost you ${money(worst.cost)}.`,
    support,
    tone: 'leak',
    flag: worst.flag,
    cost: Number(worst.cost),
    trades: Number(worst.trades) || 0,
    button: `Show the ${trades(worst.trades)}`,
    open: { flag: worst.flag, from: period.from, to: period.to },
  };
}
