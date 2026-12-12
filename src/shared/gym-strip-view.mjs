/**
 * What the Setup strip says (GYM-STRIP-SHOW).
 *
 * Jim will not click a Setup button, so the strip **shows** rather than **asks**. Prompts 89
 * and 90 give every trade a detected setup and a critique; this turns one status read into
 * the row that goes on screen.
 *
 * It lives outside the component tree because TVCM has no React harness, and the project's
 * convention is to keep display rules in a shared module — `pnl-view.mjs`, `pnl-range.mjs` —
 * and leave the component to render what they decide. That is what makes the wording for
 * each state testable at all. ESM, because the panel loads it natively through Vite; the
 * test imports it the same way `pnl-view.test.js` does.
 *
 * **It never offers a setup to pick.** The returned view has no list of setups and no
 * pending tag, so there is nothing a button could be rendered from.
 */

export const IN_TRADE = 'in-trade';
export const SHOWING  = 'showing';
export const WAITING  = 'waiting';
export const EMPTY    = 'empty';
export const MODES = [IN_TRADE, SHOWING, WAITING, EMPTY];

/** "TREND_PULLBACK" as something a person reads: "trend pullback". */
export function labelWords(label) {
  if (typeof label !== 'string' || label === '') return null;
  return label.toLowerCase().replace(/_/g, ' ');
}

/** "15:04" off a stored "2026-12-11 15:04:01" — already Chicago, so nothing is converted. */
export function clockOf(stamp) {
  const m = /\d{2}:\d{2}/.exec(String(stamp ?? ''));
  return m ? m[0] : '';
}

/** "$0.35" / "-$155.90", or an empty string when there is no figure. */
export function money(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '';
  const v = Number(n);
  const s = `$${Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  return v < 0 ? `-${s}` : s;
}

/** A critique with something in it, or null — an empty one is the same as none. */
export function usableCritique(critique) {
  const c = critique || null;
  if (!c) return null;
  const verdict = typeof c.verdict === 'string' ? c.verdict.trim() : '';
  if (verdict === '') return null;
  return {
    verdict,
    supports: Array.isArray(c.supports) ? c.supports : [],
    against: Array.isArray(c.against) ? c.against : [],
  };
}

/** How the last trade is named in the row: when, which way, and for how much. */
export function headlineFor(last, label) {
  const parts = [clockOf(last.exit_time), last.side, money(last.net_pnl)].filter(Boolean);
  if (label === 'UNCLASSIFIED') parts.push('not a standard setup');
  else if (label) parts.push(labelWords(label));
  return parts.join(' · ');
}

/**
 * The whole row, from one status read: which state it is in, the line, the verdict beneath
 * it, and the two lists behind the expander.
 */
export function stripView(status) {
  const s = status || {};
  const last = s.lastClosed || null;

  if (s.positionOpen === true) {
    return {
      mode: IN_TRADE,
      headline: 'In a trade — setup will be named when it closes',
      detail: null, tone: 'open', expandable: false, supports: [], against: [],
    };
  }

  if (!last) {
    return {
      mode: EMPTY,
      headline: 'No trades yet',
      detail: null, tone: 'none', expandable: false, supports: [], against: [],
    };
  }

  const tone = Number(last.net_pnl) < 0 ? 'loss' : 'win';
  const critique = usableCritique(last.critique);
  const headline = headlineFor(last, last.setupLabel ?? null);

  if (!critique) {
    // The trade is there but its snapshot, setup or critique has not caught up yet. Saying
    // so is better than an empty row that looks like nothing happened.
    return { mode: WAITING, headline, detail: 'Critique in a few minutes',
             tone, expandable: false, supports: [], against: [] };
  }

  return { mode: SHOWING, headline, detail: critique.verdict, tone,
           expandable: critique.supports.length > 0 || critique.against.length > 0,
           supports: critique.supports, against: critique.against };
}

