// gym-setup-api.ts — the surface the panel talks to about setups and tags (GYM-TAG-BUTTON).
//
// **Why this exists as a module rather than inline handlers.** Prompt 78 put the setup IPC
// straight into `index.ts` and its report had to admit (§7.4) that none of it was tested:
// TVCM has no harness for `ipcMain.handle`, and `index.ts` cannot be loaded outside Electron.
// Every handler is now one line forwarding to an object built here, so a test can hold the
// real thing against a real store. The handlers keep no logic of their own.
//
// It owns no state. The store and the open-position reading are injected, which is also what
// lets a test decide Jim is holding five contracts without a broker in the room.

import type { GymTradeStore, GymSetupRow } from './gym-trade-store';

/** What the Setup control needs to draw itself, in one read. */
export interface SetupTagStatus {
  /** True while the broker says a position is open — the control offers the buttons then. */
  positionOpen: boolean;
  setups: GymSetupRow[];
  /** The setup Jim has chosen for the position that is still open, if any. */
  pendingSetupId: number | null;
  pendingSetupName: string | null;
  /**
   * The most recent closed trade. GYM-STRIP-SHOW reads the detected setup and the critique
   * off it: the strip shows what the app worked out rather than asking Jim to say.
   */
  lastClosed: { trade_key: string; exit_time: string | null; side: string | null;
    net_pnl: number | null; setup_id: number | null; setup_name: string | null;
    setupLabel: string | null;
    critique: { verdict: string | null; supports: string[]; against: string[] } | null } | null;
}

export interface SetupApiDeps {
  /** The record, or null before it is open — the panel can be up first. */
  store: () => GymTradeStore | null;
  /** The broker's open quantity; 0 (or unreadable) means flat. */
  openQty: () => number | null;
}

export interface SetupApi {
  listSetups(includeRetired?: boolean): GymSetupRow[];
  addSetup(name: unknown, description?: unknown): GymSetupRow | null;
  renameSetup(id: number, name: unknown, description?: unknown): number;
  retireSetup(id: number, revive?: boolean): number;
  removeSetup(id: number): { removed: boolean; reason: string | null };
  status(): SetupTagStatus;
  setPendingTag(setupId: number | null): { ok: boolean; reason: string | null };
  tagTrade(tradeKey: string, setupId: number | null): { tagged: boolean; reason: string | null };
}

/** The empty answer every call gives when the record is not open yet. */
const NO_STORE = 'the trade record is not open yet';

export function createSetupApi(deps: SetupApiDeps): SetupApi {
  return {
    /** Jim's setup list — retired ones left out unless a report asks for them. */
    listSetups(includeRetired?: boolean): GymSetupRow[] {
      const s = deps.store();
      if (!s) return [];
      return includeRetired ? s.allSetups() : s.activeSetups();
    },

    /** Adds a setup; null when it has no name or the name is already on the list. */
    addSetup(name: unknown, description?: unknown): GymSetupRow | null {
      return deps.store()?.addSetup(name, description) ?? null;
    },

    /** Renames a setup, and rewords its description if one is given. */
    renameSetup(id: number, name: unknown, description?: unknown): number {
      return deps.store()?.renameSetup(id, name, description) ?? 0;
    },

    /** Takes a setup off the list, or puts it back. Tagged trades are untouched. */
    retireSetup(id: number, revive?: boolean): number {
      const s = deps.store();
      if (!s) return 0;
      return revive ? s.reviveSetup(id) : s.retireSetup(id);
    },

    /** Deletes a setup, refusing with a reason if any trade is tagged with it. */
    removeSetup(id: number): { removed: boolean; reason: string | null } {
      return deps.store()?.removeSetup(id) ?? { removed: false, reason: NO_STORE };
    },

    /** Everything the Setup control draws: what is open, what is chosen, what is taggable. */
    status(): SetupTagStatus {
      const s = deps.store();
      if (!s) {
        return { positionOpen: false, setups: [], pendingSetupId: null,
                 pendingSetupName: null, lastClosed: null };
      }
      const qty = deps.openQty();
      const pending = s.pendingTag();
      // The name is resolved here rather than in the renderer so the panel never has to
      // join two lists to say which setup is applied.
      const chosen = pending ? s.setupById(pending.setup_id) : null;
      const last = s.lastClosedTrade();
      return {
        positionOpen: typeof qty === 'number' && qty !== 0,
        setups: s.activeSetups(),
        pendingSetupId: pending ? pending.setup_id : null,
        pendingSetupName: chosen ? chosen.name : null,
        lastClosed: last ? {
          trade_key: last.trade_key, exit_time: last.exit_time, side: last.side,
          net_pnl: last.net_pnl, setup_id: last.setup_id, setup_name: last.setup_name,
          // What the app read off the chart, and what it made of the trade. Both are null
          // until their passes have caught up, which the strip says out loud.
          setupLabel: s.setupFor(last.trade_key)?.label ?? null,
          critique: (() => {
            const c = s.critiqueFor(last.trade_key);
            return c ? { verdict: c.verdict, supports: c.supports, against: c.against } : null;
          })(),
        } : null,
      };
    },

    /**
     * One click: the setup Jim is trading now, to be applied when that round trip closes.
     *
     * GYM-TAG-GUARD rule 1 — only while a position is open, which is why the broker's own
     * quantity is read here and handed to the store rather than the store guessing. Null
     * clears, and clearing is allowed whatever the position is doing.
     */
    setPendingTag(setupId: number | null): { ok: boolean; reason: string | null } {
      const qty = deps.openQty();
      return deps.store()?.setPendingTag(setupId,
        { positionOpen: typeof qty === 'number' && qty !== 0 })
        ?? { ok: false, reason: NO_STORE };
    },

    /** Tags, re-tags or untags one closed trade — Jim correcting his own record. */
    tagTrade(tradeKey: string, setupId: number | null): { tagged: boolean; reason: string | null } {
      return deps.store()?.tagTrade(tradeKey, setupId) ?? { tagged: false, reason: NO_STORE };
    },
  };
}
