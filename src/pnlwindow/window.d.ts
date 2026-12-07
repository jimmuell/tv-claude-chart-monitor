import type { OrderImportState, SessionDetail, SessionListItem, MergedPnlState,
              Correction, MissingFillSuggestion } from '../shared/types';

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
      close(): Promise<void>;
    };
  }
}

export {};
