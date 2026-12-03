// manual-analysis.ts — one analysis, right now, because Jim asked for it (TVCM-62).
//
// Jim, 2026-12-02 20:00 CT: "I don't think the Refresh Now item is working." It was not.
// The tray item called `scheduler.triggerNow()`, and the first thing the scheduler's
// `_execute()` does is ask the AUTOMATIC gate:
//
//     if (!this._autoAllowed()) { this._skippedForWindow += 1; ...; return; }
//
// Off-hours that gate is false, so the menu item counted a skip and returned — silently,
// with no error and nothing in the log. Meanwhile the panel's Refresh button went through
// IPC ANALYZE_RUN, which asks `aiManualAllowed()` — true off-hours — and worked. Two
// controls with the same name and two different answers, which is worse than one broken
// one, because the working half hides the broken half.
//
// Pressing Refresh IS the decision to spend (TVCM-46), inside the window or outside it.
// This is the one path both controls now use. It deliberately knows nothing about the
// scheduler, so it cannot start automatic analysis as a side effect.

import type { AnalysisResult } from '../shared/types';

/** Everything this needs from the app, so it can be driven by a stub in tests. */
export interface ManualAnalysisDeps {
  /** Is AI switched on at all? The only thing that may refuse a manual run. */
  manualAllowed(): boolean;
  /** What to tell Jim when it is switched off. */
  offReason(): string;
  /** The real analysis. Throws if TradingView cannot be reached. */
  runAnalysis(): Promise<AnalysisResult>;
  /** Progress for the panel: 'loading' while it runs, then 'complete' or 'error'. */
  onStatus(status: 'loading' | 'complete' | 'error', message?: string): void;
  /** Where the finished result goes — recorded, pushed to the panel, drawn. */
  onResult(result: AnalysisResult): void;
  /** Bring the panel up, so the answer (or the refusal) is somewhere Jim can see it. */
  showPanel(): void;
}

export interface ManualAnalysisOutcome {
  ok: boolean;
  result?: AnalysisResult;
  message?: string;
}

/** Turn a raw failure into something worth reading in a menu-driven app. */
function plainError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/ECONNREFUSED|ECONNRESET|socket hang up|connect |WebSocket|9222/i.test(raw)) {
    return 'TradingView is not reachable — is it running with --remote-debugging-port=9222?';
  }
  if (/no chart|activeChart|TradingViewApi/i.test(raw)) {
    return 'TradingView answered but no chart is open.';
  }
  return raw;
}

/**
 * The shared "run one analysis now" path for the tray item and the panel button.
 *
 * At most one runs at a time: a second press while one is in flight joins the first
 * rather than paying for a second. The guard is released on failure as well as success,
 * so one bad run cannot wedge the button shut.
 */
export function createManualAnalysis(deps: ManualAnalysisDeps) {
  let inFlight: Promise<ManualAnalysisOutcome> | null = null;

  async function once(): Promise<ManualAnalysisOutcome> {
    deps.showPanel();
    if (!deps.manualAllowed()) {
      const message = deps.offReason();
      deps.onStatus('error', message);
      return { ok: false, message };
    }
    deps.onStatus('loading');
    try {
      const result = await deps.runAnalysis();
      deps.onResult(result);
      deps.onStatus('complete');
      return { ok: true, result };
    } catch (err) {
      const message = plainError(err);
      deps.onStatus('error', message);
      return { ok: false, message };
    }
  }

  return {
    /** Run one analysis now, or join the one already running. */
    run(): Promise<ManualAnalysisOutcome> {
      if (inFlight) return inFlight;
      inFlight = once().finally(() => { inFlight = null; });
      return inFlight;
    },
    /** True while an analysis is in flight, for anything that wants to grey a control. */
    isRunning(): boolean { return inFlight !== null; },
  };
}
