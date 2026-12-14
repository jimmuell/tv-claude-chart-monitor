import 'dotenv/config';
import { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen, dialog, shell, Notification } from 'electron';
import fs from 'fs';
import path from 'path';
import { runAnalysis, getSnapshot, disconnect, setStatusCallback, setCdpPort, setApiKeyOverride, resetConnection, getKeyStatus, evalPage, setLessonsProvider, getPricePollExpr, peekBars, getActiveModelId, connectionState, setAiAnalysisEnabled } from './bridge';
import { registerAlert, checkCrossings, clearAlertForPrice, getArmedPrices } from './alert-monitor';
import { writeLevel, writeLevels, clearAll as clearAllLevels, buildAnnotations, invalidateStudyCache, writeTradePlan, clearTradePlan, writePatternMarkers, writeConfidence, setAnnotationsEnabled } from './annotator';
import { notifyVerdict, resetNotifier, notifyProblem } from './notifier';
import { submitMarketOrder, getCooldownStatus, getTradeWindowStatus } from './order-executor';
import { PnlTracker } from './pnl-tracker';
import { OrderImportWatcher } from './order-import';
import { LiveFeedReader } from './live-feed-reader';
import { CorrectionsStore } from './corrections-store';
import { OpeningBalanceStore } from './opening-balance-store';
import { DailyLedgerStore } from './daily-ledger-store';
import { PaperJournalStore } from './paper-journal-store';
import { currentSessionDate } from './session-clock-bridge';
import { sharedModule } from './shared-require';
import type { FeeConfig } from './fee-calculator';
import { loadSettings, saveSettings, getSettings } from './settings';
import { createManualAnalysis } from './manual-analysis';
import { TradeStore } from './trade-store';
import { GymTradeStore } from './gym-trade-store';
import { createSetupApi } from './gym-setup-api';
import { createPnlApi } from './gym-pnl-api';
import { buildPeriodWorkbook } from './gym-report-xlsx';
import { buildPeriodPdf } from './gym-report-pdf';
import { GymBackup, PRE_RESET, MANUAL } from './gym-backup';
import { analysisErrorPayload } from './status-payload';
import { runStartupStep, startupFailureText, type StartupFailure } from './startup-guard';
import { RecommendationStore } from './recommendation-store';
import { GradeRunner } from './grade-runner';
import type { AnalysisResult, PatternMarker, AlertCreatePayload, AutoTradeOutcome, AutoTradeStatus, OrderImportState, ChartMarkPayload, ChartMarkResult,
  SessionPatternScan, SessionMarksRequest, SessionMarksResult, SessionPatternHit, ChartChange,
  AiMode } from '../shared/types';
import { Scheduler } from './scheduler';
import { IPC } from '../shared/types';
import { parsePrice } from '../shared/utils';
import { formatAsHtml, docName } from './google-doc-formatter';
import { initLogger, logDir, logFilePath, logLine } from './logger';

// ── Confidence gate ───────────────────────────────────────────────────────

function readMinConfidence(): number {
  try {
    const raw = fs.readFileSync(
      path.join(app.getAppPath(), 'config', 'config.json'), 'utf-8'
    );
    const cfg = JSON.parse(raw) as { filter?: { minConfidence?: number } };
    return cfg.filter?.minConfidence ?? 0;
  } catch {
    return 0;
  }
}

// ── Window state persistence ──────────────────────────────────────────────

// ── Single instance ───────────────────────────────────────────────────────
// This runs before anything else in the main process: before the tray exists,
// before the order-history watcher polls, before the scheduler starts and before
// the bridge opens a CDP connection to TradingView. A second copy must never
// reach any of that — two trays showing the same number, two watchers on the same
// folder and two processes polling the live account is exactly the confusion this
// prevents.

/**
 * Claims the single-instance lock. Returns false in a second copy, which then has
 * nothing started to tear down and can leave immediately.
 */
function acquireSingleInstanceLock(): boolean {
  if (app.requestSingleInstanceLock()) return true;
  console.log(
    '[index] TVCM-SECOND-INSTANCE: TVCM is already running for this profile — quitting. ' +
    'The running copy has been brought forward.'
  );
  // exit(), not quit(): nothing has been initialised, so there is nothing to unwind,
  // and this guarantees the ready handler never runs.
  app.exit(0);
  return false;
}

const isPrimaryInstance = acquireSingleInstanceLock();

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  alwaysOnTop: boolean;
}

const STATE_PATH = path.join(app.getPath('userData'), 'window-state.json');
const PNL_STATE_PATH = path.join(app.getPath('userData'), 'pnl-window-state.json');
const MIN_WIDTH  = 380;
const MIN_HEIGHT = 500;
const DEF_WIDTH  = 420;
const DEF_HEIGHT = 700;

function loadState(): WindowState {
  try {
    return { width: DEF_WIDTH, height: DEF_HEIGHT, alwaysOnTop: true,
             ...JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) };
  } catch {
    return { width: DEF_WIDTH, height: DEF_HEIGHT, alwaysOnTop: true };
  }
}

function saveState(win: BrowserWindow): void {
  try {
    const b = win.getBounds();
    fs.writeFileSync(STATE_PATH, JSON.stringify({
      x: b.x, y: b.y, width: b.width, height: b.height,
      alwaysOnTop: win.isAlwaysOnTop(),
    }));
  } catch { /* ignore */ }
}

/** The Order History window's remembered size and position, or a sensible default. */
function loadPnlState(): { x?: number; y?: number; width: number; height: number } {
  try {
    return { width: 1040, height: 760, ...JSON.parse(fs.readFileSync(PNL_STATE_PATH, 'utf8')) };
  } catch {
    return { width: 1040, height: 760 };
  }
}

/** Remembers where the Order History window was left. */
function savePnlState(win: BrowserWindow): void {
  try {
    const b = win.getBounds();
    fs.writeFileSync(PNL_STATE_PATH, JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height }));
  } catch { /* ignore */ }
}

// ── Globals ───────────────────────────────────────────────────────────────

let mainWindow: BrowserWindow | null = null;
let tray:       Tray           | null = null;
let scheduler:  Scheduler      | null = null;
let lastResult: AnalysisResult | null = null;

let pnlTracker:      PnlTracker     | null = null;
let orderImport:     OrderImportWatcher | null = null;
let liveFeed:        LiveFeedReader | null = null;
let correctionsStore: CorrectionsStore | null = null;
let openingStore:     OpeningBalanceStore | null = null;
let ledgerStore:      DailyLedgerStore | null = null;
let paperJournal:     PaperJournalStore | null = null;
// GYM-TRADE-STORE: the permanent record every later TradingGYM feature reads from.
let gymTrades:        GymTradeStore     | null = null;
// GYM-BACKUP: copies of gym.db and paper-fills.json, the only record Jim has.
let gymBackup:        GymBackup         | null = null;
// GYM-TAG-BUTTON: the one surface the panel uses for setups and tags. Every IPC handler
// below forwards to this, which is what makes the handlers testable (gym-setup-api.ts).
const setupApi = createSetupApi({
  store:   () => gymTrades,
  openQty: () => liveFeed?.getState().brokerQty ?? null,
});
// GYM-PNL-VIEW: the period report the P&L window reads. Same shape — one forward per
// handler, so the behaviour is testable outside Electron (gym-pnl-api.ts).
const pnlApi = createPnlApi({
  store:  () => gymTrades,
  resets: () => ((paperJournal?.get('paper') as { resets?: unknown[] })?.resets ?? []),
});
// GYM-EXIT-TYPE: the pure half — turning a closing order into "stop / target / by hand".
const gymTradesLib = sharedModule('gym-trades.js') as {
  orderFieldsFromJournal: (journal: unknown) => Record<string, unknown>;
};
// GYM-SIGNAL-STORE: reading the AYN indicator's labels, and comparing one reading with
// what is already on record. The route itself is the page expression in that module.
const gymSignal = sharedModule('gym-signal.js') as {
  READ_EXPR: string;
  compare: (input: { reading: unknown; stored: unknown[]; seenAt: number }) =>
    { ok: boolean; failure: string | null; symbol?: string | null; resolution?: string | null;
      inserts: Array<Record<string, unknown>>; changes: Array<Record<string, unknown>>;
      refused: Array<{ reason: string }>; seen: number[]; vanished: number[]; seenAt?: number };
};
// GYM-CANDLE-SNAP: which bars belong to a trade, and when they exist yet.
const gymCandles = sharedModule('gym-candles.js') as {
  BARS_BEFORE: number; BARS_AFTER: number;
  stampToEpochSeconds: (stamp: string | null) => number | null;
  readyToSnapshot: (exit: number | null, now: number, timeframe: string | null) => boolean;
  windowFor: (bars: unknown[], entry: number | null, exit: number | null, opts?: unknown) =>
    { bars: unknown[]; partial: boolean; reason: string | null };
  worthStoring: (window: unknown) => boolean;
  withinChartReach: (bars: unknown[], epochSeconds: number | null) => boolean;
  snapshotRow: (tradeKey: string, timeframe: string | null, window: unknown) => Record<string, unknown>;
};
let pnlWindow:       BrowserWindow | null = null;
let trayTitleTimer:  ReturnType<typeof setInterval> | null = null;
/** TVCM-61: keeps the mode strip's clock honest and expires the off-hours switch. */
let modeTimer:       ReturnType<typeof setInterval> | null = null;
let tradeStore:      TradeStore     | null = null;
let recStore:        RecommendationStore | null = null;
let gradeRunner:     GradeRunner    | null = null;
let schedulerStarted = false;
let isQuitting       = false;
let firstShow        = false; // set to true when no saved position exists
let saveTimer:       ReturnType<typeof setTimeout> | null = null;

function debounceSave(win: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveState(win); saveTimer = null; }, 500);
}

// ── Context menu ──────────────────────────────────────────────────────────

const { trayMenuTemplate, escapeMenuLabel } = sharedModule('tray-menu.js') as {
  trayMenuTemplate: (s: { panelVisible?: boolean; alwaysOnTop?: boolean; paperMode?: boolean;
                         modeLine?: string; canAutoOffHours?: boolean;
                         autoOffHours?: boolean }) => TrayMenuItem[];
  escapeMenuLabel:  (label: string | undefined) => string;
};

interface TrayMenuItem {
  id?: string; label?: string; type?: string; checked?: boolean; enabled?: boolean;
  submenu?: TrayMenuItem[];
}

/** What each tray menu id does. The template itself knows only labels and nesting. */
function trayMenuActions(): Record<string, (checked: boolean) => void> {
  return {
    togglePanel:   () => toggleWindow(),
    refreshNow:    () => { void manualAnalysis.run(); },
    alwaysOnTop:   (checked) => {
      mainWindow?.setAlwaysOnTop(checked, 'floating');
      if (mainWindow) saveState(mainWindow);
      rebuildMenu();
    },
    pnlWindow:     () => openPnlWindow(),
    // GYM-BACKUP: one click copies gym.db and paper-fills.json, and says where they went.
    saveRecord:    () => saveTradingRecordNow(),
    paperMode:     (checked) => setPaperMode(checked),
    autoOffHours:  (checked) => setAutoOffHours(checked),
    openLogFolder: () => { void shell.openPath(logDir()); },
    resetRecorder: () => { void confirmResetTradeRecorder(); },
    quit:          () => { isQuitting = true; app.quit(); },
  };
}

/** Turns the pure template into an Electron menu by attaching each id's action. */
function toElectronTemplate(items: TrayMenuItem[], actions: Record<string, (checked: boolean) => void>): Electron.MenuItemConstructorOptions[] {
  return items.map((item) => {
    if (item.type === 'separator') return { type: 'separator' as const };
    const out: Electron.MenuItemConstructorOptions = { label: escapeMenuLabel(item.label) };
    if (item.type === 'checkbox') { out.type = 'checkbox'; out.checked = item.checked; }
    if (item.enabled === false) out.enabled = false;
    if (item.submenu) out.submenu = toElectronTemplate(item.submenu, actions);
    const action = item.id ? actions[item.id] : undefined;
    if (action) out.click = (mi) => action(!!mi.checked);
    return out;
  });
}

/** When the newest analysis landed, so every surface can say "last 9:17 AM CT". */
let lastAnalysisAt: number | null = null;

/** Today's AI call tally, kept on disk so a restart does not hide what has been spent. */
let callLog: AiCallLog = { date: null, inWindow: 0, offHours: 0 };

/** Where the tally lives. */
function callLogPath(): string {
  return path.join(app.getPath('userData'), 'ai-calls.json');
}

/** Read the tally at startup; a missing or broken file simply starts from zero. */
function loadCallLog(): void {
  try { callLog = JSON.parse(fs.readFileSync(callLogPath(), 'utf8')) as AiCallLog; }
  catch { callLog = aiCalls.emptyLog(); }
}

/** Count one analysis against today, in the bucket it was made in. */
function countAiCall(now: number): void {
  const inWindow = aiGate.insideAutoWindow(getSettings(), now) && aiGate.isTradingDay(now);
  callLog = aiCalls.record(callLog, now, inWindow);
  try { fs.writeFileSync(callLogPath(), JSON.stringify(callLog)); }
  catch { /* the count is a convenience; never let it break an analysis */ }
}

/** Turn automatic off-hours analysis on or off, from the tray or the panel. */
function setAutoOffHours(on: boolean): void {
  saveSettings({ ...getSettings(), autoOffHours: on, autoOffHoursSetAt: on ? Date.now() : null });
  rebuildMenu();
  mainWindow?.webContents.send(IPC.AI_WINDOW_STATUS_PUSH, currentMode());
}

/**
 * Switch automatic off-hours analysis off when it has served its purpose — at the next
 * window start, or the moment CME shuts. Called on a timer and after every analysis, so
 * a switch left on cannot quietly spend all week.
 */
function enforceOffHoursExpiry(): void {
  const settings = getSettings();
  const why = aiGate.offHoursShouldStop(settings, Date.now());
  if (!why) return;
  saveSettings({ ...settings, autoOffHours: false, autoOffHoursSetAt: null });
  console.log(`[ai-gate] ${aiGate.OFF_HOURS_STOPPED_CODE}: auto off-hours switched off — ${why}`);
  rebuildMenu();
  mainWindow?.webContents.send(IPC.AI_WINDOW_STATUS_PUSH, currentMode());
}

/** The one description of TVCM's analysis mode, for the panel strip and the tray. */
function currentMode(): AiMode {
  const now = Date.now();
  return aiGate.describeMode(getSettings(), now, {
    lastAnalysisAt, callsText: aiCalls.describeCalls(callLog, now),
  });
}

function rebuildMenu(): void {
  if (!tray || !mainWindow) return;
  const mode = currentMode();
  const template = trayMenuTemplate({
    panelVisible: mainWindow.isVisible(),
    alwaysOnTop:  mainWindow.isAlwaysOnTop(),
    paperMode:    paperMode(),
    modeLine:     aiGate.trayModeLine(getSettings(), Date.now(), { lastAnalysisAt }),
    canAutoOffHours: mode.canAutoOffHours,
    autoOffHours:    mode.autoOffHours,
  });
  tray.setContextMenu(Menu.buildFromTemplate(toElectronTemplate(template, trayMenuActions())));
}


// ── Renderer watchdogs (TVCM-UI-*) ────────────────────────────────────────

/**
 * Log renderer crashes, hangs, failed loads and reloads, and bring the panel
 * back when it is safe to do so. Without this a blank panel left no trace.
 */
function attachRendererWatchdogs(win: BrowserWindow): void {
  const wc = win.webContents;

  // The renderer process died. Reloading is safe: all state is re-fetched.
  wc.on('render-process-gone', (_e, details) => {
    console.error(`[TVCM-UI-GONE] renderer gone reason=${details.reason} exitCode=${details.exitCode}`);
    if (details.reason !== 'clean-exit' && !isQuitting) {
      try { wc.reload(); console.log('[TVCM-UI-GONE] reloaded the panel'); }
      catch (err) { console.error('[TVCM-UI-GONE] reload failed:', (err as Error).message); }
    }
  });

  // Hung on the main thread. Not auto-recovered: a forced reload here would
  // throw away whatever the renderer was in the middle of.
  wc.on('unresponsive', () => {
    console.error('[TVCM-UI-UNRESPONSIVE] the panel stopped responding');
  });
  wc.on('responsive', () => {
    console.log('[TVCM-UI-RESPONSIVE] the panel is responding again');
  });

  // Vite not up yet in dev, or a missing bundle when packaged.
  //
  // TVCM-67: it used to log and stop, which left the window painted in its background
  // colour and nothing else — a dark rectangle with no explanation and nothing in any log
  // a user reads. A subframe failing is not the panel failing, so only the main frame
  // paints the message.
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    console.error(`[TVCM-UI-LOADFAIL] ${code} ${desc} url=${url}`);
    if (isMainFrame === false) return;
    // -3 is ERR_ABORTED, which is what a superseded navigation reports; it is not a fault.
    if (code === -3) return;
    const html = panelLoadFailureHtml(code, desc, url, { packaged: app.isPackaged });
    void wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });

  // Distinguishes a reload from first paint, which matters when reading the log
  // back: a reload Jim did not ask for is itself a symptom.
  let loads = 0;
  wc.on('did-finish-load', () => {
    loads += 1;
    if (loads > 1) console.warn(`[TVCM-UI-RELOAD] panel reloaded (load #${loads})`);
    else console.log('[TVCM-UI-LOAD] panel loaded');
  });
}

// ── Window toggle ─────────────────────────────────────────────────────────

function toggleWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    mainWindow.hide();
  } else {
    if (firstShow) {
      positionNearTray(mainWindow);
      firstShow = false;
    }
    // TVCM-67: re-asserts the Space pinning, then shows without stealing focus. Set once
    // at creation it went stale over three days of Spaces coming and going, and the panel
    // was ordered onto a desktop Jim was not on.
    showOnCurrentSpace(mainWindow);
    // A failure recorded before the panel existed still has to be seen.
    for (const f of pendingStartupFailures) {
      mainWindow.webContents.send(IPC.ANALYZE_STATUS, 'error', startupFailureText(f));
    }
    startSchedulerOnce();
  }
  rebuildMenu();
}

/**
 * Bring the panel up to show the result of a manual Refresh.
 *
 * Deliberately NOT toggleWindow(): that always starts the automatic scheduler, and a
 * manual refresh off-hours must leave TVCM manual (TVCM-62). The scheduler is started
 * only when the automatic gate would allow a run anyway, which preserves the in-window
 * behaviour of opening the panel.
 */
function showPanelForManualRun(): void {
  if (!mainWindow) return;
  if (!mainWindow.isVisible() || mainWindow.isMinimized()) {
    if (firstShow) { positionNearTray(mainWindow); firstShow = false; }
    showOnCurrentSpace(mainWindow);
    for (const f of pendingStartupFailures) {
      mainWindow.webContents.send(IPC.ANALYZE_STATUS, 'error', startupFailureText(f));
    }
  }
  if (aiGate.aiAutoAllowed(getSettings(), Date.now())) startSchedulerOnce();
  rebuildMenu();
}

/** One analysis, now, for both the tray item and the panel's Refresh button. */
const manualAnalysis = createManualAnalysis({
  manualAllowed: () => aiGate.aiManualAllowed(getSettings()),
  offReason:     () => aiGate.AI_OFF_REASON,
  runAnalysis:   () => runAnalysis(),
  onStatus:      (status, message) =>
    mainWindow?.webContents.send(IPC.ANALYZE_STATUS, status, message),
  onResult:      (result) => {
    lastResult = result;
    recordAndGrade(result);
    rebuildMenu();
    mainWindow?.webContents.send(IPC.ANALYSIS_PUSH, result);
    evaluateAutoTrade(result);
    if (getSettings().autoDraw) autoDrawResult(result);
  },
  showPanel:     () => showPanelForManualRun(),
});

/**
 * Open the panel at launch without a tray click, so an unattended run can be
 * screenshotted or driven. Same opt-in shape as TVCM_AUTOSTART_SCHEDULER.
 */
function maybeShowPanel(): void {
  if (process.env.TVCM_SHOW_PANEL === '1') {
    console.log('[index] TVCM_SHOW_PANEL=1 — opening the panel without a tray click');
    toggleWindow();
  }
}

/**
 * Open the Order History & P&L window at launch, so an unattended run can be
 * screenshotted or driven. Same opt-in shape as TVCM_SHOW_PANEL; the only other
 * way in is a right-click on the tray.
 */
function maybeOpenPnlWindow(): void {
  if (process.env.TVCM_OPEN_PNL === '1') {
    console.log('[index] TVCM_OPEN_PNL=1 — opening the P&L window without a tray click');
    openPnlWindow();
  }
}

/**
 * Start the scheduler without the panel. The training runner needs the app
 * analysing unattended, and the only other way in is a tray click.
 */
function maybeAutostartScheduler(): void {
  if (process.env.TVCM_AUTOSTART_SCHEDULER === '1') {
    console.log('[index] TVCM_AUTOSTART_SCHEDULER=1 — starting the scheduler without the panel');
    startSchedulerOnce();
  }
}

function startSchedulerOnce(): void {
  // The scheduler runs whenever AI is on at all; its per-tick gate decides whether each
  // bar close actually costs anything (TVCM-46). Only the kill switch stops it entirely.
  if (!aiGate.aiAllowed(getSettings())) {
    console.log(`[scheduler] ${aiGate.AI_OFF_MESSAGE} — not starting`);
    return;
  }
  const status = aiGate.autoStatusText(getSettings(), Date.now());
  if (status) console.log(`[scheduler] ${status}`);
  if (!schedulerStarted) {
    schedulerStarted = true;
    if (getSettings().autoRefresh !== false) {
      // A scheduler that fails to start means no analysis ever happens, which
      // is silent by nature — so it is reported like any other startup step.
      runStartupStep('scheduler', () => scheduler?.start(), (f) => {
        const text = startupFailureText(f);
        console.error('[startup]', text);
        try { notifyProblem('TV Chart Monitor — startup problem', text); } catch { /* ignore */ }
        mainWindow?.webContents.send(IPC.ANALYZE_STATUS, 'error', text);
      });
    }
  }
}

// ── First-launch positioning ──────────────────────────────────────────────

function positionNearTray(win: BrowserWindow): void {
  if (!tray) return;
  const tb = tray.getBounds();
  const wb = win.getBounds();
  const { workArea } = screen.getDisplayMatching(tb);

  let x = Math.round(tb.x + tb.width / 2 - wb.width / 2);
  const aboveTaskbar = tb.y > workArea.y + workArea.height / 2;
  let y = aboveTaskbar
    ? tb.y - wb.height - 4
    : tb.y + tb.height + 4;

  x = Math.max(workArea.x, Math.min(x, workArea.x + workArea.width  - wb.width));
  y = Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - wb.height));
  win.setPosition(x, y);
}

// ── App ───────────────────────────────────────────────────────────────────

function resolveTradePlanNumbers(result: AnalysisResult): { entry: number; stop: number; target: number } | null {
  const tp  = result.commentary.trade_plan;
  const hpt = result.commentary.highest_probability_trade;

  // HPT has priority — it is always the highest-conviction setup.
  if (hpt) {
    const entry  = parsePrice(hpt.entry_zone);
    const stop   = parsePrice(hpt.stop);
    const target = parsePrice(hpt.targets);
    if (entry != null && stop != null && target != null) {
      return { entry, stop, target };
    }
  }
  // Fallback to trade_plan exact numeric values.
  if (tp && tp.entry != null && tp.stop != null && tp.target != null) {
    return { entry: tp.entry, stop: tp.stop, target: tp.target };
  }
  return null;
}

// Build stop/target from configured dollar amounts so R:R is always consistent.
// MES: 1 tick = $1.25, tick size = 0.25 pts.
function configuredBracket(entry: number, dir: 'long' | 'short'): { stop: number; target: number } {
  const s = getSettings();
  const TICK_VALUE = 1.25;
  const TICK_SIZE  = 0.25;
  const stopOffset   = Math.round(s.autoTradeStopDollars   / TICK_VALUE) * TICK_SIZE;
  const targetOffset = Math.round(s.autoTradeTargetDollars / TICK_VALUE) * TICK_SIZE;
  return dir === 'long'
    ? { stop: entry - stopOffset, target: entry + targetOffset }
    : { stop: entry + stopOffset, target: entry - targetOffset };
}

/** Push one auto-trade decision (and its reason) to the panel. */
function pushAutoTradeStatus(
  outcome: AutoTradeOutcome,
  reason: string,
  direction?: 'long' | 'short',
): void {
  console.log(`[auto-trade] ${outcome}: ${reason}`);
  const status: AutoTradeStatus = { outcome, reason, at: Date.now(), direction };
  mainWindow?.webContents.send(IPC.AUTO_TRADE_STATUS, status);
}

/**
 * The single auto-trade decision path, shared by the scheduler and by on-demand
 * analysis (these were two near-identical copies).
 *
 * Every branch that declines to trade now reports WHY via pushAutoTradeStatus,
 * so the panel can answer "why isn't it trading?" without a console trace.
 */
function evaluateAutoTrade(result: AnalysisResult): void {
  const sv          = result.commentary.setup_verdict;
  const conf        = result.commentary.confidence ?? 1;
  const minConf     = readMinConfidence();
  const confOk      = conf >= minConf;
  const enabled     = getSettings().autoTrade;
  const directional = sv === 'valid_long' || sv === 'valid_short';
  const pct         = (n: number) => `${(n * 100).toFixed(0)}%`;

  console.log(`[auto-trade] verdict=${sv} conf=${pct(conf)} confOk=${confOk} autoTrade=${enabled}`);

  const willTrade = enabled && directional && confOk;
  // A call the rules lever blocked must not ping Jim — it is recorded and graded
  // in the background, but it is explicitly not something to act on.
  if (getSettings().notifications && !willTrade && !result.blocked) {
    notifyVerdict(sv, result.commentary.headline);
  }

  // Auto-trade switched off — nothing to report, the UI hides the row anyway.
  if (!enabled) return;

  if (!directional) {
    pushAutoTradeStatus('skipped', `No directional setup — verdict was "${sv}"`);
    return;
  }
  if (!confOk) {
    pushAutoTradeStatus('skipped', `Confidence ${pct(conf)} is below the ${pct(minConf)} minimum`);
    return;
  }

  const bracket = resolveTradePlanNumbers(result);
  if (!bracket) {
    pushAutoTradeStatus('skipped', 'No entry/stop/target in the trade plan');
    return;
  }

  const dir = sv === 'valid_long' ? 'long' : 'short';
  const cb  = configuredBracket(bracket.entry, dir);
  console.log(`[auto-trade] FIRING ${dir.toUpperCase()} entry=${bracket.entry} stop=${cb.stop} target=${cb.target}`);
  pnlTracker?.suppressNextEntry();

  submitMarketOrder(dir, cb.stop, cb.target, bracket.entry, getSettings().autoTradeTrailingStop)
    .then(attempt => {
      pushAutoTradeStatus(attempt.outcome, attempt.reason, dir);
      if (attempt.outcome === 'submitted' && tradeStore) {
        tradeStore.recordEntry({
          symbol:        result.symbol,
          timeframe:     result.timeframe,
          direction:     dir,
          entry_price:   bracket.entry,
          stop_price:    cb.stop,
          target_price:  cb.target,
          trailing_stop: getSettings().autoTradeTrailingStop,
          rr_planned:    result.commentary.trade_plan?.rr ?? null,
          verdict:       sv as 'valid_long' | 'valid_short',
          headline:      result.commentary.headline ?? null,
          objective:     result.commentary.objective ?? null,
          steps_json:    JSON.stringify(result.commentary.steps_what_happened ?? []),
          structure:     result.commentary.structure_read ?? null,
          rationale:     result.commentary.trade_plan?.rationale ?? null,
          patterns_json: JSON.stringify(
            result.commentary.candlestick_patterns?.map(p => p.name) ?? []
          ),
          confidence:    result.commentary.confidence ?? null,
          account_type:  pnlTracker?.getSnapshot().accountType ?? null,
        });
      }
    })
    .catch(err => pushAutoTradeStatus('error', (err as Error).message, dir));
}

// Shared CommonJS module (not compiled by tsc) — loaded the same way bridge.ts
// loads src/shared/*.js. Pure and dependency-free.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupKeyFor } = require(path.join(app.getAppPath(), 'src/shared/setup-normaliser')) as {
  setupKeyFor(labels: unknown): string;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { detectSkippedBars } = require(path.join(app.getAppPath(), 'src/shared/pacing')) as {
  detectSkippedBars(prev: number | null, curr: number, timeframe: string, analysisMs: number | null):
    { message: string } | null;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
// TVCM-61: how many AI calls today, split in-window vs off-hours, so the cost is visible.
const aiCalls = require(path.join(app.getAppPath(), 'src/shared/ai-calls.js')) as {
  emptyLog(): AiCallLog;
  record(log: AiCallLog | null, now: number, inWindow: boolean): AiCallLog;
  todayCounts(log: AiCallLog | null, now: number): { inWindow: number; offHours: number };
  describeCalls(log: AiCallLog | null, now: number): string;
};
interface AiCallLog { date: string | null; inWindow: number; offHours: number }

// TVCM-58: finds every pattern in the session, and builds the marks for them.
const sessionPatterns = require(path.join(app.getAppPath(), 'src/shared/session-patterns.js')) as {
  scanSession(bars: unknown[], opts?: unknown): {
    sessionDate: string | null; outcomeBars: number; barsScanned: number; barsInSession: number;
    coveredFrom: number | null; coveredTo: number | null; partial: boolean;
    hits: unknown[]; summary: Array<Record<string, unknown>>;
  };
  summaryLine(row: unknown): string;
};
const sessionMarks = require(path.join(app.getAppPath(), 'src/shared/session-marks.js')) as {
  DEFAULT_CAP: number;
  buildMarks(hits: unknown[], opts?: unknown): {
    marks: unknown[]; totalMarks: number; totalPatterns: number;
    capped: boolean; cap: number; note: string | null;
  };
  sessionMarksExpression(marks: unknown[]): string;
  clearSessionExpression(): string;
  stackPlanFor(input: unknown): { priceStep: number; levels: number };
};

// TVCM-64: notices when Jim changes the chart under TVCM's own marks.
const chartWatch = require(path.join(app.getAppPath(), 'src/shared/chart-watch.js')) as {
  createChartWatch(deps: {
    clearSessionMarks?: () => Promise<unknown>;
    clearCardBox?:      () => Promise<unknown>;
    notify?:            (change: ChartChange) => void;
  }): { see(reading: unknown): Promise<ChartChange | null>; current(): unknown };
};

/** How far back to ask for bars when scanning a session. TradingView answers with what it has. */
const SESSION_BAR_COUNT = 1500;

/**
 * Read the bars TradingView holds and run TVCM's own pattern rules over the session.
 * Read-only and free: no AI call, no chart write, nothing clicked.
 */
async function scanSessionNow(): Promise<SessionPatternScan> {
  const peek = await peekBars(SESSION_BAR_COUNT);
  if (!peek || !Array.isArray(peek.candles) || peek.candles.length === 0) {
    return { ok: false, error: 'TVCM-SESSION-NO-BARS', sessionDate: null, outcomeBars: 0,
             barsScanned: 0, barsInSession: 0, coveredFrom: null, coveredTo: null,
             partial: false, timeframe: null, hits: [], summary: [] };
  }
  // The newest bar is still forming, so it is not a closed bar (context.js:239).
  const closed = peek.candles.slice(0, -1);
  const out = sessionPatterns.scanSession(closed, { outcomeBars: outcomeBarsSetting() });
  return {
    ok: true,
    sessionDate: out.sessionDate, outcomeBars: out.outcomeBars,
    barsScanned: out.barsScanned, barsInSession: out.barsInSession,
    coveredFrom: out.coveredFrom, coveredTo: out.coveredTo, partial: out.partial,
    timeframe: peek.timeframe ?? null,
    hits: out.hits as SessionPatternHit[],
    summary: out.summary.map(row => ({
      ...row, line: sessionPatterns.summaryLine(row),
    })) as SessionPatternScan['summary'],
  };
}

/**
 * How much price the chart is showing, and how tall the pane is in pixels (TVCM-64).
 *
 * Read-only and cheap. Null when the chart will not say — a parked renderer, a chart
 * mid-load, no CDP — and the caller then falls back to the old bar-range rule rather
 * than drawing nothing.
 */
async function readChartViewport(): Promise<{ priceRange: number; panePixels: number } | null> {
  try {
    const out = (await evalPage(`(() => {
      try {
        var chart = window.TradingViewApi.activeChart();
        var pane = chart.getPanes ? chart.getPanes()[0] : null;
        if (!pane) return null;
        var ps = pane.getMainSourcePriceScale ? pane.getMainSourcePriceScale() : null;
        var r = ps && ps.getVisiblePriceRange ? ps.getVisiblePriceRange() : null;
        var h = typeof pane.getHeight === 'function' ? pane.getHeight() : null;
        if (!r || h == null) return null;
        return { priceRange: Math.abs(Number(r.to) - Number(r.from)), panePixels: Number(h) };
      } catch (e) { return null; }
    })()`)) as { priceRange?: number; panePixels?: number } | null;
    if (!out || !Number.isFinite(Number(out.priceRange)) || !Number.isFinite(Number(out.panePixels))) return null;
    return { priceRange: Number(out.priceRange), panePixels: Number(out.panePixels) };
  } catch {
    return null;
  }
}

/** A chart timeframe ("1", "5", "1D") as seconds per bar. */
function barSecondsOf(timeframe: string | null): number {
  const n = Number(timeframe);
  if (Number.isFinite(n) && n > 0) return n * 60;
  if (timeframe === 'D' || timeframe === '1D') return 86_400;
  return 60;
}

/** How many bars count as "what happened next". A setting, defaulting to five. */
function outcomeBarsSetting(): number {
  const n = Number(getSettings().patternOutcomeBars);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5;
}

// TVCM-57: builds the page expressions that box a pattern's candles on Jim's chart.
const chartHighlight = require(path.join(app.getAppPath(), 'src/shared/chart-highlight.js')) as {
  markRequestFor(pattern: unknown): { bars: unknown[]; label: string; barSeconds: number } | null;
  highlightExpression(input: { bars: unknown[]; label: string; barSeconds?: number }): string | null;
  clearExpression(): string;
};

const { evaluateRules, rulesVersion } = require(path.join(app.getAppPath(), 'src/shared/rules')) as {
  evaluateRules(call: { setup_key: string | null; confidence: number | null; bar_time: number },
                rules: unknown): { blocked: boolean; reason: string | null };
  rulesVersion(rules: unknown, appVersion: string): string;
};

// Haiku 4.5 list price. Cost is derived from the usage the API reports, never
// estimated from character counts.
// Electron's stdout is not captured when the app runs detached, which made a
// blank panel or a crash during a live session impossible to investigate after
// the fact. The log file is now always on — see logger.ts. TVCM_LOG_FILE is
// still honoured as a second destination for training runs that want their own
// file, but it is no longer what decides whether anything gets logged.
initLogger();

if (process.env.TVCM_LOG_FILE) {
  const logPath = process.env.TVCM_LOG_FILE;
  const stamp = () => new Date().toISOString().slice(11, 23);
  for (const level of ['log', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      try {
        fs.appendFileSync(logPath, `${stamp()} [${level}] ${args.map(String).join(' ')}\n`);
      } catch { /* logging must never break the app */ }
    };
  }
}

const USD_PER_INPUT_MTOK  = 1.0;
const USD_PER_OUTPUT_MTOK = 5.0;

/** Dollar cost of one analysis from its reported token usage. */
function costOf(inputTokens: number | null, outputTokens: number | null): number | null {
  if (inputTokens === null && outputTokens === null) return null;
  return ((inputTokens ?? 0) / 1e6) * USD_PER_INPUT_MTOK
       + ((outputTokens ?? 0) / 1e6) * USD_PER_OUTPUT_MTOK;
}

/** The rules in force right now, and their stable version hash. */
function currentRules(): { rules: unknown; version: string } {
  const rules = getSettings().rules;
  return { rules, version: rulesVersion(rules, app.getVersion()) };
}

/**
 * Save one recommendation at bar close — every verdict, not just tradeable ones.
 * Deduped on symbol+timeframe+bar+mode, so a manual refresh cannot double-count.
 */
function saveRecommendation(result: AnalysisResult): { blocked: boolean; reason: string | null; version: string } {
  const fallback = { blocked: false, reason: null as string | null, version: '' };
  if (!recStore) return fallback;
  try {
    const c    = result.commentary;
    const plan = c.trade_plan ?? null;
    const dir  = plan?.direction === 'long' || plan?.direction === 'short'
      ? plan.direction
      : c.setup_verdict === 'valid_long' ? 'long'
      : c.setup_verdict === 'valid_short' ? 'short'
      : 'none';

    // Setup labels: the detected patterns plus the named high-probability setup.
    const setups: string[] = [
      ...(c.candlestick_patterns?.map(p => p.name) ?? []),
      ...(c.highest_probability_trade?.setup ? [c.highest_probability_trade.setup] : []),
    ].filter(Boolean);

    const setupKey = setupKeyFor(setups);
    const { rules, version } = currentRules();
    // The lever runs AFTER analysis, so blocking never changes what the model said.
    const verdict = evaluateRules(
      { setup_key: setupKey, confidence: typeof c.confidence === 'number' ? c.confidence : null,
        bar_time: result.closedBarTime },
      rules,
    );

    const usage = (c as unknown as { usage?: { inputTokens: number | null; outputTokens: number | null } }).usage ?? null;
    const inTok  = usage ? usage.inputTokens  : null;
    const outTok = usage ? usage.outputTokens : null;

    const id = recStore.save({
      created_at:   Date.now(),
      symbol:       result.symbol,
      timeframe:    result.timeframe,
      bar_time:     result.closedBarTime,
      bar_price:    result.closedBarPrice ?? null,
      verdict:      c.setup_verdict,
      direction:    dir,
      confidence:   typeof c.confidence === 'number' ? c.confidence : null,
      entry:        plan?.entry  ?? null,
      stop:         plan?.stop   ?? null,
      target:       plan?.target ?? null,
      rr_planned:   plan?.rr     ?? null,
      setups_json:  JSON.stringify(setups),
      setup_key:    setupKey,
      blocked:        verdict.blocked ? 1 : 0,
      blocked_reason: verdict.reason,
      rules_version:  version,
      input_tokens:   inTok,
      output_tokens:  outTok,
      cost_usd:       costOf(inTok, outTok),
      analysis_ms:    typeof result.analysisMs === 'number' ? result.analysisMs : null,
      structure:    c.structure_read ?? null,
      replay_mode:  result.replayMode ? 1 : 0,
      account_type: pnlTracker?.getSnapshot().accountType ?? null,
      app_version:  app.getVersion(),
      model_id:     getActiveModelId(),
      raw_json:     JSON.stringify(c).slice(0, 20000),
    });
    if (id === null) {
      console.log(`[recommendations] bar ${result.closedBarTime} already saved — skipped (dedup)`);
    }
    if (verdict.blocked) {
      console.log(`[recommendations] BLOCKED: ${verdict.reason}`);
    }
    return { blocked: verdict.blocked, reason: verdict.reason, version };
  } catch (err) {
    // Never let bookkeeping break the analysis pipeline.
    console.error('[recommendations] TVCM-REC-SAVE-FAILED:', (err as Error).message);
    return fallback;
  }
}

/**
 * Save the call, stamp the lever's verdict onto the result for the panel, then
 * grade whatever the fresh bars can now settle. Blocked calls are graded too —
 * shadow grading is how the scorecard shows what a rule costs.
 */
let lastAnalysedBarTime: number | null = null;
/** Startup failures seen before the panel existed, replayed when it opens. */
const pendingStartupFailures: StartupFailure[] = [];

function recordAndGrade(result: AnalysisResult): void {
  // Both the scheduler and a manual Refresh land here, so it is the one honest place to
  // say "an analysis happened" — for the strip's clock and for the cost counter.
  lastAnalysisAt = Date.now();
  countAiCall(lastAnalysisAt);
  enforceOffHoursExpiry();
  // Replay stepped faster than the analysis? Then a bar went by with no call.
  if (result.replayMode) {
    const warn = detectSkippedBars(
      lastAnalysedBarTime, result.closedBarTime, result.timeframe,
      typeof result.analysisMs === 'number' ? result.analysisMs : null,
    );
    result.pacingWarning = warn ? warn.message : null;
    if (warn) console.warn(`[pacing] TVCM-TRAIN-BARS-SKIPPED: ${warn.message}`);
  }
  lastAnalysedBarTime = result.closedBarTime;

  const verdict = saveRecommendation(result);
  result.blocked = verdict.blocked;
  result.blockedReason = verdict.reason;
  result.rulesVersion = verdict.version;
  void gradeRunner?.run().catch((err: unknown) =>
    console.error('[grade-runner] TVCM-GRADE-FAILED:', (err as Error).message));
}

function autoDrawResult(result: AnalysisResult): void {
  const levels = result.commentary.key_levels_to_watch;
  if (levels && levels.length > 0) {
    writeLevels(buildAnnotations(levels, result.closedBarPrice, getArmedPrices()))
      .catch(err => console.error('[auto-draw levels]', (err as Error).message));
  }

  const bracket = resolveTradePlanNumbers(result);
  if (bracket) {
    writeTradePlan(bracket.entry, bracket.stop, bracket.target)
      .catch(err => console.error('[auto-draw tp]', (err as Error).message));
  } else {
    clearTradePlan()
      .catch(err => console.error('[auto-draw tp clear]', (err as Error).message));
  }

  const patterns = result.commentary.candlestick_patterns;
  if (patterns && patterns.length > 0) {
    const markers: PatternMarker[] = patterns.slice(0, 4).map(p => ({
      bar_offset: p.bar_offset,
      label:      p.name.slice(0, 12),
      signal:     p.signal === 'bullish' ? 1 : p.signal === 'bearish' ? -1 : 0,
    }));
    writePatternMarkers(markers)
      .catch(err => console.error('[auto-draw markers]', (err as Error).message));
  } else {
    writePatternMarkers([])
      .catch(err => console.error('[auto-draw markers clear]', (err as Error).message));
  }

  const pct = Math.round((result.commentary.confidence ?? 0) * 100);
  const verdict = result.commentary.setup_verdict;
  const dir = verdict === 'valid_long' || verdict === 'valid_long_was' ? 'Long'
            : verdict === 'valid_short' || verdict === 'valid_short_was' ? 'Short'
            : '';
  writeConfidence(pct, dir)
    .catch(err => console.error('[auto-draw confidence]', (err as Error).message));

}

type TrayTitleOpts = {
  now?: number; staleMinutes?: number; isTestProfile?: boolean;
  paperMode?: boolean; source?: string | null; switchHint?: string | null; feedReason?: string | null;
  feedSource?: string | null; crossCheck?: unknown; lastKnown?: boolean;
  appliedCorrections?: string[];
  /** The CDP connection's own state, so "lost" can be said differently from "no broker". */
  cdpState?: string; cdpLostAt?: number | null;
  /** Paper only: the reset lines and the subtotals either side of them (TVCM-50). */
  paperResets?: string[];
  paperSegments?: import('../shared/types').PaperSegmentSubtotal[];
  /** No account can be read at all: show the instruction, never another day (TVCM-53). */
  accountGateShut?: boolean;
  gateState?: string | null;
  feedBrokerId?: string | null;
  /** TVCM-65: the missing fill TVCM solved, so a shut gate can name the fix. */
  feedSuggestion?: unknown;
};
const { trayTitleColoured, trayTooltip } = sharedModule('tray-title.js') as {
  trayTitleColoured: (s: OrderImportState | null, o?: TrayTitleOpts) => string;
  trayTooltip:       (s: OrderImportState | null, o?: TrayTitleOpts) => string;
};

const liveFeedLib = sharedModule('live-feed.js') as {
  brokerSessionGross: (payload: unknown, prevDayBalance: number | null) => number | null;
};

/**
 * The balance this trading session OPENED with, which the missing-fill solve subtracts
 * from today's. TVCM records it itself at the session open while the account is flat
 * (TVCM-37); the hand-typed setting is only read for sessions it never saw the start of,
 * and a session that first came into view after trading had begun stays UNKNOWN rather
 * than be guessed at. Null here is what makes the banner ask Jim for the price.
 */
function openingBalance(currentSession: string | null): number | null {
  if (!currentSession || !openingStore) return null;
  const mode = paperMode() ? 'paper' : 'live';
  const settings = getSettings();
  return openingStore.resolve(mode, currentSession,
    settings.openingBalanceOverride ?? null, settings.prevDayBalance ?? null).balance;
}

const { mergePnl, mergedToImportState, withTodayRow } = sharedModule('pnl-merge.js') as {
  mergePnl: (i: Record<string, unknown>) => import('../shared/types').MergedPnlState;
  mergedToImportState: (m: unknown, c: unknown, f: unknown) => OrderImportState;
  withTodayRow: (list: import('../shared/types').SessionListItem[], today: string | null,
                 note: string | null) => import('../shared/types').SessionListItem[];
};

const aiGate = sharedModule('ai-gate.js') as {
  AI_OFF_MESSAGE: string; AI_OFF_REASON: string; AI_OFF_CODE: string;
  AI_OUTSIDE_WINDOW_CODE: string;
  aiAllowed: (settings: unknown) => boolean;
  aiAutoAllowed: (settings: unknown, now?: number) => boolean;
  aiManualAllowed: (settings: unknown) => boolean;
  aiOffReason: (settings: unknown) => string | null;
  autoWindowText: (settings: unknown) => string;
  autoStatusText: (settings: unknown, now?: number) => string | null;
  insideAutoWindow: (settings: unknown, now?: number) => boolean;
  isTradingDay: (now?: number) => boolean;
  offHoursShouldStop: (settings: unknown, now?: number) => string | null;
  OFF_HOURS_STOPPED_CODE: string;
  marketOpen: (now?: number) => boolean;
  describeMode: (settings: unknown, now?: number, extra?: unknown) => AiMode;
  trayModeLine: (settings: unknown, now?: number, extra?: unknown) => string;
};

const correctionsLib = sharedModule('corrections.js') as {
  reviewCorrection: (c: unknown, ctx: Record<string, unknown>) => { id: string; needsReview: boolean; problems: string[] };
  reviewText: (r: unknown) => string | null;
  correctionOutcome: (state: unknown, made: unknown) => { ok: boolean; reason: string | null };
};

/**
 * Jim's corrections with today's rules applied to each one. Nothing is removed or
 * changed — a correction that no longer passes is simply marked, so he can decide.
 * TVCM-42: the 7,375.67 fill he accepted is not a price MES ever traded.
 */
function correctionsWithReview(): unknown[] {
  const mode = paperMode() ? 'paper' : 'live';
  const rows = correctionsStore?.list(mode) ?? [];
  return rows.map((c) => {
    const opening = openingStore?.get(mode, c.sessionDate) as
      (import('../shared/types').OpeningBalanceRecord & { changedAt?: number | null; previousBalance?: number | null }) | null;
    // The imbalance is only evidence when the feed saw the correction's session from its
    // FIRST row. Measured over a PART of a session it means nothing — TVCM-48 found
    // rawImbalance('2026-11-19') returning 0 while the real session was ~$465 short, so a
    // correction dated 11-19 would have been flagged for an imbalance that was an artifact
    // of the window. Null is what the validator already reads as "no evidence" (TVCM-49).
    const covered = liveFeed?.coversSessionFromStart(c.sessionDate) === true;
    const review = correctionsLib.reviewCorrection(c, {
      imbalanceQty: covered ? (liveFeed?.rawImbalance(c.sessionDate) ?? null) : null,
      // Bars are deliberately not supplied: the active chart is not guaranteed to be the
      // instrument that traded, and a wrong bar would reject a good price (TVCM-42 §7).
      bars: null,
      // A price solved from the broker's money is only as good as the opening balance it
      // came from, and AMP's figure moves at every 17:00 roll (TVCM-43).
      openingChangedAt: openingStore?.changedAt(mode, c.sessionDate) ?? null,
      previousBalance:  opening?.previousBalance ?? null,
      openingBalance:   opening?.balance ?? null,
    });
    return { ...c, needsReview: review.needsReview, reviewText: correctionsLib.reviewText(review) };
  });
}

const dailyLedger = sharedModule('daily-ledger.js') as {
  STATUS: Record<string, string>;
  DIFFERS_CODE: string;
  OUT_OF_WINDOW_REASON: string;
  ampNetFor: (openings: unknown, sessionDate: string) => Record<string, unknown>;
  entryText: (e: unknown) => string;
};

/**
 * Whether a past session traded, as far as TVCM knows. The ledger first, because it is
 * the only record that survives the feed's window; then the export. Null — not false —
 * when neither has an answer, because "I do not know" must not be read as "it did not".
 */
function sessionTraded(mode: 'live' | 'paper', sessionDate: string): boolean | null {
  const entry = ledgerStore?.get(mode, sessionDate) ?? null;
  if (entry) return (entry.contractSides ?? 0) > 0;
  const exported = (mode === 'paper' ? [] : orderImport?.listSessions() ?? [])
    .find(s => s.sessionDate === sessionDate);
  if (exported) return (exported.contractSides ?? 0) > 0;
  return null;
}

/**
 * Writes down every COMPLETED session the feed can still see, and re-reconciles the
 * whole ledger against the opening balances now on record.
 *
 * Called on every feed reading. That sounds wasteful and is not: the store writes at most
 * once per session and the reconciliation is a few dozen subtractions, while the
 * alternative — a timer at 17:00 — misses the session whenever TVCM was not running at
 * 17:00, which is exactly how 2026-11-23's morning was lost. Running on every reading is
 * also what records a MISSED morning the moment it finally lands.
 */
function maintainLedger(): void {
  if (!ledgerStore || !liveFeed) return;
  const mode = paperMode() ? 'paper' : 'live';
  if (liveFeed.getMode() !== mode) return;        // never let paper write a live ledger
  const now = Date.now();
  const today = currentSessionDate(new Date(now));

  // A session the feed holds and that has ENDED. Today's is still moving, so it is not
  // written down: a ledger entry is a final figure or it is nothing.
  for (const s of liveFeed.listSessions()) {
    if (s.sessionDate >= today) continue;
    ledgerStore.record(mode, {
      sessionDate: s.sessionDate,
      session: s,
      pricedFromFirstRow: liveFeed.coversSessionFromStart(s.sessionDate),
      reason: dailyLedger.OUT_OF_WINDOW_REASON,
      savedAt: now,
      source: `live-feed:${mode}`,
    });
  }
  // And the sessions the window refused outright — recorded as unpriced rather than
  // left absent, because an absent day looks exactly like a day nobody checked.
  for (const date of liveFeed.outOfWindowSessions()) {
    if (date >= today) continue;
    ledgerStore.record(mode, {
      sessionDate: date, session: { contractSides: 1 }, pricedFromFirstRow: false,
      reason: dailyLedger.OUT_OF_WINDOW_REASON, savedAt: now, source: `live-feed:${mode}`,
    });
  }
  if (openingStore) ledgerStore.reconcileAll(mode, openingStore.balances(mode));
}

/**
 * The broker's realized gross, but only when the session's opening balance is settled.
 *
 * The roll guard protects what gets STORED; this is the other half. Between 17:00 and
 * AMP rolling its statement, the live Balances pair is the previous session's — account
 * balance against the previous day's opening — and subtracting them yields YESTERDAY'S
 * P&L. Handing that to the missing-fill solve would produce exactly the class of
 * confidently wrong price TVCM-42 and TVCM-43 exist to stop. While the opening balance is
 * unknown, so is the gross, and the banner asks (TVCM-43).
 */
function brokerGrossForSolve(payload: unknown): number | null {
  const today = currentSessionDate(new Date());
  const record = openingStore?.get(paperMode() ? 'paper' : 'live', today) ?? null;
  if (record && !record.known) return null;
  return liveFeedLib.brokerSessionGross(payload, openingBalance(today));
}

/** Whether TVCM is reading the paper account instead of AMP Live. */
function paperMode(): boolean {
  return getSettings().paperMode === true;
}

/** Where this mode's live-feed reading is cached. Live and paper never share a file. */
function liveFeedStatePath(mode: 'live' | 'paper'): string {
  return path.join(app.getPath('userData'), `live-feed-${mode}.json`);
}

/**
 * The one view everything renders: the live feed for the current session, the CSV import
 * for past days, and whichever complaint matters most. Built fresh on every read so the
 * session rollover and the stale rules are always evaluated against the current clock.
 */
function currentMergedState(): import('../shared/types').MergedPnlState {
  const settings = getSettings();
  return mergePnl({
    feed: liveFeed?.getState() ?? null,
    csv:  orderImport?.getState() ?? null,
    now:  Date.now(),
    mode: paperMode() ? 'paper' : 'live',
    staleMinutes: settings.orderImportStaleMinutes ?? 30,
  });
}

/**
 * Flips between the live and the paper account. One setting backs the tray item, the
 * window header and the Settings panel, so all three move together; everything the feed
 * held is dropped first, because a paper reading has no business surviving into a live
 * view even for one poll.
 */
function setPaperMode(on: boolean): void {
  const next = !!on;
  if (getSettings().paperMode === next) return;
  saveSettings({ ...getSettings(), paperMode: next });
  const mode: 'live' | 'paper' = next ? 'paper' : 'live';
  liveFeed?.setMode(mode, liveFeedStatePath(mode));
  orderImport?.reapplyCorrections();
  console.log(`[live-feed] switched to ${mode} mode`);
  rebuildMenu();
  publishPnl();
  mainWindow?.webContents.send(IPC.PAPER_MODE_PUSH, next);
  if (pnlWindow && !pnlWindow.isDestroyed()) pnlWindow.webContents.send(IPC.PAPER_MODE_PUSH, next);
}

/** The merged view flattened into the shape the panel and the P&L window already read. */
function displayState(): OrderImportState {
  return mergedToImportState(currentMergedState(), orderImport?.getState() ?? null, liveFeed?.getState() ?? null);
}

/**
 * The sessions the window may list. In paper mode only the feed's own sessions, because
 * the AMP export holds real money and has no place in a paper view. In live mode the
 * export owns past days, with the feed's current session added when the export has not
 * caught up to it yet.
 */
function sessionList(): import('../shared/types').SessionListItem[] {
  const feedList = liveFeed?.listSessions() ?? [];
  if (paperMode()) return feedList;
  // Past days: the daily ledger wherever it has a day, the export for the rest. Until
  // TVCM-49 this was the export alone, which ends 2026-11-13 — so the feed priced
  // 11-19 to 11-25 internally and every one of them was discarded here (TVCM-48 §2.1).
  const pastDays = ledgerStore?.dayList('live', orderImport?.listSessions() ?? [])
    ?? orderImport?.listSessions() ?? [];
  const merged = currentMergedState();
  const today = merged.currentSession;
  const havePast = pastDays.some(s => s.sessionDate === today);
  const feedToday = feedList.find(s => s.sessionDate === today);
  const list = (!havePast && feedToday) ? [feedToday, ...pastDays] : pastDays;
  // TVCM-66: the window picks list[0], so a today nothing can price must still be in it.
  // Jim was shown 2026-11-30 — a fortnight old, badged "no file" — because the feed had
  // refused the account and no source held today at all.
  return withTodayRow(list, today, liveFeed?.getState().reason ?? merged.feedReason ?? null);
}

/** One session's detail, from whichever source actually holds that session. */
function sessionDetail(sessionDate: string): import('../shared/types').SessionDetail {
  const merged = currentMergedState();
  const feedOwns = !!liveFeed && liveFeed.getMode() === merged.mode && liveFeed.hasSession(sessionDate);
  // The feed answers for the session it owns; in paper mode it answers for all of them,
  // because the export is live money and must never be read into a paper view.
  if (feedOwns && (paperMode() || sessionDate === merged.currentSession)) {
    return liveFeed!.getSessionDetail(sessionDate);
  }
  if (paperMode()) {
    return { sessionDate, session: null, trades: [], fills: [], boundary: null };
  }
  const exported = orderImport?.getSessionDetail(sessionDate);
  if (exported && exported.session) return exported;
  // A ledger day the export never had. The headline survives; the trades and fills do
  // not, because the rows themselves left TradingView's window and the ledger stores
  // totals, not rows. Showing the total with no rows beats showing nothing at all.
  const entry = ledgerStore?.get('live', sessionDate) ?? null;
  if (entry && entry.priced) {
    return {
      sessionDate,
      session: {
        sessionDate,
        fillCount: 0, buys: 0, sells: 0, avgBuy: null, avgSell: null,
        grossPnl:      Number(entry.grossPnl ?? 0),
        contractSides: Number(entry.contractSides ?? 0),
        roundTrips:    Math.round(Number(entry.contractSides ?? 0) / 2),
        fees:          Number(entry.fees ?? 0),
        netPnl:        Number(entry.netPnl ?? 0),
        openPositionAtStart: 0,
        openPositionAtEnd:   Number(entry.openPositionAtEnd ?? 0),
      },
      trades: [], fills: [], boundary: null,
    };
  }
  return exported ?? { sessionDate, session: null, trades: [], fills: [], boundary: null };
}

/**
 * Writes down every closed paper round trip the journal currently knows about
 * (GYM-TRADE-STORE). Safe to call as often as we like: a trade already on record is
 * skipped by its key, so this is "make sure these are stored", not "store these".
 */
/**
 * What the AYN watch has seen, for a status line the panel can show later. A read that
 * failed is remembered as a failure — "we cannot see the indicator" is not "no signals".
 */
let aynWatch: { lastOkAt: number | null; lastError: string | null; failures: number;
                refused: number; recorded: number; changes: number } = {
  lastOkAt: null, lastError: null, failures: 0, refused: 0, recorded: 0, changes: 0,
};

export function aynWatchStatus(): typeof aynWatch { return { ...aynWatch }; }

/**
 * One reading of the AYN indicator's labels, compared with the record and written down.
 *
 * Read-only on TradingView's side: the page expression only reads the study's own graphics.
 */
async function pollAynSignals(): Promise<void> {
  if (!gymTrades) return;
  let reading: unknown = null;
  try {
    const raw = (await evalPage(gymSignal.READ_EXPR)) as string;
    reading = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (err) {
    // CDP not connected, or the page threw: no reading. Nothing is written.
    aynWatch = { ...aynWatch, failures: aynWatch.failures + 1,
                 lastError: err instanceof Error ? err.message : String(err) };
    return;
  }
  const r = reading as { ok?: boolean; symbol?: string | null; resolution?: string | null };
  const stored = r && r.ok === true && r.symbol
    ? gymTrades.signalsFor(String(r.symbol), String(r.resolution ?? ''))
    : [];
  const out = gymSignal.compare({ reading, stored, seenAt: Math.floor(Date.now() / 1000) });
  if (!out.ok) {
    aynWatch = { ...aynWatch, failures: aynWatch.failures + 1, lastError: out.failure };
    return;
  }
  const counts = gymTrades.recordSignalReading(out as never);
  aynWatch = {
    lastOkAt: Date.now(), lastError: null, failures: aynWatch.failures,
    refused: aynWatch.refused + out.refused.length,
    recorded: aynWatch.recorded + counts.inserted,
    changes: aynWatch.changes + counts.changed,
  };
  for (const bad of out.refused) console.warn(`[ayn-watch] label refused — ${bad.reason}`);
  for (const c of out.changes) {
    console.log(`[ayn-watch] ${c.kind} on bar ${c.bar_time}: ${c.old ?? '—'} -> ${c.new ?? '—'}`);
  }
  if (counts.inserted > 0) {
    for (const row of out.inserts) {
      console.log(`[ayn-watch] recorded ${row.side}@${row.price} on bar ${row.bar_time}` +
                  `${row.bar_closed_at_first_seen ? '' : ' (bar still forming)'}`);
    }
  }
}

function recordClosedPaperTrades(): void {
  if (!gymTrades || !paperJournal) return;
  try {
    const priced = paperJournal.priceAll('paper', {
      perContractSideFee:     getSettings().feePerContractSide ?? 0.59,
      liquidationPerContract: getSettings().feeLiquidationPerContract ?? 2.50,
    }) as { trades?: unknown[]; account?: unknown };
    // The account id comes off the journal itself, so a row always says whose trade it was.
    const journal = paperJournal.get('paper') as { account?: unknown };
    // GYM-EXIT-TYPE: two sources for "how did it end", best first. The journal holds what
    // GYM-EXIT-CAPTURE stored on each fill; the live window is whatever TradingView can
    // still see, which is the only way to label trades closed before that capture existed.
    const indexes = {
      journal: gymTradesLib.orderFieldsFromJournal(journal),
      live:    liveFeed?.getState().orderTypeIndex ?? null,
    };
    const added = gymTrades.save(priced, journal?.account ?? null, indexes);
    if (added > 0) console.log(`[gym-trades] recorded ${added} closed paper trade(s)`);
    const labelled = gymTrades.relabel(priced, journal?.account ?? null, indexes);
    if (labelled > 0) console.log(`[gym-trades] labelled ${labelled} trade(s) by how they ended`);
    // GYM-TAG-BUTTON: the round trip Jim tagged at entry only became a row just now, so
    // this is the first moment the tag has anywhere to go.
    if (added > 0) {
      const tagged = gymTrades.applyPendingTag();
      if (tagged) console.log(`[gym-tag] tagged ${tagged.trade_key} with setup ${tagged.setup_id}`);
    }
    // GYM-TAG-GUARD rule 3: a choice that never found its trade is thrown away when Jim
    // goes flat or when the 17:00 session rolls — never carried to a later trade. Run
    // AFTER the apply above, so a legitimate tag is never swept before it lands.
    const feed = liveFeed?.getState();
    const swept = gymTrades.clearStalePendingTag({
      positionOpen: typeof feed?.brokerQty === 'number' && feed.brokerQty !== 0,
      observedAt:   feed?.readAt ?? undefined,
    });
    if (swept > 0) console.log('[gym-tag] pending setup tag dropped — it no longer has a trade');
  } catch (err) {
    // A coaching record that cannot be written must never stop the app trading.
    console.error('[gym-trades] could not record closed paper trades —', (err as Error).message);
  }
}

/**
 * Saves the candles around any closed paper trade old enough to have them
 * (GYM-CANDLE-SNAP).
 *
 * It reads through `peekBars`, the reader TVCM already has — the last three defects all
 * came from a rule written twice, so there is no second bar reader here. One trade per
 * pass, newest first, because the whole point is that this runs on a timer and a trade
 * that is not ready this minute will be ready in ten.
 */
// GYM-CONTEXT-SNAP: what TVCM was saying at the entry. One rule — nothing from after it.
const gymContext = sharedModule('gym-context.js') as {
  aiReadBefore: (recs: unknown[], entryMs: number | null) => unknown;
  patternsBefore: (hits: unknown[], entrySeconds: number | null, limit?: number) => unknown[];
  patternsFromBars: (bars: unknown[], entrySeconds: number | null, opts: unknown) => unknown[] | null;
  contextRow: (tradeKey: string, input: unknown) => Record<string, unknown>;
};

/**
 * Saves what TVCM was saying when each trade was entered (GYM-CONTEXT-SNAP).
 *
 * Reads only what is already stored — the recommendations table — and never triggers an
 * analysis. Everything is filtered to strictly before the entry by `aiReadBefore`, so a
 * call published a second later can never become context for a decision made without it.
 */
function snapshotTradeContext(): void {
  if (!gymTrades) return;
  try {
    for (const t of gymTrades.tradesWithoutContext(25)) {
      const entryMs = (gymCandles.stampToEpochSeconds(t.entry_time) ?? 0) * 1000;
      // A generous window around the entry; the "strictly before" rule is applied in
      // gym-context, not here, so it exists once.
      const recs = entryMs > 0 && recStore
        ? recStore.inRange(entryMs - 6 * 60 * 60 * 1000, entryMs, 50) as unknown[]
        : [];
      // GYM-CONTEXT-MORE: patterns come from the bars already saved for this trade, run
      // through TVCM's own detector with everything from the entry candle onward removed
      // first. No snapshot yet means nobody looked — null, not an empty list — and the
      // patterns are worked out BEFORE the row is built so `notes` describes what was
      // actually stored rather than what was assumed.
      const snap = gymTrades.candlesFor(t.trade_key) as { bars?: unknown[] } | null;
      const patterns = snap && Array.isArray(snap.bars)
        ? gymContext.patternsFromBars(snap.bars, entryMs / 1000,
            { scan: sessionPatterns.scanSession, sessionDate: null, limit: 5 })
        : null;
      const row = gymContext.contextRow(t.trade_key, {
        entryStamp: t.entry_time,
        aiRead: entryMs > 0 ? gymContext.aiReadBefore(recs, entryMs) : null,
        patterns,
      });
      if (gymTrades.saveContext(row) > 0 && row.ai_verdict) {
        console.log(`[gym-context] ${t.entry_time} — AI said ${row.ai_verdict}` +
          `${row.ai_direction ? ` ${row.ai_direction}` : ''}, ${row.ai_age_minutes}m old`);
      }
      return;   // one per pass, like the candles
    }
    // Nothing new to store: fill patterns onto a row whose candles have since arrived.
    for (const c of gymTrades.contextsWithoutPatterns(25)) {
      const snap = gymTrades.candlesFor(c.trade_key) as { bars?: unknown[] } | null;
      if (!snap || !Array.isArray(snap.bars)) continue;
      const entrySecs = gymCandles.stampToEpochSeconds(c.entry_time);
      const found = gymContext.patternsFromBars(snap.bars, entrySecs,
        { scan: sessionPatterns.scanSession, sessionDate: null, limit: 5 });
      if (found && gymTrades.setContextPatterns(c.trade_key, found) > 0) {
        console.log(`[gym-context] ${c.entry_time} — ${found.length} pattern(s) before entry`);
      }
      return;
    }
  } catch (err) {
    // Context is a nicety; it must never stop the feed.
    console.error('[gym-context] could not snapshot —', (err as Error).message);
  }
}

const gymSetupDetect = sharedModule('gym-setup-detect.js') as {
  RULE_VERSION: number;
  detectSetup: (trade: unknown, bars: unknown[], context: unknown) => Record<string, unknown>;
};

/**
 * Reads the setup off the chart for each trade that has bars but no reading yet
 * (GYM-SETUP-DETECT).
 *
 * Rules only — no AI call, and only bars from before the entry candle. One trade per pass,
 * like the snapshotters it follows, and it never touches `gym_trades.setup_id`: that is
 * Jim's own tag and this is the app's opinion.
 */
function detectTradeSetups(): void {
  if (!gymTrades) return;
  try {
    for (const t of gymTrades.tradesNeedingSetup(gymSetupDetect.RULE_VERSION, 25)) {
      const snap = gymTrades.candlesFor(t.trade_key) as { bars?: unknown[] } | null;
      if (!snap || !Array.isArray(snap.bars) || snap.bars.length === 0) continue;
      const found = gymSetupDetect.detectSetup({
        trade_key: t.trade_key, side: t.side, entry_price: t.entry_price,
        entry_time_seconds: gymCandles.stampToEpochSeconds(t.entry_time),
      }, snap.bars, {});
      if (gymTrades.saveSetup(t.trade_key, found) > 0 && found.label) {
        console.log(`[gym-setup] ${t.entry_time} ${t.side} — ${found.label}: ${found.reason}`);
      }
      return;   // one per pass
    }
  } catch (err) {
    // Naming a setup is a nicety; it must never stop the feed or the trading.
    console.error('[gym-setup] could not read a setup —', (err as Error).message);
  }
}

const gymCritique = sharedModule('gym-critique.js') as {
  RULE_VERSION: number;
  critiqueTrade: (input: unknown) => Record<string, unknown>;
};
const gymPsych = sharedModule('gym-psych.js') as {
  flagsFor: (trades: unknown[], options?: unknown) => Array<Record<string, unknown>>;
};

/**
 * Writes the fact-based critique for each trade that has not had one under the current
 * wording (GYM-TRADE-CRITIQUE).
 *
 * No AI — fixed sentences and the numbers already stored. The habit flags are recomputed
 * from `gym-psych.js` over the whole record first, because QUICK_REENTRY and OVERSIZE need a
 * trade's history to be judged at all, and then stored so the critique and the flags table
 * can never disagree about the same trade.
 */
function critiqueTrades(): void {
  if (!gymTrades) return;
  try {
    const pending = gymTrades.tradesNeedingCritique(gymCritique.RULE_VERSION, 25);
    if (pending.length === 0) return;
    const all = gymTrades.all() as unknown as Array<Record<string, unknown>>;
    const flags = gymPsych.flagsFor(all);
    const t = pending[0];
    const mine = flags.filter(f => f.trade_key === t.trade_key);
    gymTrades.replaceFlags([t.trade_key], mine);
    const inputs = gymTrades.critiqueInputsFor(t.trade_key);
    if (!inputs) return;
    const out = gymCritique.critiqueTrade(inputs);
    if (gymTrades.saveCritique(t.trade_key, out) > 0) {
      console.log(`[gym-critique] ${t.exit_time} — ${out.verdict}`);
    }
  } catch (err) {
    // A critique is a nicety; it must never stop the feed or the trading.
    console.error('[gym-critique] could not write a critique —', (err as Error).message);
  }
}

const gymExcursion = sharedModule('gym-excursion.js') as {
  excursionFor: (trade: unknown, bars: unknown[], opts?: unknown) => Record<string, unknown>;
  excursionRow: (result: unknown) => Record<string, unknown>;
};

/**
 * Measures how far price went against each trade and how far it went for it (GYM-MAX-MOVE).
 *
 * Reads only what is already stored — the trade row and its saved bars — so it needs no
 * chart and cannot be disturbed by what the chart is showing now. One trade per pass, like
 * the snapshotters it follows. A trade whose bars cannot answer is left unmeasured rather
 * than recorded as a flat trade.
 */
function measureTradeExcursions(): void {
  if (!gymTrades) return;
  try {
    for (const t of gymTrades.tradesNeedingExcursion(25)) {
      const snap = gymTrades.candlesFor(t.trade_key) as { bars?: unknown[] } | null;
      if (!snap || !Array.isArray(snap.bars) || snap.bars.length === 0) continue;
      const result = gymExcursion.excursionFor({
        side: t.side,
        avgEntry: t.entry_price,
        avgExit: t.exit_price,
        entrySeconds: gymCandles.stampToEpochSeconds(t.entry_time),
        exitSeconds: gymCandles.stampToEpochSeconds(t.exit_time),
      }, snap.bars);
      // Nothing measurable: leave the row alone so a later task with better bars can fill
      // it. Writing nulls would say "measured, and the answer was nothing".
      if (result.maxAdversePts === null) continue;
      if (gymTrades.setExcursion(t.trade_key, gymExcursion.excursionRow(result)) > 0) {
        console.log(`[gym-move] ${t.exit_time} ${t.side} — ${result.maxAdversePts} pt against, ` +
          `${result.maxFavorablePts} pt for` +
          `${result.afterExitFavorablePts !== null
            ? `, ${result.afterExitFavorablePts} pt more after the exit` : ''}`);
      }
      return;   // one per pass
    }
  } catch (err) {
    // A missing measurement must never stop the feed or the trading.
    console.error('[gym-move] could not measure —', (err as Error).message);
  }
}

/**
 * "Save trading record now" from the tray: one copy, and a notification saying where it
 * went. Jim asked for it, so he is told the answer either way rather than having to look.
 */
function saveTradingRecordNow(): void {
  const made = gymBackup?.backupNow(MANUAL);
  if (made?.ok) {
    console.log(`[gym-backup] manual copy — ${made.folder}`);
    const kb = Math.round(made.files.reduce((n, f) => n + f.bytes, 0) / 1024);
    new Notification({
      title: 'Trading record saved',
      body: `${made.files.length} file${made.files.length === 1 ? '' : 's'}, ${kb} KB\n`
        + path.basename(made.folder ?? ''),
    }).show();
  } else {
    const why = made?.error ?? 'the trade record is not open';
    console.error(`[gym-backup] manual copy failed — ${why}`);
    new Notification({ title: "Trading record NOT saved", body: why }).show();
  }
}

/**
 * Takes the day's copy of the trading record if today has not had one (GYM-BACKUP).
 *
 * Checked every minute rather than fired by a 17:00 timer, because a timer misses the day
 * entirely whenever TVCM was not running at 17:00 — which is most days. "Has today had one
 * yet?" is true on the first start after the roll as well as at the roll itself.
 */
function takeDailyBackup(): void {
  try {
    const made = gymBackup?.backupDailyIfDue();
    if (made) {
      console.log(`[gym-backup] daily copy of the trading record — ${made.folder}`);
    }
  } catch (err) {
    // A backup that fails must never stop the app trading.
    console.error('[gym-backup] daily copy failed —', (err as Error).message);
  }
}

const unreachableTrades = new Set<string>();
/** How many unreachable trades have been reported, so the count logs on change only. */
let unreachableSaid = 0;

async function snapshotTradeCandles(): Promise<void> {
  if (!gymTrades) return;
  try {
    const pending = gymTrades.tradesWithoutCandles(25);
    if (pending.length === 0) return;
    const peek = await peekBars(SESSION_BAR_COUNT);
    if (!peek || !Array.isArray(peek.candles) || peek.candles.length === 0) return;
    const nowSecs = Math.floor(Date.now() / 1000);
    for (const t of pending) {
      if (unreachableTrades.has(t.trade_key)) continue;
      const entry = gymCandles.stampToEpochSeconds(t.entry_time);
      const exit  = gymCandles.stampToEpochSeconds(t.exit_time);
      if (!gymCandles.readyToSnapshot(exit, nowSecs, peek.timeframe)) continue;
      // GYM-CANDLE-EMPTY: a trade the chart no longer reaches gets NO row — the slot stays
      // free for a later task that can fill it from another source. Remembered for the
      // session so the same unreachable trade is not re-examined every five seconds; the
      // set is dropped on restart, when the chart may hold different bars.
      if (!gymCandles.withinChartReach(peek.candles, entry)) {
        unreachableTrades.add(t.trade_key);
        continue;
      }
      const window = gymCandles.windowFor(peek.candles, entry, exit);
      if (!gymCandles.worthStoring(window)) {
        unreachableTrades.add(t.trade_key);
        continue;
      }
      const row = gymCandles.snapshotRow(t.trade_key, peek.timeframe, window);
      if (gymTrades.saveCandles(row) > 0) {
        console.log(`[gym-candles] saved ${row.bar_count} bar(s) for ${t.exit_time}` +
          `${row.partial ? ` — partial: ${row.partial_reason}` : ''}`);
      }
      return;   // one per pass; the next tick takes the next
    }
    if (unreachableTrades.size > 0 && unreachableTrades.size !== unreachableSaid) {
      unreachableSaid = unreachableTrades.size;
      console.log(`[gym-candles] ${unreachableTrades.size} trade(s) are older than the chart ` +
        'reaches — left unsnapshotted so the slot stays free');
    }
  } catch (err) {
    // A missing snapshot must never stop the feed or the trading.
    console.error('[gym-candles] could not snapshot —', (err as Error).message);
  }
}

/** Repaints the tray and pushes the merged view to both windows. */
function publishPnl(): void {
  refreshTrayTitle();
  const state = displayState();
  mainWindow?.webContents.send(IPC.ORDER_IMPORT_PUSH, state);
  if (pnlWindow && !pnlWindow.isDestroyed()) pnlWindow.webContents.send(IPC.ORDER_IMPORT_PUSH, state);
}

/** Repaints the menu-bar title and tooltip from the latest import state. */
function refreshTrayTitle(): void {
  if (!tray) return;
  const merged = currentMergedState();
  const state = mergedToImportState(merged, orderImport?.getState() ?? null, liveFeed?.getState() ?? null);
  const staleMinutes = getSettings().orderImportStaleMinutes ?? 30;
  const cdpStatus = connectionState();
  const opts: TrayTitleOpts = {
    staleMinutes,
    isTestProfile: isTestProfile(),
    paperMode:     paperMode(),
    source:        merged.source === 'none' ? null : merged.source,
    switchHint:    merged.switchHint,
    feedReason:    merged.feedReason,
    // Which collection the feed read, and whether the broker agrees with it.
    feedSource:    liveFeed?.getState().source ?? null,
    crossCheck:    liveFeed?.getState().crossCheck ?? null,
    lastKnown:     merged.lastKnown,
    appliedCorrections: liveFeed?.getState().appliedCorrections ?? [],
    // The connection speaks for itself: "reconnecting" and "press Connect" are different
    // problems with different answers, and only the manager knows which one this is.
    cdpState:      cdpStatus.state,
    cdpLostAt:     cdpStatus.lostAt,
    // Paper only. The displayed session carries them when it spans a reset; the tooltip
    // refuses them in live mode anyway, so this is the second of two guards (TVCM-50).
    paperResets:   (merged.session as any)?.paperResets ?? [],
    paperSegments: (merged.session as any)?.paperSegments ?? [],
    // When the gate is shut the title and tooltip carry the instruction instead of a
    // figure from a day that cannot speak for this account (TVCM-53).
    accountGateShut: (merged as any).accountGateShut === true,
    gateState:       (merged as any).gateState ?? null,
    feedBrokerId:    (merged as any).feedBrokerId ?? null,
    // TVCM-65: when the gate is shut because today's fills are short of the broker, the
    // menu bar names the fix rather than telling Jim to wait for one that never comes.
    feedSuggestion:  liveFeed?.getState().suggestion ?? null,
  };
  try {
    // monospacedDigit stops the title's width jittering as the number changes.
    tray.setTitle(trayTitleColoured(state, opts), { fontType: 'monospacedDigit' });
    tray.setToolTip(trayTooltip(state, opts));
  } catch (err) {
    console.error('[tray] TVCM-OI-TITLE: could not set the menu-bar title —', (err as Error).message);
  }
}

const { raiseToFront } = sharedModule('raise-to-front.js') as {
  raiseToFront: (win: BrowserWindow, activateApp: () => void) => void;
};

// TVCM-67: showing the panel on the Space Jim is on, and saying so when its page will not
// load. Pure, so the call order and the words are both under test.
const { showOnCurrentSpace, panelLoadFailureHtml } = sharedModule('show-panel.js') as {
  showOnCurrentSpace: (win: BrowserWindow | null) => void;
  panelLoadFailureHtml: (code: unknown, description: unknown, url: unknown,
                         options?: { packaged?: boolean }) => string;
};

/** Brings a window in front of every other app, however TVCM is placed at the time. */
function bringToFront(win: BrowserWindow): void {
  raiseToFront(win, () => app.focus({ steal: true }));
}

/**
 * Opens the Order History & P&L window, or focuses it if it is already up. It reads the
 * imported export over IPC — there is no server and no connection to TradingView.
 */
function openPnlWindow(): void {
  if (pnlWindow && !pnlWindow.isDestroyed()) {
    bringToFront(pnlWindow);
    return;
  }
  const st = loadPnlState();
  pnlWindow = new BrowserWindow({
    x: st.x, y: st.y, width: st.width, height: st.height,
    minWidth: 720, minHeight: 420,
    title: 'Order History & P&L',
    backgroundColor: '#1e222d',
    titleBarStyle: 'hiddenInset',
    show: false,
    webPreferences: {
      nodeIntegration:  false,
      contextIsolation: true,
      sandbox:          false,
      preload:          path.join(__dirname, 'pnl-preload.js'),
    },
  });

  if (app.isPackaged) {
    void pnlWindow.loadFile(path.join(app.getAppPath(), 'dist', 'pnlwindow', 'index.html'));
  } else {
    void pnlWindow.loadURL('http://localhost:5175');
  }

  // Opened from the menu, it must land in front — otherwise it hides behind the editor.
  pnlWindow.once('ready-to-show', () => { if (pnlWindow) bringToFront(pnlWindow); });
  pnlWindow.on('moved',   () => { if (pnlWindow) savePnlState(pnlWindow); });
  pnlWindow.on('resized', () => { if (pnlWindow) savePnlState(pnlWindow); });
  pnlWindow.on('closed',  () => { pnlWindow = null; });
}

/**
 * Wipes the trade recorder's `trades` table, behind a confirmation. It calls the same
 * clearAll() the journal's reset used, which drops and rebuilds ONLY that table —
 * recommendations and lessons are untouched, and the dialog says so.
 */
async function confirmResetTradeRecorder(): Promise<void> {
  const count = tradeStore?.getAll().length ?? 0;
  const { response } = await dialog.showMessageBox({
    type:      'warning',
    buttons:   ['Cancel', 'Delete trade records'],
    defaultId: 0,
    cancelId:  0,
    title:     'Reset trade recorder data',
    message:   `Delete all ${count} recorded trade${count === 1 ? '' : 's'}?`,
    detail:    'This clears the trade recorder only. Your recommendations and lessons are '
             + 'not touched, and your order-history P&L comes from the TradingView export, '
             + 'so it is unaffected. This cannot be undone.',
  });
  if (response !== 1) return;
  try {
    tradeStore?.clearAll();
    console.log('[index] trade recorder reset by the user — trades table rebuilt');
  } catch (err) {
    console.error('[index] TVCM-RESET-FAILED:', (err as Error).message);
    dialog.showErrorBox('Reset failed', (err as Error).message);
  }
}

/** True only when the developer asked for DevTools with TVCM_DEVTOOLS=1. */
function wantsDevTools(): boolean {
  return process.env.TVCM_DEVTOOLS === '1';
}

/**
 * True when this copy is running on a userData profile that is not the everyday one —
 * i.e. somebody passed --user-data-dir. The single-instance lock is per profile, so a
 * test copy legitimately runs alongside the real one and puts a second tray in the menu
 * bar; this is what lets the two be told apart at a glance.
 */
function isTestProfile(): boolean {
  const actual = app.getPath('userData');
  const everyday = path.join(app.getPath('appData'), app.getName());
  return path.resolve(actual) !== path.resolve(everyday);
}

/**
 * Someone tried to launch TVCM again. Show them the copy that is already running,
 * so "nothing happened" is never the answer.
 */
function revealRunningInstance(): void {
  console.log('[index] TVCM-SECOND-INSTANCE: a second launch was refused; showing the running copy');
  try {
    openPnlWindow();
  } catch {
    // No window yet (still starting up) — the tray menu still proves which copy is live.
    rebuildMenu();
    tray?.popUpContextMenu();
  }
}

if (isPrimaryInstance) app.on('second-instance', revealRunningInstance);

app.on('ready', () => {
  // Belt and braces: app.exit() above should mean this never fires in a second copy.
  if (!isPrimaryInstance) return;
  const initialSettings = loadSettings();
  // Apply persisted overrides so bridge/scheduler honour stored settings from first use
  setCdpPort(initialSettings.cdpPort);
  if (initialSettings.apiKeyOverride) setApiKeyOverride(initialSettings.apiKeyOverride);
  // The bridge starts refusing and is only ever told otherwise from the saved setting.
  setAiAnalysisEnabled(aiGate.aiAllowed(initialSettings));
  setAnnotationsEnabled(aiGate.aiAllowed(initialSettings));
  app.dock?.hide();

  // Tray
  // No icon: macOS always draws a status item's title to the RIGHT of its image, and
  // Electron's TitleOptions has no positioning option, so the only way to put the
  // number first is to have no image at all. refreshTrayTitle() guarantees the title
  // is never empty, which is what keeps the item visible and clickable.
  tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip('Trading Analyzer');
  refreshTrayTitle();

  // Window
  const state = loadState();
  firstShow = state.x === undefined;

  mainWindow = new BrowserWindow({
    x:               state.x,
    y:               state.y,
    width:           Math.max(state.width, MIN_WIDTH),
    height:          Math.max(state.height, MIN_HEIGHT),
    minWidth:        MIN_WIDTH,
    minHeight:       MIN_HEIGHT,
    show:            false,
    frame:           false,
    resizable:       true,
    skipTaskbar:     true,
    backgroundColor: '#1e222d',
    webPreferences: {
      nodeIntegration:  false,
      contextIsolation: true,
      sandbox:          false, // required: preload uses require() for local modules
      preload:          path.join(__dirname, 'preload.js'),
    },
  });

  mainWindow.setAlwaysOnTop(state.alwaysOnTop, 'floating');
  // Appear on whichever Space the user is on — no Desktop switching. TVCM-67: allowed
  // over a full-screen app too, because Jim works inside a full-screen remote-desktop
  // session and a panel that may not be drawn there is a panel he never sees. Re-asserted
  // on every show by showOnCurrentSpace(); this line is only the starting state.
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  // Load content in background (equivalent to menubar's preloadWindow: true)
  if (app.isPackaged) {
    mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'renderer', 'index.html'));
  } else {
    mainWindow.loadURL('http://localhost:5173');
    // Detached DevTools is its own top-level Chromium window, which looks like a stray
    // Chrome window sitting behind TradingView. Opt in with TVCM_DEVTOOLS=1 instead.
    if (wantsDevTools()) mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  // A blank panel has more than one cause. Every way the renderer can die,
  // hang or reload is logged with its own code so the log says which happened.
  attachRendererWatchdogs(mainWindow);

  // Hide instead of destroy when the user closes the window
  mainWindow.on('close', (e) => {
    if (!isQuitting) { e.preventDefault(); mainWindow?.hide(); rebuildMenu(); }
  });

  // Persist state on move / resize
  mainWindow.on('moved',   () => debounceSave(mainWindow!));
  mainWindow.on('resized', () => debounceSave(mainWindow!));

  // Both click and right-click show the same menu — menu contains Show/Hide Panel
  tray.on('click',       () => { rebuildMenu(); tray?.popUpContextMenu(); });
  tray.on('right-click', () => { rebuildMenu(); tray?.popUpContextMenu(); });

  rebuildMenu();

  // Trade recorder store. It also owns the database handle RecommendationStore borrows,
  // so it stays even though its own UI is gone.
  // Startup failures must be visible. A throw here used to leave a working tray
  // and a dead app with nothing on screen and nothing in any log a user reads.
  const startupFailures: StartupFailure[] = [];
  const reportStartupFailure = (f: StartupFailure): void => {
    startupFailures.push(f);
    pendingStartupFailures.push(f);
    const text = startupFailureText(f);
    console.error('[startup]', text);
    // A notification failure must never hide the original problem.
    try { notifyProblem('TV Chart Monitor — startup problem', text); } catch { /* ignore */ }
    // The panel may not exist yet; send on creation as well as now.
    mainWindow?.webContents.send(IPC.ANALYZE_STATUS, 'error', text);
  };

  tradeStore = new TradeStore(app.getPath('userData'));
  setLessonsProvider(() => tradeStore?.getApprovedLessons() ?? []);
  // Share TradeStore's connection so trades.db keeps a single writer.
  runStartupStep('schema', () => {
    recStore    = new RecommendationStore(tradeStore!.database);
    gradeRunner = new GradeRunner(recStore, peekBars);
  }, reportStartupFailure);
  // Fill setup_key on any rows written before the column existed.
  try {
    const filled = recStore?.backfillSetupKeys((json) => setupKeyFor(json)) ?? 0;
    if (filled > 0) console.log(`[recommendations] backfilled setup_key on ${filled} row(s)`);
  } catch (err) {
    console.error('[recommendations] TVCM-REC-BACKFILL-FAILED:', (err as Error).message);
  }
  // Catch up on anything left ungraded while the app was closed.
  void gradeRunner?.run().catch((err: unknown) =>
    console.error('[grade-runner] startup catch-up failed:', (err as Error).message));


  // P&L tracker
  pnlTracker = new PnlTracker(
    (snap) => { mainWindow?.webContents.send(IPC.PNL_PUSH, snap); },
    () => {
      const s = getSettings();
      return {
        perContractSideFee:  s.feePerContractSide,
        liquidationPerContract: s.feeLiquidationPerContract,
        liquidationDaily:    s.feeLiquidationDaily,
        dataFeedMonthly:     s.feeDataMonthly,
        tradingDaysPerMonth: s.feeTradingDays,
      } satisfies FeeConfig;
    },
    tradeStore,
  );
  pnlTracker.start();

  // Order-history import: the source of truth for session P&L and fees.
  const importSettings = getSettings();
  correctionsStore = new CorrectionsStore(app.getPath('userData'));
  ledgerStore      = new DailyLedgerStore(app.getPath('userData'));
  // Paper only, enforced inside the store as well as at every call site.
  // GYM-BACKUP: gym.db and paper-fills.json are the only copies of Jim's trading record.
  // Built before the journal, because the journal's reset hook calls it.
  gymTrades        = new GymTradeStore(app.getPath('userData'));
  gymBackup        = new GymBackup({
    userDataPath: app.getPath('userData'),
    database:     () => gymTrades?.database ?? null,
  });
  paperJournal     = new PaperJournalStore(app.getPath('userData'), undefined, () => {
    // Runs while paper-fills.json on disk is still the pre-reset one.
    const made = gymBackup?.backupNow(PRE_RESET);
    if (made?.ok) console.log(`[gym-backup] copied the record before a paper reset — ${made.folder}`);
    else console.error(`[gym-backup] could not copy before the reset — ${made?.error ?? 'no backup'}`);
  });
  takeDailyBackup();
  // GYM-TRADE-STORE: everything priceAll already knows about, written down once at
  // startup. Re-running it is free — the trade key makes a second write a no-op — so a
  // restart is how a record missed while TVCM was shut is picked up.
  recordClosedPaperTrades();
  // The ledger answers "did that session trade?" for the opening balance's roll guard.
  // Across a weekend an unchanged balance is the ROLLED one, and until TVCM-49 the guard
  // read unchanged as "not rolled" and refused 2026-11-23's correct figure forever.
  openingStore     = new OpeningBalanceStore(app.getPath('userData'), undefined,
    (mode, sessionDate) => sessionTraded(mode, sessionDate));
  orderImport = new OrderImportWatcher({
    // The env override exists so the watcher can be pointed at a scratch folder
    // for testing without editing the real settings file.
    folder:    process.env.TVCM_ORDER_IMPORT_FOLDER || importSettings.orderImportFolder,
    statePath: path.join(app.getPath('userData'), 'order-import.json'),
    corrections: () => correctionsStore?.list(paperMode() ? 'paper' : 'live') ?? [],
    mode:        () => (paperMode() ? 'paper' : 'live'),
    // The watcher's own state is no longer what anyone renders — publishPnl() merges it
    // with the live feed first — so a change just asks for a repaint.
    onChange:  () => publishPnl(),
  });
  if (importSettings.orderImportEnabled !== false) orderImport.start();

  // Live feed: TradingView's own executions, over the CDP connection the analyzer
  // already keeps. It drives the CURRENT session; the CSV import still owns past days
  // and remains the statement-proven record if the two ever disagree.
  const feedMode: 'live' | 'paper' = importSettings.paperMode ? 'paper' : 'live';
  liveFeed = new LiveFeedReader({
    evalPage,
    mode:           feedMode,
    pollIntervalMs: Math.max(1, importSettings.liveFeedPollSeconds ?? 5) * 1000,
    perContractSideFee: () => getSettings().feePerContractSide ?? 0.59,
    liquidationPerContract: () => getSettings().feeLiquidationPerContract ?? 2.50,
    paperJournal: {
      observe:  (mode, input) => {
        const seen = paperJournal?.observe(mode, input) ?? null;
        // GYM-TRADE-STORE: new fills may have closed a round trip. Writing them all again
        // is cheap and idempotent, so nothing has to work out which ones are new.
        recordClosedPaperTrades();
        // GYM-CANDLE-SNAP: the after-candles only exist ten bars later, so the snapshot
        // rides the feed's own tick rather than the moment of close.
        void snapshotTradeCandles();
        snapshotTradeContext();
        measureTradeExcursions();
        detectTradeSetups();
        critiqueTrades();
        return seen;
      },
      priceAll: (mode, opts)  => paperJournal!.priceAll(mode, opts),
    },
    corrections: () => correctionsStore?.list(paperMode() ? 'paper' : 'live') ?? [],
    brokerGross: (payload) => brokerGrossForSolve(payload),
    // Every poll is offered for the session's opening balance; at most one is recorded.
    onReading: (info) => { openingStore?.observe(info); maintainLedger(); },
    statePath:      liveFeedStatePath(feedMode),
    onChange:       () => publishPnl(),
  });
  if (importSettings.liveFeedEnabled !== false) liveFeed.start();

  refreshTrayTitle();
  // The title also has to change on its own: the stale marker appears with the
  // passage of time, and the session rolls over at 17:00 CT with nothing happening.
  trayTitleTimer = setInterval(() => { refreshTrayTitle(); takeDailyBackup(); }, 60_000);

  // TVCM-61: the mode line ages (its clock, the window closing, the market shutting), and
  // the off-hours switch has to expire even when no analysis is running to notice.
  loadCallLog();
  modeTimer = setInterval(() => {
    enforceOffHoursExpiry();
    rebuildMenu();
    mainWindow?.webContents.send(IPC.AI_WINDOW_STATUS_PUSH, currentMode());
  }, 30_000);

  // Scheduler
  scheduler = new Scheduler(
    (result) => {
      lastResult = result;
      // Stamp the lever verdict onto the result BEFORE pushing, so the panel can
      // say "Blocked: <rule>" instead of presenting it as an actionable call.
      recordAndGrade(result);
      rebuildMenu();
      mainWindow?.webContents.send(IPC.ANALYSIS_PUSH, result);
      evaluateAutoTrade(result);
      if (getSettings().autoDraw) autoDrawResult(result);
    },
    (err) => {
      // Never push error objects as ANALYSIS_PUSH (renderer expects AnalysisResult),
      // but DO send the message: a scheduled failure used to show only a red dot,
      // hiding coded reasons like TVCM-READ-EMPTY-BARS from everyone but the console.
      const payload = analysisErrorPayload(err);
      mainWindow?.webContents.send(IPC.ANALYZE_STATUS, payload.status, payload.message);
      console.error('[scheduler] background analysis failed:', payload.message);
    },
    (status) => {
      mainWindow?.webContents.send(IPC.ANALYZE_STATUS, status);
    },
    (nextMs) => {
      mainWindow?.webContents.send(IPC.SCHEDULER_NEXT_TICK, nextMs);
    },
  );
  // The per-tick permission: inside the automatic window, on a trading weekday, with AI
  // on at all. Outside it the scheduler keeps its clock and makes no call (TVCM-46).
  scheduler.setAutoGate(() => aiGate.aiAutoAllowed(getSettings(), Date.now()));

  maybeAutostartScheduler();

  maybeShowPanel();
  maybeOpenPnlWindow();

  // IPC: on-demand analysis (awaitable; status updates via callback)
  ipcMain.handle(IPC.ANALYZE_RUN, async () => {
    setStatusCallback((status) => {
      mainWindow?.webContents.send(IPC.ANALYZE_STATUS, status);
    });
    // The panel's Refresh and the tray's "Refresh Now" are the same action and now share
    // one path, so they cannot disagree again and a double press costs one call (TVCM-62).
    const out = await manualAnalysis.run();
    if (!out.ok || !out.result) throw new Error(out.message ?? 'Analysis failed');
    return out.result;
  });

  // IPC: raw snapshot
  ipcMain.handle(IPC.SNAPSHOT_RAW, async () => getSnapshot());

  // IPC: annotation — toggle one slot (partial 5-input write)
  ipcMain.handle(IPC.ANNOTATE_TOGGLE, async (_e, slotIndex: number, price: number, kind: string, label: string, visible: number, priority: string = 'primary') => {
    await writeLevel(slotIndex, price, kind, label, visible, priority);
  });

  // IPC: annotation — write all levels at once (all 40 inputs)
  ipcMain.handle(IPC.ANNOTATE_DRAW_ALL, async (_e, levels: import('../shared/types').LevelAnnotation[]) => {
    await writeLevels(levels);
  });

  // IPC: annotation — zero out all 8 slots
  ipcMain.handle(IPC.ANNOTATE_CLEAR_ALL, async () => {
    await clearAllLevels();
  });

  // IPC: settings
  ipcMain.handle(IPC.AI_WINDOW_STATUS, () => {
    const settings = getSettings();
    return {
      enabled:  aiGate.aiAllowed(settings),
      autoOpen: aiGate.aiAutoAllowed(settings, Date.now()),
      sentence: aiGate.autoWindowText(settings),
      mode:     currentMode(),
    };
  });
  ipcMain.handle(IPC.SETTINGS_GET, () => getSettings());
  ipcMain.handle(IPC.SETTINGS_UPDATE, (_e, partial: Partial<import('../shared/types').AppSettings>) => {
    const updated = { ...getSettings(), ...partial };
    saveSettings(updated);

    if ('cdpPort' in partial && partial.cdpPort !== undefined) {
      setCdpPort(partial.cdpPort);
    }
    if ('apiKeyOverride' in partial && partial.apiKeyOverride !== undefined) {
      setApiKeyOverride(partial.apiKeyOverride);
    }
    if ('aiAnalysisEnabled' in partial) {
      const on = aiGate.aiAllowed(updated);
      setAiAnalysisEnabled(on);
      setAnnotationsEnabled(on);
      if (on) {
        startSchedulerOnce();
      } else {
        // Turning it off stops the timer and wipes the chart of anything AI drew.
        scheduler?.stop();
        void clearAllLevels().catch(() => {});
        void clearTradePlan().catch(() => {});
      }
    }
    if ('autoRefresh' in partial) {
      if (partial.autoRefresh && schedulerStarted && scheduler && !scheduler.isRunning()) {
        scheduler.resume();
      } else if (!partial.autoRefresh && scheduler?.isRunning()) {
        scheduler.stop();
      }
    }
    if ('orderImportFolder' in partial) {
      orderImport?.setFolder(partial.orderImportFolder);
      void orderImport?.scanOnce();
    }
    if ('orderImportEnabled' in partial) {
      if (partial.orderImportEnabled) orderImport?.start(); else orderImport?.stop();
    }
    if ('liveFeedEnabled' in partial) {
      if (partial.liveFeedEnabled) liveFeed?.start(); else liveFeed?.stop();
    }
    // Settings is the third place the toggle lives; route it through the one function
    // so the tray checkbox and both windows follow.
    if ('paperMode' in partial && partial.paperMode !== undefined) {
      setPaperMode(partial.paperMode);
    }
    if ('orderImportStaleMinutes' in partial || 'orderImportEnabled' in partial) {
      refreshTrayTitle();
    }

    return updated;
  });

  // IPC: scheduler pause / resume
  ipcMain.handle(IPC.SCHEDULER_PAUSE, () => { scheduler?.stop(); });
  ipcMain.handle(IPC.SCHEDULER_RESUME, () => {
    if (schedulerStarted) scheduler?.resume(); else startSchedulerOnce();
  });

  // IPC: P&L
  ipcMain.handle(IPC.PNL_GET, () => pnlTracker?.getSnapshot() ?? null);
  ipcMain.handle(IPC.ORDER_IMPORT_GET, () => displayState());
  ipcMain.handle(IPC.PAPER_MODE_GET, () => ({
    paperMode: paperMode(),
    merged:    currentMergedState(),
  }));
  ipcMain.handle(IPC.PAPER_MODE_SET, (_e, on: boolean) => { setPaperMode(!!on); return paperMode(); });

  // Corrections: Jim's recorded missing fills. Nothing is ever added without his click.
  // Paper only, twice over: refused here unless paper mode is on, and refused again by
  // the store. The journal is the only copy of anything TradingView has reset away.
  ipcMain.handle(IPC.PAPER_JOURNAL_FRESH, () => {
    if (!paperMode()) return false;
    const done = paperJournal?.startFresh('paper') ?? false;
    if (done) { void liveFeed?.readOnce(); publishPnl(); }
    return done;
  });
  ipcMain.handle(IPC.CORRECTION_LIST, () => correctionsWithReview());
  ipcMain.handle(IPC.CORRECTION_SUGGESTION, () => liveFeed?.getState().suggestion ?? null);
  // TVCM-66: Add answers. It used to write the correction, kick off a re-read and hand
  // back the stored row — so when nothing applied it, the window had no way to know and
  // the banner sat there unchanged. The re-read is now awaited and its result judged, so
  // the button can say "added", or which rule refused it.
  ipcMain.handle(IPC.CORRECTION_ADD, async (_e, input: unknown) => {
    const made = correctionsStore?.add(paperMode() ? 'paper' : 'live', input) ?? null;
    orderImport?.reapplyCorrections();
    let state: unknown = null;
    try { state = await liveFeed?.readOnce(); } catch { /* judged as "not taken up" below */ }
    publishPnl();
    return { correction: made, outcome: correctionsLib.correctionOutcome(state, made) };
  });
  // GYM-SETUP-LIST / GYM-TAG-BUTTON: Jim's setup list and the one-click tag. Every one of
  // these is a forward to gym-setup-api.ts, which is where the behaviour is and where the
  // tests are. Nothing here tags a trade on its own or touches an order.
  ipcMain.handle(IPC.GYM_SETUPS_LIST, (_e, includeRetired?: boolean) =>
    setupApi.listSetups(includeRetired));
  ipcMain.handle(IPC.GYM_SETUPS_ADD, (_e, name: unknown, description?: unknown) =>
    setupApi.addSetup(name, description));
  ipcMain.handle(IPC.GYM_SETUPS_RENAME, (_e, id: number, name: unknown, description?: unknown) =>
    setupApi.renameSetup(id, name, description));
  ipcMain.handle(IPC.GYM_SETUPS_RETIRE, (_e, id: number, revive?: boolean) =>
    setupApi.retireSetup(id, revive));
  ipcMain.handle(IPC.GYM_SETUPS_REMOVE, (_e, id: number) => setupApi.removeSetup(id));
  ipcMain.handle(IPC.GYM_TAG_STATUS, () => setupApi.status());
  ipcMain.handle(IPC.GYM_TAG_PENDING, (_e, setupId: number | null) =>
    setupApi.setPendingTag(setupId));
  ipcMain.handle(IPC.GYM_TAG_TRADE, (_e, tradeKey: string, setupId: number | null) =>
    setupApi.tagTrade(tradeKey, setupId));
  ipcMain.handle(IPC.GYM_PERIOD_PNL, (_e, from: string, to: string) => pnlApi.period(from, to));
  ipcMain.handle(IPC.GYM_BALANCES_GET, () => pnlApi.balances());
  ipcMain.handle(IPC.GYM_BALANCE_SET, (_e, segment: number, amount: unknown) =>
    pnlApi.setBalance(segment, amount));
  // GYM-PANEL-SHELL: the panel's Reports button opens the window the tray already opens.
  ipcMain.handle(IPC.PNL_WINDOW_OPEN, () => { openPnlWindow(); });
  ipcMain.handle(IPC.GYM_TODAY, () => pnlApi.today());
  ipcMain.handle(IPC.GYM_HABITS, (_e, from: string, to: string) => pnlApi.habits(from, to));
  ipcMain.handle(IPC.GYM_COACH_BASIS, () => pnlApi.coachBasis());
  // GYM-SHELL-COUNT: the panel's day line counts trades with the record, not with
  // contract-sides, and the Paper period tab counts the same rows.
  ipcMain.handle(IPC.GYM_DAY_TRADES, (_e, day) => pnlApi.dayTrades(day));
  ipcMain.handle(IPC.GYM_HABIT_TRADES, (_e, flag: string, from: string, to: string) =>
    pnlApi.habitTrades(flag, from, to));
  // GYM-REPORT-XLSX: the same period, as a spreadsheet. It only ever creates a file.
  ipcMain.handle(IPC.GYM_EXPORT_XLSX, (_e, from: string, to: string) =>
    buildPeriodWorkbook({
      store:  () => gymTrades,
      resets: () => ((paperJournal?.get('paper') as { resets?: unknown[] })?.resets ?? []),
    }, from, to));
  ipcMain.handle(IPC.GYM_EXPORT_PDF, (_e, from: string, to: string) =>
    buildPeriodPdf({
      store:  () => gymTrades,
      resets: () => ((paperJournal?.get('paper') as { resets?: unknown[] })?.resets ?? []),
    }, from, to));

  ipcMain.handle(IPC.CORRECTION_REMOVE, (_e, id: string) => {
    correctionsStore?.remove(paperMode() ? 'paper' : 'live', id);
    orderImport?.reapplyCorrections();
    void liveFeed?.readOnce().then(() => publishPnl());
    publishPnl();
  });
  ipcMain.handle(IPC.PNL_WINDOW_CLOSE, () => { pnlWindow?.close(); });
  ipcMain.handle(IPC.ORDER_IMPORT_SESSIONS, () => sessionList());
  ipcMain.handle(IPC.ORDER_IMPORT_DETAIL, (_e, sessionDate: string) => sessionDetail(sessionDate));

  // IPC: trade plan bracket
  ipcMain.handle(IPC.ANNOTATE_TRADE_PLAN, async (_e, entry: number, stop: number, target: number) => {
    await writeTradePlan(entry, stop, target);
  });
  ipcMain.handle(IPC.ANNOTATE_CLEAR_TRADE_PLAN, async () => {
    await clearTradePlan();
  });

  // IPC: candle pattern markers
  ipcMain.handle(IPC.ANNOTATE_PATTERN_MARKERS, async (_e, markers: PatternMarker[]) => {
    await writePatternMarkers(markers);
  });

  // IPC: box one pattern's own candles on Jim's chart (TVCM-57).
  //
  // The expression clears TVCM's previous box before drawing, so at most one mark exists
  // at a time, and it only ever removes shapes carrying TVCM's tag — Jim's own drawings
  // are never touched. If TradingView's window is backgrounded its renderer is parked and
  // the box paints the moment he switches to the chart; the call still succeeds.
  ipcMain.handle(IPC.CHART_MARK_SHOW, async (_e, payload: ChartMarkPayload): Promise<ChartMarkResult> => {
    try {
      const request = chartHighlight.markRequestFor(payload?.pattern);
      if (!request) return { ok: false, error: 'TVCM-CHART-NO-BARS' };
      const expr = chartHighlight.highlightExpression(request);
      if (!expr) return { ok: false, error: 'TVCM-CHART-NO-BARS' };
      const raw = (await evalPage(expr)) as string;
      return JSON.parse(raw) as ChartMarkResult;
    } catch (e) {
      return { ok: false, error: 'TVCM-CHART-DRAW-FAILED', message: e instanceof Error ? e.message : String(e) };
    }
  });

  // IPC: every pattern of the current session, scored (TVCM-58). NO AI call — this is
  // patterns.js over the bars TradingView already holds, which is what makes it free
  // enough to run over a whole day.
  //
  // SESSION_BAR_COUNT is deliberately large, but TradingView only answers with what it has
  // loaded: measured 2026-12-02, 397 one-minute bars against a ~1380-bar session. Loading
  // more would mean scrolling Jim's chart, which TVCM may not do, so the scan reports
  // `partial` and the panel says which window it really covered.
  ipcMain.handle(IPC.SESSION_PATTERNS_SCAN, async (): Promise<SessionPatternScan> => scanSessionNow());

  // IPC: put the session's patterns on the chart, filtered and capped.
  ipcMain.handle(IPC.SESSION_MARKS_SHOW, async (_e, req: SessionMarksRequest): Promise<SessionMarksResult> => {
    try {
      const scan = await scanSessionNow();
      if (!scan.ok) return { ok: false, error: scan.error, shown: 0, total: 0, capped: false,
                             note: null, created: 0, removed: 0, kept: 0, scan };
      // The vertical step a stacked mark moves by, and how many levels there is room
      // for. TVCM-64: this used to be the median RANGE of the patterns found, which
      // scales with the TIMEFRAME while the price window on screen does not — at 5
      // minutes it flung 14 of 18 marks clean off the chart. It comes from the window
      // the chart is actually showing now; the median is only the fallback for when
      // the chart will not say.
      const ranges = scan.hits
        .map(h => Number(h.high) - Number(h.low))
        .filter(r => Number.isFinite(r) && r > 0)
        .sort((a, b) => a - b);
      const median = ranges.length ? ranges[Math.floor(ranges.length / 2)] : 1;
      const view = await readChartViewport();
      const plan = sessionMarks.stackPlanFor({
        visiblePriceRange: view?.priceRange ?? null,
        panePixels: view?.panePixels ?? null,
        medianBarRange: median,
      });
      const sel = sessionMarks.buildMarks(scan.hits, {
        tags: req?.tags, signals: req?.signals, cap: req?.cap ?? sessionMarks.DEFAULT_CAP,
        fullNames: getSettings().patternFullNames === true,
        barSeconds: barSecondsOf(scan.timeframe),
        priceStep: plan.priceStep,
        levels: plan.levels,
      });
      const raw = (await evalPage(sessionMarks.sessionMarksExpression(sel.marks))) as string;
      const drew = JSON.parse(raw) as { ok: boolean; error?: string; created?: string[]; removed?: string[]; kept?: number };
      return {
        ok: !!drew.ok, error: drew.error,
        shown: sel.marks.length, total: sel.totalMarks, capped: sel.capped, note: sel.note,
        created: drew.created?.length ?? 0, removed: drew.removed?.length ?? 0, kept: drew.kept ?? 0,
        scan,
      };
    } catch (e) {
      return { ok: false, error: 'TVCM-SESSION-DRAW-FAILED', shown: 0, total: 0, capped: false,
               note: e instanceof Error ? e.message : String(e), created: 0, removed: 0, kept: 0 };
    }
  });

  // IPC: take every session mark off, and nothing else — the card's box survives.
  ipcMain.handle(IPC.SESSION_MARKS_HIDE, async (): Promise<SessionMarksResult> => {
    try {
      const raw = (await evalPage(sessionMarks.clearSessionExpression())) as string;
      const out = JSON.parse(raw) as { ok: boolean; error?: string; removed?: string[] };
      return { ok: !!out.ok, error: out.error, shown: 0, total: 0, capped: false, note: null,
               created: 0, removed: out.removed?.length ?? 0, kept: 0 };
    } catch (e) {
      return { ok: false, error: 'TVCM-SESSION-CLEAR-FAILED', shown: 0, total: 0, capped: false,
               note: e instanceof Error ? e.message : String(e), created: 0, removed: 0, kept: 0 };
    }
  });

  // IPC: take TVCM's box off the chart, and nothing else.
  ipcMain.handle(IPC.CHART_MARK_CLEAR, async (): Promise<ChartMarkResult> => {
    try {
      const raw = (await evalPage(chartHighlight.clearExpression())) as string;
      return JSON.parse(raw) as ChartMarkResult;
    } catch (e) {
      return { ok: false, error: 'TVCM-CHART-CLEAR-FAILED', message: e instanceof Error ? e.message : String(e) };
    }
  });

  // IPC: register a local price-crossing alert for a level
  ipcMain.handle(IPC.ALERT_CREATE, async (_e, payload: AlertCreatePayload) => {
    try {
      const symbol = await evalPage("window.TradingViewApi.activeChart().symbol()") as string;
      registerAlert(payload.price, payload.label, symbol);
      return { ok: true, alertId: 'local' };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // IPC: remove a local price-crossing alert
  ipcMain.handle(IPC.ALERT_REMOVE, (_e, price: number) => { clearAlertForPrice(price); });

  // IPC: manual test trigger for order-executor (bypasses autoTrade setting)
  ipcMain.handle(IPC.AUTO_TRADE_TEST, async (_e, direction: 'long' | 'short', stop: number, target: number, entry: number) => {
    // ignoreWindow=true bypasses the trading-window guard only. The replay
    // guard still applies — a manual test button must not fire a live order
    // from replayed prices either.
    const attempt = await submitMarketOrder(direction, stop, target, entry, false, true);
    pushAutoTradeStatus(attempt.outcome, attempt.reason, direction);
    return attempt;
  });

  // IPC: delete cooldown file so the next trade can fire immediately
  ipcMain.handle(IPC.COOLDOWN_STATUS, () => getCooldownStatus());
  // Renderer console errors/warnings, written to the same always-on log file.
  // One-way on purpose: logging must never make the panel await the main process.
  ipcMain.on(IPC.LOG_RENDERER, (_e, level: string, message: string) => {
    logLine(`renderer:${level === 'warn' ? 'warn' : 'error'}`, String(message));
  });

  ipcMain.handle(IPC.TRADE_WINDOW_STATUS, () => getTradeWindowStatus());

  ipcMain.handle(IPC.COOLDOWN_DELETE, () => {
    const cooldownPath = path.join(app.getPath('userData'), 'order-cooldown.json');
    try {
      fs.unlinkSync(cooldownPath);
      console.log('[cooldown] deleted', cooldownPath);
      return { deleted: true };
    } catch {
      return { deleted: false };
    }
  });

  // IPC: force CDP reconnect
  ipcMain.handle(IPC.BRIDGE_RECONNECT, () => { resetConnection(); invalidateStudyCache(); resetNotifier(); });

  // IPC: API key status
  ipcMain.handle(IPC.SETTINGS_KEY_STATUS, () => getKeyStatus());

  // IPC: Export analysis as local HTML file
  ipcMain.handle(IPC.GDRIVE_EXPORT, async () => {
    if (!lastResult) throw new Error('No analysis result to export');
    const defaultName = docName(lastResult) + '.html';
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: path.join(app.getPath('desktop'), defaultName),
      filters: [{ name: 'HTML', extensions: ['html'] }],
    });
    if (canceled || !filePath) return { cancelled: true };
    await fs.promises.writeFile(filePath, formatAsHtml(lastResult), 'utf-8');
    shell.showItemInFolder(filePath);
    return { filePath };
  });

  // IPC: app version
  ipcMain.handle(IPC.APP_VERSION, () => app.getVersion());

  // Price-crossing alert poller — checks every 5 s, fires macOS notification on cross.
  // The expression lives in tv-reader so it shares the bar-index-aware reader.
  const PRICE_POLL_EXPR = getPricePollExpr();

  // Latches the coded error so a persistent fault is logged once, not every 5 s.
  let alertNoBarLogged = false;

  // TVCM-64: the same five-second read tells TVCM which chart it is looking at. When
  // Jim changes the timeframe or the symbol, every mark TVCM drew is pinned to bar
  // times and prices that no longer mean anything — so they come off at once and the
  // panel is told, instead of sitting there wrong until the next 45-second redraw.
  const watcher = chartWatch.createChartWatch({
    clearSessionMarks: () => evalPage(sessionMarks.clearSessionExpression()),
    clearCardBox:      () => evalPage(chartHighlight.clearExpression()),
    notify: (change) => {
      console.log(`[chart-watch] chart changed: ${change.from.symbol} ${change.from.timeframe} ` +
                  `-> ${change.to.symbol} ${change.to.timeframe} — TVCM's own marks swept`);
      mainWindow?.webContents.send(IPC.CHART_CHANGED, change);
    },
  });

  // GYM-SIGNAL-STORE: write down every AYN Buy/Sell label the first moment it appears, and
  // log anything that later disagrees with what was written. 20 s is well inside a 1-minute
  // bar, so a label that only exists while a bar forms is still caught.
  setInterval(() => { void pollAynSignals(); }, 20_000);

  setInterval(async () => {
    try {
      const result = (await evalPage(PRICE_POLL_EXPR)) as
        { price?: number; symbol?: string; timeframe?: string; error?: string } | null;
      await watcher.see(result);
      if (result && typeof result.price === 'number' && result.symbol) {
        alertNoBarLogged = false;
        checkCrossings(result.price, result.symbol);
      } else if (result && result.error) {
        // Chart was reachable but no bar came back — name it instead of skipping.
        if (!alertNoBarLogged) {
          console.error(
            `[alert-poller] ${result.error}: chart is readable but no bar could be read — ` +
            'price-crossing alerts are not being checked',
          );
          alertNoBarLogged = true;
        }
      }
    } catch (_) { /* CDP not connected — skip silently */ }
  }, 5000);
});

app.on('before-quit', () => {
  isQuitting = true;
  pnlTracker?.stop();
  orderImport?.stop();
  liveFeed?.stop();
  if (trayTitleTimer) { clearInterval(trayTitleTimer); trayTitleTimer = null; }
  if (modeTimer) { clearInterval(modeTimer); modeTimer = null; }
  void disconnect();
});
