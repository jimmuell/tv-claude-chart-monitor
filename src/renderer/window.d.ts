import type { OrderImportState, AnalysisResult, AnalysisStatus, LevelAnnotation, AppSettings, KeyStatus, PnlSnapshot, AlertCreatePayload, AlertCreateResult, AutoTradeAttempt, AutoTradeStatus, ChartMarkPayload, ChartMarkResult,
  SessionPatternScan, SessionMarksRequest, SessionMarksResult, ChartChange,
  GymSetup, SetupTagStatus, GymHabits, GymHabitTrade } from '../shared/types';

declare global {
  interface Window {
    api: {
      requestAnalysis(): Promise<AnalysisResult>;
      getSnapshot(): Promise<unknown>;
      onStatus(callback: (status: AnalysisStatus, message?: string) => void): () => void;
      onAnalysis(cb: (result: AnalysisResult) => void): () => void;
      onNextTick(cb: (nextMs: number) => void): () => void;
      toggleLevel(slotIndex: number, price: number, kind: string, label: string, visible: number, priority: string): Promise<void>;
      drawAllLevels(levels: LevelAnnotation[]): Promise<void>;
      clearAllLevels(): Promise<void>;
      getAiWindowStatus(): Promise<{ enabled: boolean; autoOpen: boolean; sentence: string;
                                     mode?: import('../shared/types').AiMode }>;
      getSettings(): Promise<AppSettings>;
      updateSettings(partial: Partial<AppSettings>): Promise<AppSettings>;
      pauseScheduler(): Promise<void>;
      resumeScheduler(): Promise<void>;
      reconnectBridge(): Promise<void>;
      getKeyStatus(): Promise<KeyStatus>;
      getAppVersion(): Promise<string>;
      writeTradePlan(entry: number, stop: number, target: number): Promise<void>;
      clearTradePlan(): Promise<void>;
      getPnl(): Promise<PnlSnapshot>;
      onPnlUpdate(cb: (snapshot: PnlSnapshot) => void): () => void;
      exportToDrive(): Promise<{ filePath?: string; cancelled?: boolean }>;
      writePatternMarkers(markers: import('../shared/types').PatternMarker[]): Promise<void>;
      markPatternOnChart(payload: ChartMarkPayload): Promise<ChartMarkResult>;
      clearPatternOnChart(): Promise<ChartMarkResult>;
      onAiModeChange(cb: (mode: import('../shared/types').AiMode) => void): () => void;
      onChartChanged(cb: (change: ChartChange) => void): () => void;
      scanSessionPatterns(): Promise<SessionPatternScan>;
      showSessionMarks(req: SessionMarksRequest): Promise<SessionMarksResult>;
      hideSessionMarks(): Promise<SessionMarksResult>;
      createAlert(payload: AlertCreatePayload): Promise<AlertCreateResult>;
      removeAlert(price: number): Promise<void>;
      testAutoTrade(direction: 'long' | 'short', stop: number, target: number, entry: number): Promise<AutoTradeAttempt>;
      onAutoTradeStatus(cb: (status: AutoTradeStatus) => void): () => void;
      getCooldownStatus(): Promise<{ active: boolean; remainingMs: number }>;
      getTradeWindowStatus(): Promise<{ inWindow: boolean; remainingSecs: number; opensInSecs: number }>;
      deleteCooldown(): Promise<{ deleted: boolean }>;
      /** GYM-PANEL-SHELL: the session the tray shows, pushed on every update. */
      onSessionUpdate(cb: (state: OrderImportState) => void): () => void;
      /** GYM-COACH-CARD: which period the card is about. */
      getCoachBasis(): Promise<{ today: string | null; todayTrades: number; recentDays: string[] }>;
      /** GYM-SHELL-COUNT: how many trades the record holds for one trading day. */
      getDayTrades(day: string): Promise<{ sessionDate: string | null; trades: number | null }>;
      getHabits(from: string, to: string): Promise<GymHabits>;
      getHabitTrades(flag: string, from: string, to: string): Promise<GymHabitTrade[]>;
      /** GYM-PANEL-SHELL: opens the Order History & P&L window. */
      openPnlWindow(): Promise<void>;
      /** GYM-TAG-BUTTON: the Setup control's one read and its two writes. */
      getSetupTagStatus(): Promise<SetupTagStatus>;
      setPendingSetupTag(setupId: number | null): Promise<{ ok: boolean; reason: string | null }>;
      tagClosedTrade(tradeKey: string, setupId: number | null):
        Promise<{ tagged: boolean; reason: string | null }>;
      listSetups(includeRetired?: boolean): Promise<GymSetup[]>;
      logRenderer(level: string, message: string): void;
    };
  }
}
