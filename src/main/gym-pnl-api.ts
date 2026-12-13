// gym-pnl-api.ts — the surface the P&L window asks for period money (GYM-PNL-VIEW).
//
// One handler, one forward, like gym-setup-api.ts: `index.ts` cannot be loaded outside
// Electron, so putting the behaviour in an injectable object is what makes it testable.
//
// It owns nothing. The record and the paper journal are injected, and the calculation
// itself is `gym-pnl.js`, which is pure and tested on its own.

import type { GymTradeStore } from './gym-trade-store';
import { sharedModule } from './shared-require';

const gymPnl = sharedModule('gym-pnl.js') as {
  periodPnl: (input: unknown) => Record<string, unknown>;
};
// GYM-FLAGS-VIEW: one module words the habit rows for the screen, the spreadsheet and the
// PDF alike, so the three cannot disagree about the same period.
const gymHabits = sharedModule('gym-habits.js') as {
  habitRows: (totals: unknown[]) => Array<Record<string, unknown>>;
  totalCost: (rows: unknown[]) => number;
  NOT_MEASURED_NOTE: string;
};
const gymPsych = sharedModule('gym-psych.js') as { RULE_VERSION: number };
// The 17:00 rule and the epoch -> Chicago conversion, both imported rather than restated:
// the window must never work out for itself which trading day it is.
const stamps = sharedModule('gym-candles.js') as {
  epochToChicagoStamp: (ms: unknown) => string | null;
};
const sessions = sharedModule('order-history.js') as {
  sessionDateFor: (stamp: string) => string | null;
};

export interface PnlApiDeps {
  /** The record, or null before it is open — the window can be up first. */
  store: () => GymTradeStore | null;
  /** The paper journal, for the resets a period has to report as blow-outs. */
  resets: () => unknown[];
  /** The clock, so a test can decide what day it is. */
  now?: () => number;
}

export interface PnlApi {
  today(): string | null;
  coachBasis(): { today: string | null; todayTrades: number; recentDays: string[] };
  dayTrades(day: unknown): { sessionDate: string | null; trades: number | null };
  habits(from: unknown, to: unknown): Record<string, unknown>;
  habitTrades(flag: string, from: unknown, to: unknown): Array<Record<string, unknown>>;
  period(from: unknown, to: unknown): Record<string, unknown>;
  balances(): Array<Record<string, unknown>>;
  setBalance(segment: unknown, amount: unknown): { ok: boolean; reason: string | null };
}

const NO_STORE = 'the trade record is not open yet';

export function createPnlApi(deps: PnlApiDeps): PnlApi {
  return {
    /** Which trading day it is right now — the 17:00 rule, answered once, in main. */
    today(): string | null {
      const stamp = stamps.epochToChicagoStamp((deps.now ?? Date.now)());
      return stamp === null ? null : sessions.sessionDateFor(stamp);
    },

    /**
     * What the coach card needs to choose its period: which trading day it is, how many
     * trades closed in it, and the days that actually traded. The choosing itself is in
     * gym-coach-card.mjs, which the panel imports — one rule, in one place.
     */
    coachBasis(): { today: string | null; todayTrades: number; recentDays: string[] } {
      const s = deps.store();
      const stamp = stamps.epochToChicagoStamp((deps.now ?? Date.now)());
      const day = stamp === null ? null : sessions.sessionDateFor(stamp);
      if (!s || day === null) return { today: day, todayTrades: 0, recentDays: [] };
      return { today: day, todayTrades: s.tradeCountFor(day), recentDays: s.tradedDays(10) };
    },

    /**
     * How many closed trades the record holds for one trading day (GYM-SHELL-COUNT).
     *
     * The panel's day line counts with this rather than with the session's roundTrips,
     * which is contract-sides / 2. It is the same table the Paper period tab adds up, so
     * the two screens cannot disagree. `trades` is null when the record is not open —
     * "we cannot see it" is not the same fact as "none", and the line falls back instead.
     */
    dayTrades(day: unknown): { sessionDate: string | null; trades: number | null } {
      const s = deps.store();
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(day ?? '')) ? String(day) : null;
      if (!s || date === null) return { sessionDate: date, trades: null };
      return { sessionDate: date, trades: s.tradeCountFor(date) };
    },

    /**
     * The costly-habit totals for a range, already worded. Only the current rule version is
     * counted — see flagTotals() for why that matters while a recompute is running.
     */
    habits(from: unknown, to: unknown): Record<string, unknown> {
      const s = deps.store();
      if (!s) return { rows: [], totalCost: 0, note: gymHabits.NOT_MEASURED_NOTE };
      const totals = s.flagTotals(String(from), String(to), gymPsych.RULE_VERSION);
      const rows = gymHabits.habitRows(totals);
      return { rows, totalCost: gymHabits.totalCost(rows), note: gymHabits.NOT_MEASURED_NOTE };
    },

    /** The trades behind one habit row — what a click on it opens. */
    habitTrades(flag: string, from: unknown, to: unknown): Array<Record<string, unknown>> {
      const s = deps.store();
      if (!s) return [];
      return s.flagTrades(String(flag), String(from), String(to), gymPsych.RULE_VERSION) as
        unknown as Array<Record<string, unknown>>;
    },

    /** Every figure for one range of trading days — the whole report in a single read. */
    period(from: unknown, to: unknown): Record<string, unknown> {
      const s = deps.store();
      if (!s) return { ok: false, error: NO_STORE, days: [], resets: [], segments: [] };
      return gymPnl.periodPnl({
        from, to,
        trades: s.all(),
        resets: deps.resets(),
        openingBalances: s.openingBalanceMap(),
      });
    },

    /** What each paper segment opened with, and whether that came from Jim or the seed. */
    balances(): Array<Record<string, unknown>> {
      return (deps.store()?.segmentBalances() ?? []) as unknown as Array<Record<string, unknown>>;
    },

    /** Records what a segment started with. Jim's figure replaces the seeded one. */
    setBalance(segment: unknown, amount: unknown): { ok: boolean; reason: string | null } {
      const s = deps.store();
      if (!s) return { ok: false, reason: NO_STORE };
      const n = Number(segment);
      if (!Number.isInteger(n) || n < 0) return { ok: false, reason: 'no such segment' };
      return s.setOpeningBalance(n, amount);
    },
  };
}
