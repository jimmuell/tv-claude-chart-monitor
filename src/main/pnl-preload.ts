import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/types';
import type { OrderImportState, SessionDetail, SessionListItem, MergedPnlState,
              Correction, MissingFillSuggestion, GymSetup,
              GymPeriodPnl, GymSegmentBalance, GymHabits, GymHabitTrade } from '../shared/types';

// The Order History & P&L window's only link to the app. It reads; it never writes,
// never touches TradingView, and never places an order.
contextBridge.exposeInMainWorld('pnlApi', {
  /** The current import state: which session is shown, when it was imported, any error. */
  getState: (): Promise<OrderImportState | null> =>
    ipcRenderer.invoke(IPC.ORDER_IMPORT_GET),
  /** Every session in the imported file, newest first. */
  listSessions: (): Promise<SessionListItem[]> =>
    ipcRenderer.invoke(IPC.ORDER_IMPORT_SESSIONS),
  /** One session's headline, trades and raw fills. */
  getDetail: (sessionDate: string): Promise<SessionDetail> =>
    ipcRenderer.invoke(IPC.ORDER_IMPORT_DETAIL, sessionDate),
  /** Closes this window, for the Close button and the Esc / Cmd-W shortcuts. */
  close: (): Promise<void> => ipcRenderer.invoke(IPC.PNL_WINDOW_CLOSE),
  /** Whether TVCM is reading the paper account, and the merged view behind the number. */
  getPaperMode: (): Promise<{ paperMode: boolean; merged: MergedPnlState }> =>
    ipcRenderer.invoke(IPC.PAPER_MODE_GET),
  /** Switches between the live and the paper account; the tray and Settings follow. */
  setPaperMode: (on: boolean): Promise<boolean> =>
    ipcRenderer.invoke(IPC.PAPER_MODE_SET, on),
  /** Fires when the toggle is changed anywhere, so all three places stay in step. */
  onPaperMode: (callback: (on: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, on: boolean) => callback(on);
    ipcRenderer.on(IPC.PAPER_MODE_PUSH, handler);
    return () => ipcRenderer.removeListener(IPC.PAPER_MODE_PUSH, handler);
  },
  /**
   * Paper only: forgets every paper fill TVCM has recorded. For fills TradingView has
   * already reset away this is the ONLY copy, so the window confirms before calling it.
   */
  startPaperJournalFresh: (): Promise<boolean> =>
    ipcRenderer.invoke(IPC.PAPER_JOURNAL_FRESH),
  /** Jim's recorded missing fills for the current mode. */
  listCorrections: (): Promise<Correction[]> => ipcRenderer.invoke(IPC.CORRECTION_LIST),
  /** What TVCM believes is missing, if anything. Offered only — never applied. */
  getSuggestion: (): Promise<MissingFillSuggestion | null> => ipcRenderer.invoke(IPC.CORRECTION_SUGGESTION),
  /** Records a missing fill. Only ever called from Jim's own click. */
  // TVCM-66: Add answers with what actually happened, not just the stored row.
  addCorrection: (c: unknown): Promise<{ correction: Correction | null;
    outcome: { ok: boolean; reason: string | null } }> => ipcRenderer.invoke(IPC.CORRECTION_ADD, c),
  /** GYM-REPORT-XLSX: writes the period as a spreadsheet and says where it went. */
  exportPeriodXlsx: (from: string, to: string): Promise<{ ok: boolean; filePath: string | null;
    folder: string; sheets: string[]; tradeRows: number; error: string | null }> =>
    ipcRenderer.invoke(IPC.GYM_EXPORT_XLSX, from, to),
  /** GYM-REPORT-PDF: prints the period for paper and says where it went. */
  exportPeriodPdf: (from: string, to: string): Promise<{ ok: boolean; filePath: string | null;
    folder: string; pages: number; tradeRows: number; tookMs: number; error: string | null }> =>
    ipcRenderer.invoke(IPC.GYM_EXPORT_PDF, from, to),
  /** GYM-FLAGS-VIEW: the costly-habit totals for a range, already worded. */
  getHabits: (from: string, to: string): Promise<GymHabits> =>
    ipcRenderer.invoke(IPC.GYM_HABITS, from, to),
  /** The trades behind one habit row. */
  getHabitTrades: (flag: string, from: string, to: string): Promise<GymHabitTrade[]> =>
    ipcRenderer.invoke(IPC.GYM_HABIT_TRADES, flag, from, to),
  /** Which trading day it is — the 17:00 rule lives in main, never in the window. */
  getTradingDay: (): Promise<string | null> => ipcRenderer.invoke(IPC.GYM_TODAY),
  /** GYM-PNL-VIEW: every figure for a range of trading days, in one read. */
  getPeriodPnl: (from: string, to: string): Promise<GymPeriodPnl> =>
    ipcRenderer.invoke(IPC.GYM_PERIOD_PNL, from, to),
  /** What each paper segment opened with, and whether that was seeded or Jim's own. */
  getSegmentBalances: (): Promise<GymSegmentBalance[]> =>
    ipcRenderer.invoke(IPC.GYM_BALANCES_GET),
  /** Records what a segment started with — the only way a balance is ever known. */
  setSegmentBalance: (segment: number, amount: number):
    Promise<{ ok: boolean; reason: string | null }> =>
    ipcRenderer.invoke(IPC.GYM_BALANCE_SET, segment, amount),
  /** GYM-SETUP-LIST: Jim's setup list. Retired setups are left out unless asked for. */
  listSetups: (includeRetired?: boolean): Promise<GymSetup[]> =>
    ipcRenderer.invoke(IPC.GYM_SETUPS_LIST, includeRetired),
  /** Adds a setup; null if it has no name or the name is already on the list. */
  addSetup: (name: string, description?: string): Promise<GymSetup | null> =>
    ipcRenderer.invoke(IPC.GYM_SETUPS_ADD, name, description),
  /** Renames a setup, and rewords its description if one is given. */
  renameSetup: (id: number, name: string, description?: string): Promise<number> =>
    ipcRenderer.invoke(IPC.GYM_SETUPS_RENAME, id, name, description),
  /** Takes a setup off the list, or puts it back. Trades tagged with it are untouched. */
  retireSetup: (id: number, revive?: boolean): Promise<number> =>
    ipcRenderer.invoke(IPC.GYM_SETUPS_RETIRE, id, revive),
  /** Deletes a setup outright — refused, with a reason, if any trade is tagged with it. */
  removeSetup: (id: number): Promise<{ removed: boolean; reason: string | null }> =>
    ipcRenderer.invoke(IPC.GYM_SETUPS_REMOVE, id),
  /** Removes one, which restores the numbers exactly as they were. */
  removeCorrection: (id: string): Promise<void> => ipcRenderer.invoke(IPC.CORRECTION_REMOVE, id),
  /** Fires whenever a new export is imported, so the window refreshes itself. */
  onUpdate: (callback: (state: OrderImportState) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: OrderImportState) => callback(state);
    ipcRenderer.on(IPC.ORDER_IMPORT_PUSH, handler);
    return () => ipcRenderer.removeListener(IPC.ORDER_IMPORT_PUSH, handler);
  },
});
