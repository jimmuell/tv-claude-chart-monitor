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
