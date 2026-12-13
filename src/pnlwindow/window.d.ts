import type { OrderImportState, SessionDetail, SessionListItem, MergedPnlState,
              Correction, MissingFillSuggestion, GymSetup,
              GymPeriodPnl, GymSegmentBalance, GymHabits, GymHabitTrade } from '../shared/types';

declare global {
  interface Window {
    pnlApi: {
      getState(): Promise<OrderImportState | null>;
      listSessions(): Promise<SessionListItem[]>;
      getDetail(sessionDate: string): Promise<SessionDetail>;
      onUpdate(cb: (state: OrderImportState) => void): () => void;
      getPaperMode(): Promise<{ paperMode: boolean; merged: MergedPnlState }>;
      setPaperMode(on: boolean): Promise<boolean>;
      onPaperMode(cb: (on: boolean) => void): () => void;
    /** Paper only: forgets TVCM's own copy of the paper fills, at Jim's request. */
    startPaperJournalFresh(): Promise<boolean>;
      listCorrections(): Promise<Correction[]>;
      getSuggestion(): Promise<MissingFillSuggestion | null>;
      addCorrection(c: unknown): Promise<{ correction: Correction | null;
        outcome: { ok: boolean; reason: string | null } }>;
      removeCorrection(id: string): Promise<void>;
      /** GYM-PNL-VIEW: the period report, and the opening balances behind its figures. */
      getTradingDay(): Promise<string | null>;
      getHabits(from: string, to: string): Promise<GymHabits>;
      getHabitTrades(flag: string, from: string, to: string): Promise<GymHabitTrade[]>;
      exportPeriodPdf(from: string, to: string): Promise<{ ok: boolean; filePath: string | null;
        folder: string; pages: number; tradeRows: number; tookMs: number; error: string | null }>;
      exportPeriodXlsx(from: string, to: string): Promise<{ ok: boolean; filePath: string | null;
        folder: string; sheets: string[]; tradeRows: number; error: string | null }>;
      getPeriodPnl(from: string, to: string): Promise<GymPeriodPnl>;
      getSegmentBalances(): Promise<GymSegmentBalance[]>;
      setSegmentBalance(segment: number, amount: number):
        Promise<{ ok: boolean; reason: string | null }>;
      /** GYM-SETUP-LIST: Jim's setup list, and the four ways he can change it. */
      listSetups(includeRetired?: boolean): Promise<GymSetup[]>;
      addSetup(name: string, description?: string): Promise<GymSetup | null>;
      renameSetup(id: number, name: string, description?: string): Promise<number>;
      retireSetup(id: number, revive?: boolean): Promise<number>;
      removeSetup(id: number): Promise<{ removed: boolean; reason: string | null }>;
      close(): Promise<void>;
    };
  }
}

export {};
