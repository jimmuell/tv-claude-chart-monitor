/**
 * bridge.ts
 *
 * Main-process bridge between Electron and the TradingView CDP reader.
 * Owns the reader singleton, config loading, and the runAnalysis() entry point
 * called by index.ts IPC handlers.
 */

import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import type { AnalysisResult, KeyStatus, AlertCreateResult } from '../shared/types';
import { getSettings } from './settings';

// ---------------------------------------------------------------------------
// Logger
// ---------------------------------------------------------------------------

interface Logger {
  info:  (...args: unknown[]) => void;
  warn:  (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

/** Lightweight chart state used by the scheduler to detect replay progress. */
export interface BarState {
  replayMode:    boolean;
  /** Open time (epoch SECONDS) of the most recently closed bar. */
  closedBarTime: number;
  /** Open time (epoch SECONDS) of the live/forming bar. */
  lastBarTime:   number;
}

const logger: Logger = {
  info:  console.log,
  warn:  console.warn,
  error: console.error,
};

// ---------------------------------------------------------------------------
// Config loading
// ---------------------------------------------------------------------------

interface TvConfig {
  cdpHost: string;
  cdpPort: number;
  pollIntervalMs?: number;
  useMockReader: boolean;
}

interface LlmConfig {
  /** Which backend in src/shared/llm-providers.js handles the call. */
  provider?: 'anthropic' | 'gemini';
  apiKeyEnv: string;
  model: string;
  /** Cheap model for high-volume work (journal lesson extraction). Defaults to `model`. */
  fastModel?: string;
  maxOutputTokens: number;
  enabled: boolean;
  /** Gemini only: 0 disables thinking so the token budget goes to JSON output. */
  thinkingBudget?: number;
  temperature?: number;
  timeoutMs?: number;
  /** Gemini only: models walked after `model` when one is congested or capped. */
  fallbackModels?: string[];
  /** Gemini only: how many times the whole model chain is walked. */
  maxPasses?: number;
}

interface AppConfig {
  tv:         TvConfig;
  /** Active LLM backend. Falls back to `anthropic` for pre-provider configs. */
  llm?:       LlmConfig;
  /** Back-compat only: pre-provider configs had no `llm`. Not the parked block. */
  anthropic?: LlmConfig;
  /** Parked alternative backend, copied over `llm` to switch providers. */
  gemini?:    LlmConfig;
  filter?:    Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Resolve the active LLM block. `llm` wins when present; `anthropic` is the
 * back-compat path for configs written before providers existed (and stays in
 * config.json as a ready-made block to switch back to).
 */
function resolveLlm(cfg: AppConfig): LlmConfig {
  const block = cfg.llm ?? cfg.anthropic;
  if (!block) {
    throw new Error('config.json is missing both an `llm` and an `anthropic` block');
  }
  return { provider: 'anthropic', ...block };
}

function loadConfig(): AppConfig {
  const configPath = path.join(app.getAppPath(), 'config', 'config.json');
  const raw = fs.readFileSync(configPath, 'utf-8');
  return JSON.parse(raw) as AppConfig;
}

// ---------------------------------------------------------------------------
// Lazy-loaded JS modules (CommonJS, live in src/shared/)
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createCdpManager } = require(path.join(app.getAppPath(), 'src/shared/cdp-manager.js')) as {
  createCdpManager: (opts: Record<string, unknown>) => CdpManager;
};

export interface CdpStatus {
  state: 'idle' | 'connected' | 'lost';
  connected: boolean;
  since: number | null;
  lostAt: number | null;
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  description: string;
}
interface CdpManager {
  withReader<T>(fn: (r: ReturnType<typeof createReader>) => Promise<T>): Promise<T>;
  ensureConnected(): Promise<void>;
  reset(): void;
  close(): Promise<void>;
  isConnected(): boolean;
  status(): CdpStatus;
  peekReader(): ReturnType<typeof createReader> | null;
}

/** How many closed bars the panel is given. Enough for the card's chart and its context. */
const PANEL_BAR_COUNT = 40;
/** How many bars the small chart on an expanded card draws. */
const CARD_CHART_BARS = 14;

const { AI_OFF_CODE, AI_OFF_REASON } = require(path.join(app.getAppPath(), 'src/shared/ai-gate.js')) as {
  AI_OFF_CODE: string; AI_OFF_REASON: string;
};

const { createReader, PRICE_POLL_EXPR } = require(path.join(app.getAppPath(), 'src/shared/tv-reader')) as {
  PRICE_POLL_EXPR: string;
  createReader: (config: AppConfig, log: Logger) => {
    connect():                                    Promise<boolean>;
    disconnect():                                 Promise<void>;
    /** Fires when the socket closes on its own, so an outage is seen at once. */
    onDisconnect(cb: () => void):                 void;
    /** The target this reader is attached to, and the live one, for page-swap detection. */
    targetId():                                   string | null;
    liveTargetId():                               Promise<string | null>;
    readSnapshot(opts?: { barCount?: number }):   Promise<unknown>;
    readBarState():                               Promise<unknown>;
    hasNewClose(snapshot: unknown):               boolean;
    setStudyInputs(studyId: string, patch: Record<string, unknown>): Promise<{ok: boolean; error?: string}>;
    evalPage(expression: string):                 Promise<unknown>;
    createAlert(price: number, label: string, symbol: string, resolution: string): Promise<unknown>;
  };
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
// TVCM-55: which candles a pattern card is about, and whether patterns.js agrees with
// the AI. CommonJS because it calls patterns.js; the renderer never imports it.
const { describePattern, countPatterns } = require(path.join(app.getAppPath(), 'src/shared/pattern-map.js')) as {
  describePattern: (entry: unknown, closedBars: unknown, opts?: unknown) => Record<string, unknown>;
  countPatterns: (closedBars: unknown) => Record<string, number>;
};

const { buildContext } = require(path.join(app.getAppPath(), 'src/shared/context')) as {
  buildContext(snapshot: unknown, opts: { tickSize: number; maPeriod: number }): unknown;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { CommentaryEngine } = require(path.join(app.getAppPath(), 'src/shared/commentary')) as {
  CommentaryEngine: new (
    llmConfig: LlmConfig,
    log: Logger,
  ) => {
    analyze(ctx: unknown, reasons: Array<{ kind: string }>): Promise<unknown>;
  };
};

// ---------------------------------------------------------------------------
// Module-level singletons
// ---------------------------------------------------------------------------

type LessonsProvider = () => Array<{
  id: number; pattern: string | null; direction: string | null;
  outcome: string | null; lesson_text: string; context_text: string | null;
}>;
let lessonsProvider: LessonsProvider | null = null;

/** Called by index.ts after TradeStore is ready. */
export function setLessonsProvider(fn: LessonsProvider): void {
  lessonsProvider = fn;
}

let config: AppConfig = loadConfig();
let engine: InstanceType<typeof CommentaryEngine> | null = null;

/**
 * The single connection manager every reader goes through. Before TVCM-41 each call site
 * owned a little of this logic, and the one that owned none of it blinded the app for
 * fourteen hours (TVCM-40 §4.1).
 */
const manager: CdpManager = createCdpManager({
  createReader,
  config: () => {
    // Reloaded on every connect so hot-editing config.json — or the port setting — takes
    // effect without a restart.
    config = loadConfig();
    return _cdpPortOverride === null
      ? config
      : { ...config, tv: { ...config.tv, cdpPort: _cdpPortOverride } };
  },
  logger,
  onStatus: (s: string) => sendStatus(s),
});

/** What the tooltip and the panel need to say about the connection, in one object. */
export function connectionState(): CdpStatus {
  return manager.status();
}

/** One call against the reader, with the connection managed around it. */
function withReader<T>(fn: (r: ReturnType<typeof createReader>) => Promise<T>): Promise<T> {
  return manager.withReader(fn);
}

/**
 * Whether TVCM may spend money on an LLM. Set by index.ts from the saved settings on
 * startup and on every change; OFF until told otherwise, so a bridge that is never told
 * cannot bill anybody.
 */
let aiEnabled = false;

/** Turns AI chart analysis on or off. The only way `aiEnabled` ever becomes true. */
export function setAiAnalysisEnabled(on: boolean): void {
  aiEnabled = on === true;
  if (!aiEnabled) engine = null;      // drop the provider as well as the permission
}

/** Whether an LLM call is currently permitted, for callers that need to ask first. */
export function aiAnalysisEnabled(): boolean {
  return aiEnabled;
}

/**
 * Ensure the CommentaryEngine is initialised.
 *
 * The gate is here as well as at the top of runAnalysis() on purpose: this is the only
 * place in the app that constructs a provider, so a future caller that finds another way
 * to an analysis still cannot reach one (TVCM-44).
 */
function ensureEngine(): void {
  if (!aiEnabled) throw new Error(`${AI_OFF_CODE}: ${AI_OFF_REASON}`);
  if (!engine) {
    engine = new CommentaryEngine(resolveLlm(config), logger);
  }
}

let statusCallback: ((status: string) => void) | null = null;

// Runtime overrides applied by index.ts when settings change
let _cdpPortOverride: number | null = null;
let _apiKeyOverride:  string | null = null;
// Capture original env value before any override is applied
const _originalApiKeyValue: string | undefined = process.env[resolveLlm(config).apiKeyEnv];

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export function setStatusCallback(cb: (status: string) => void): void {
  statusCallback = cb;
}

export function setCdpPort(port: number | null): void {
  _cdpPortOverride = port;
  // A deliberate port change is not an outage: the backoff starts clean so the first
  // attempt on the new port happens at once.
  manager.reset();
}

export function setApiKeyOverride(key: string): void {
  _apiKeyOverride = key || null;
  const keyEnv = resolveLlm(config).apiKeyEnv;
  if (_apiKeyOverride) {
    process.env[keyEnv] = _apiKeyOverride;
  } else if (_originalApiKeyValue !== undefined) {
    process.env[keyEnv] = _originalApiKeyValue;
  } else {
    delete process.env[keyEnv];
  }
  engine = null;
}

export function resetConnection(): void {
  manager.reset();
}

export function getKeyStatus(): KeyStatus {
  if (_apiKeyOverride) return 'override';
  const val = process.env[resolveLlm(config).apiKeyEnv];
  return val ? 'env' : 'missing';
}

function sendStatus(status: string): void {
  if (statusCallback) {
    statusCallback(status);
  }
}

export async function runAnalysis(): Promise<AnalysisResult> {
  // Refused before anything is read, so an analysis that cannot finish does not cost a
  // CDP round trip either.
  if (!aiEnabled) throw new Error(`${AI_OFF_CODE}: ${AI_OFF_REASON}`);
  const analysisStartedAt = Date.now();
  sendStatus('Reading chart data...');
  let snapshot: unknown;
  try {
    snapshot = await withReader(r => r.readSnapshot({ barCount: 300 }));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('connection refused') || msg.toLowerCase().includes('econnrefused')) {
      throw new Error(
        'Cannot connect to TradingView. Launch TradingView Desktop with: --remote-debugging-port=9222',
      );
    }
    throw err;
  }

  const ctx = buildContext(snapshot, { tickSize: 0.25, maPeriod: 20 });
  if (ctx === null || ctx === undefined) {
    // Distinguish a bar-read fault from a genuinely short chart, so the user
    // sees the cause rather than a generic "not enough data".
    const readError = (snapshot as { readError?: string } | null)?.readError;
    throw new Error(
      readError
        ? `${readError}: TradingView reported its data as loaded but no bars could be read`
        : 'Not enough bar data to build context',
    );
  }

  // Inject approved lessons so CommentaryEngine can learn from past trades.
  if (lessonsProvider) {
    const lessons = lessonsProvider();
    if (lessons.length > 0) {
      (ctx as Record<string, unknown>).lessons = lessons;
    }
  }

  sendStatus('Analyzing...');
  ensureEngine();
  const commentary = await engine!.analyze(ctx, [{ kind: 'on-demand' }]);

  const typedCtx = ctx as {
    symbol:    string;
    timeframe: string;
    closedBar: { close: number; time: number };
  };

  // Compute the close time of the currently-forming bar (last candle in snapshot).
  const snapCandles = (snapshot as { candles?: Array<{ time: number }> })?.candles;
  const lastCandle  = snapCandles && snapCandles.length > 0 ? snapCandles[snapCandles.length - 1] : null;
  const resNum      = parseFloat(typedCtx.timeframe);
  const barCloseMs  = lastCandle && !isNaN(resNum)
    ? (lastCandle.time + resNum * 60) * 1000
    : 0;

  // TVCM-55. The CLOSED series only — the snapshot's last candle is the bar still
  // forming (context.js:239) — so `bar_offset 0` is simply the last element and the
  // panel never has to do that arithmetic. Capped: the card draws about 14 bars and
  // shipping 300 through IPC on every analysis would be waste.
  const closedBars = (snapCandles ?? []).slice(0, -1).slice(-PANEL_BAR_COUNT).map((c) => {
    const b = c as unknown as { time: number; open: number; high: number; low: number; close: number };
    return { time: b.time, open: +b.open, high: +b.high, low: +b.low, close: +b.close };
  });

  // Resolve every pattern card against those candles. No LLM call: this is patterns.js
  // and arithmetic. A card the rules do not confirm says so, which is how Jim finds out
  // the model was wrong.
  const resolved = commentary as AnalysisResult['commentary'];
  if (resolved && Array.isArray(resolved.candlestick_patterns)) {
    for (const p of resolved.candlestick_patterns) {
      try {
        const d = describePattern(p, closedBars, { chartBars: CARD_CHART_BARS });
        (p as unknown as Record<string, unknown>).view = {
          tag: d.tag, candles: d.candles, known: d.known, lengthUnknown: d.lengthUnknown,
          chartHighlight: d.chartHighlight, confirmed: d.confirmed, confirmText: d.confirmText,
          bars: d.bars, chart: d.chart,
        };
      } catch {
        // A card that cannot be resolved still renders; it simply has no candles to show.
      }
    }
  }

  return {
    symbol:         typedCtx.symbol,
    timeframe:      typedCtx.timeframe,
    closedBarPrice: typedCtx.closedBar.close,
    barCloseMs,
    replayMode:     !!(snapshot as { replayMode?: boolean }).replayMode,
    closedBarTime:  typedCtx.closedBar.time ?? 0,
    commentary:     resolved,
    closedBars,
    // How often TVCM's OWN rules saw each pattern in those bars, for the library view.
    // The detector's tally, not the AI's opinion, and no provider call.
    patternCounts:  countPatterns(closedBars),
    // How long this analysis took end to end, so the panel can warn when manual
    // replay stepping outruns it.
    analysisMs:     Date.now() - analysisStartedAt,
  };
}

/**
 * Cheap poll for scheduler use: replay flag + latest closed-bar timestamp,
 * without pulling a full 300-bar snapshot and without a Claude call.
 *
 * Deliberately does NOT tear down the connection on failure — this runs every
 * few seconds during replay, and a transient read error should not force a
 * reconnect. Returns null on any problem; callers treat that as "no change".
 */
export async function peekBarState(): Promise<BarState | null> {
  try {
    const raw = await withReader(r => r.readBarState());
    if (!raw || typeof raw !== 'object') return null;
    const s = raw as Partial<BarState>;
    if (typeof s.closedBarTime !== 'number') return null;
    return {
      replayMode:    !!s.replayMode,
      closedBarTime: s.closedBarTime,
      lastBarTime:   typeof s.lastBarTime === 'number' ? s.lastBarTime : s.closedBarTime,
    };
  } catch {
    return null;
  }
}

export async function getSnapshot(): Promise<unknown> {
  return withReader(r => r.readSnapshot({ barCount: 300 }));
}

export async function callSetStudyInputs(
  studyId: string,
  patch: Record<string, unknown>,
): Promise<{ok: boolean; error?: string}> {
  return withReader(r => r.setStudyInputs(studyId, patch));
}

/** The model id the active LLM block is configured to use, for provenance on saved calls. */
export function getActiveModelId(): string | null {
  try {
    return resolveLlm(loadConfig()).model ?? null;
  } catch {
    return null;
  }
}

/**
 * Recent bars plus the chart's current identity, for the grader.
 * Returns null when the chart cannot be read, so callers can skip a cycle.
 */
export async function peekBars(barCount = 300): Promise<{
  symbol: string; timeframe: string; replayMode: boolean;
  candles: Array<{ time: number; open: number; high: number; low: number; close: number }>;
} | null> {
  let snap: {
    symbol?: string; timeframe?: string; replayMode?: boolean; readError?: string;
    candles?: Array<{ time: number; open: number; high: number; low: number; close: number }>;
  } | null;
  try {
    snap = (await withReader(r => r.readSnapshot({ barCount }))) as {
    symbol?: string; timeframe?: string; replayMode?: boolean; readError?: string;
      candles?: Array<{ time: number; open: number; high: number; low: number; close: number }>;
    } | null;
  } catch {
    return null;
  }
  if (!snap || snap.readError || !Array.isArray(snap.candles) || snap.candles.length === 0) {
    return null;
  }
  return {
    symbol:     String(snap.symbol ?? ''),
    timeframe:  String(snap.timeframe ?? ''),
    replayMode: !!snap.replayMode,
    candles:    snap.candles,
  };
}

/** The page expression the alert poller evaluates to read the newest bar's price. */
export function getPricePollExpr(): string {
  return PRICE_POLL_EXPR;
}

export async function evalPage(expression: string): Promise<unknown> {
  return withReader(r => r.evalPage(expression));
}

export async function createLevelAlert(
  price: number,
  label: string,
): Promise<AlertCreateResult> {
  return withReader(async (r) => {
    const symbol     = await r.evalPage("window.TradingViewApi.activeChart().symbol()") as string;
    const resolution = await r.evalPage("window.TradingViewApi.activeChart().resolution()") as string;
    return r.createAlert(price, label, symbol, resolution) as Promise<AlertCreateResult>;
  });
}

export async function findStudyId(nameContains: string): Promise<string | null> {
  const name = JSON.stringify(nameContains);
  const expr = `
    (() => {
      try {
        const api = window.TradingViewApi;
        const chart = api && typeof api.activeChart === 'function' ? api.activeChart() : null;
        if (!chart) return null;
        const studies = typeof chart.getAllStudies === 'function' ? (chart.getAllStudies() || []) : [];
        const found = studies.find(s => s.name && s.name.includes(${name}));
        return found ? String(found.id) : null;
      } catch { return null; }
    })()
  `;
  const result = await withReader(r => r.evalPage(expr));
  return typeof result === 'string' && result ? result : null;
}

export async function disconnect(): Promise<void> {
  await manager.close();
}
