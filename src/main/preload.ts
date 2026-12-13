import { contextBridge, ipcRenderer } from 'electron';
import { IPC, OrderImportState, AnalysisResult, LevelAnnotation, AppSettings, KeyStatus, PnlSnapshot, PatternMarker, AlertCreatePayload, AlertCreateResult, AutoTradeAttempt, AutoTradeStatus, ChartMarkPayload, ChartMarkResult,
  SessionPatternScan, SessionMarksRequest, SessionMarksResult, AiMode, ChartChange,
  GymSetup, SetupTagStatus, GymHabits, GymHabitTrade } from '../shared/types';

contextBridge.exposeInMainWorld('api', {
  requestAnalysis: () => ipcRenderer.invoke(IPC.ANALYZE_RUN),
  getSnapshot: () => ipcRenderer.invoke(IPC.SNAPSHOT_RAW),
  onStatus: (callback: (status: string, message?: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: string, message?: string) =>
      callback(status, message);
    ipcRenderer.on(IPC.ANALYZE_STATUS, handler);
    return () => ipcRenderer.removeListener(IPC.ANALYZE_STATUS, handler);
  },
  onAnalysis: (callback: (result: AnalysisResult) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, result: AnalysisResult) => callback(result);
    ipcRenderer.on(IPC.ANALYSIS_PUSH, handler);
    return () => ipcRenderer.removeListener(IPC.ANALYSIS_PUSH, handler);
  },
  onNextTick: (callback: (nextMs: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, nextMs: number) => callback(nextMs);
    ipcRenderer.on(IPC.SCHEDULER_NEXT_TICK, handler);
    return () => ipcRenderer.removeListener(IPC.SCHEDULER_NEXT_TICK, handler);
  },
  toggleLevel: (slotIndex: number, price: number, kind: string, label: string, visible: number, priority: string) =>
    ipcRenderer.invoke(IPC.ANNOTATE_TOGGLE, slotIndex, price, kind, label, visible, priority),
  drawAllLevels: (levels: LevelAnnotation[]) =>
    ipcRenderer.invoke(IPC.ANNOTATE_DRAW_ALL, levels),
  clearAllLevels: () =>
    ipcRenderer.invoke(IPC.ANNOTATE_CLEAR_ALL),
  /** Whether the scheduler would analyse on its own right now, and the sentence to show
   *  when it would not. Computed in the main process so the window rule lives in one
   *  place — the gate is CommonJS and must never be imported by the renderer (TVCM-46). */
  getAiWindowStatus: (): Promise<{ enabled: boolean; autoOpen: boolean; sentence: string }> =>
    ipcRenderer.invoke(IPC.AI_WINDOW_STATUS),
  getSettings: (): Promise<AppSettings> =>
    ipcRenderer.invoke(IPC.SETTINGS_GET),
  updateSettings: (partial: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke(IPC.SETTINGS_UPDATE, partial),
  pauseScheduler: (): Promise<void> =>
    ipcRenderer.invoke(IPC.SCHEDULER_PAUSE),
  resumeScheduler: (): Promise<void> =>
    ipcRenderer.invoke(IPC.SCHEDULER_RESUME),
  reconnectBridge: (): Promise<void> =>
    ipcRenderer.invoke(IPC.BRIDGE_RECONNECT),
  getKeyStatus: (): Promise<KeyStatus> =>
    ipcRenderer.invoke(IPC.SETTINGS_KEY_STATUS),
  getAppVersion: (): Promise<string> =>
    ipcRenderer.invoke(IPC.APP_VERSION),
  writeTradePlan: (entry: number, stop: number, target: number): Promise<void> =>
    ipcRenderer.invoke(IPC.ANNOTATE_TRADE_PLAN, entry, stop, target),
  clearTradePlan: (): Promise<void> =>
    ipcRenderer.invoke(IPC.ANNOTATE_CLEAR_TRADE_PLAN),
  getPnl: (): Promise<PnlSnapshot> =>
    ipcRenderer.invoke(IPC.PNL_GET),
  onPnlUpdate: (callback: (snapshot: PnlSnapshot) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snap: PnlSnapshot) => callback(snap);
    ipcRenderer.on(IPC.PNL_PUSH, handler);
    return () => ipcRenderer.removeListener(IPC.PNL_PUSH, handler);
  },
  exportToDrive: (): Promise<{ filePath?: string; cancelled?: boolean }> =>
    ipcRenderer.invoke(IPC.GDRIVE_EXPORT),
  writePatternMarkers: (markers: PatternMarker[]): Promise<void> =>
    ipcRenderer.invoke(IPC.ANNOTATE_PATTERN_MARKERS, markers),
  markPatternOnChart: (payload: ChartMarkPayload): Promise<ChartMarkResult> =>
    ipcRenderer.invoke(IPC.CHART_MARK_SHOW, payload),
  clearPatternOnChart: (): Promise<ChartMarkResult> =>
    ipcRenderer.invoke(IPC.CHART_MARK_CLEAR),
  onAiModeChange: (cb: (mode: AiMode) => void): (() => void) => {
    const handler = (_e: unknown, mode: AiMode) => cb(mode);
    ipcRenderer.on(IPC.AI_WINDOW_STATUS_PUSH, handler);
    return () => ipcRenderer.removeListener(IPC.AI_WINDOW_STATUS_PUSH, handler);
  },
  // TVCM-64: Jim changed the chart's timeframe or symbol and TVCM swept its own marks.
  onChartChanged: (cb: (change: ChartChange) => void): (() => void) => {
    const handler = (_e: unknown, change: ChartChange) => cb(change);
    ipcRenderer.on(IPC.CHART_CHANGED, handler);
    return () => ipcRenderer.removeListener(IPC.CHART_CHANGED, handler);
  },
  scanSessionPatterns: (): Promise<SessionPatternScan> =>
    ipcRenderer.invoke(IPC.SESSION_PATTERNS_SCAN),
  showSessionMarks: (req: SessionMarksRequest): Promise<SessionMarksResult> =>
    ipcRenderer.invoke(IPC.SESSION_MARKS_SHOW, req),
  hideSessionMarks: (): Promise<SessionMarksResult> =>
    ipcRenderer.invoke(IPC.SESSION_MARKS_HIDE),
  createAlert: (payload: AlertCreatePayload): Promise<AlertCreateResult> =>
    ipcRenderer.invoke(IPC.ALERT_CREATE, payload),
  removeAlert: (price: number): Promise<void> =>
    ipcRenderer.invoke(IPC.ALERT_REMOVE, price),
  testAutoTrade: (direction: 'long' | 'short', stop: number, target: number, entry: number): Promise<AutoTradeAttempt> =>
    ipcRenderer.invoke(IPC.AUTO_TRADE_TEST, direction, stop, target, entry),
  onAutoTradeStatus: (cb: (status: AutoTradeStatus) => void): (() => void) => {
    const handler = (_e: unknown, status: AutoTradeStatus) => cb(status);
    ipcRenderer.on(IPC.AUTO_TRADE_STATUS, handler);
    return () => ipcRenderer.removeListener(IPC.AUTO_TRADE_STATUS, handler);
  },
  getCooldownStatus: (): Promise<{ active: boolean; remainingMs: number }> =>
    ipcRenderer.invoke(IPC.COOLDOWN_STATUS),
  getTradeWindowStatus: (): Promise<{ inWindow: boolean; remainingSecs: number; opensInSecs: number }> =>
    ipcRenderer.invoke(IPC.TRADE_WINDOW_STATUS),
  deleteCooldown: (): Promise<{ deleted: boolean }> =>
    ipcRenderer.invoke(IPC.COOLDOWN_DELETE),
  /**
   * GYM-PANEL-SHELL: the session the tray and the P&L window show, pushed on every
   * update. The panel's own PnlSnapshot is TradingView's cumulative DOM reading, which
   * is NOT today's net — see the report.
   */
  onSessionUpdate: (cb: (state: OrderImportState) => void): (() => void) => {
    const handler = (_e: unknown, state: OrderImportState) => cb(state);
    ipcRenderer.on(IPC.ORDER_IMPORT_PUSH, handler);
    return () => ipcRenderer.removeListener(IPC.ORDER_IMPORT_PUSH, handler);
  },
  /** GYM-COACH-CARD: which period the card is about — the choosing is in the module. */
  getCoachBasis: (): Promise<{ today: string | null; todayTrades: number; recentDays: string[] }> =>
    ipcRenderer.invoke(IPC.GYM_COACH_BASIS),
  /** GYM-SHELL-COUNT: how many trades the record holds for one trading day. */
  getDayTrades: (day: string): Promise<{ sessionDate: string | null; trades: number | null }> =>
    ipcRenderer.invoke(IPC.GYM_DAY_TRADES, day),
  /** The costly-habit totals for a range, already worded (GYM-FLAGS-VIEW). */
  getHabits: (from: string, to: string): Promise<GymHabits> =>
    ipcRenderer.invoke(IPC.GYM_HABITS, from, to),
  /** The trades behind one habit, costliest first. */
  getHabitTrades: (flag: string, from: string, to: string): Promise<GymHabitTrade[]> =>
    ipcRenderer.invoke(IPC.GYM_HABIT_TRADES, flag, from, to),
  /** GYM-PANEL-SHELL: opens the Order History & P&L window, as the tray menu does. */
  openPnlWindow: (): Promise<void> => ipcRenderer.invoke(IPC.PNL_WINDOW_OPEN),
  // GYM-TAG-BUTTON: Jim's setup list and the one-click tag. Reads and writes the coaching
  // record only — none of it goes anywhere near an order.
  getSetupTagStatus: (): Promise<SetupTagStatus> =>
    ipcRenderer.invoke(IPC.GYM_TAG_STATUS),
  /** Names the setup for the position that is open now; null takes the choice off again. */
  setPendingSetupTag: (setupId: number | null): Promise<{ ok: boolean; reason: string | null }> =>
    ipcRenderer.invoke(IPC.GYM_TAG_PENDING, setupId),
  /** Tags, re-tags or untags one closed trade — for when Jim forgot at entry. */
  tagClosedTrade: (tradeKey: string, setupId: number | null):
    Promise<{ tagged: boolean; reason: string | null }> =>
    ipcRenderer.invoke(IPC.GYM_TAG_TRADE, tradeKey, setupId),
  /** The setup list itself, for a settings view later. */
  listSetups: (includeRetired?: boolean): Promise<GymSetup[]> =>
    ipcRenderer.invoke(IPC.GYM_SETUPS_LIST, includeRetired),
  // Renderer console errors/warnings land in the same always-on log file.
  logRenderer: (level: string, message: string): void =>
    ipcRenderer.send(IPC.LOG_RENDERER, level, message),
});
