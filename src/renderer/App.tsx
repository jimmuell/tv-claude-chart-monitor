import React, { useState, useEffect, useRef, useCallback } from 'react';
import { liveSafetyBanner } from '../shared/live-safety';
import ErrorBoundary from './ErrorBoundary';
import type { OrderImportState, AiMode, AnalysisResult, CommentaryResult, SetupVerdict, KeyLevel, LevelAnnotation, HighestProbabilityTrade, PnlSnapshot, CandlestickPattern, AlertCreatePayload, AlertCreateResult, AutoTradeStatus } from '../shared/types';
import { parsePrice } from '../shared/utils';
// TVCM-55. Both are ES modules: the renderer may not load CommonJS (TVCM-46).
import { PatternDetail, PatternLibraryView, PatternWhere, SessionPatternsPanel } from './PatternView';
import { nextMarkState } from '../shared/chart-mark.mjs';
import { formatPrice as safePrice, formatRR as safeRR, formatLevelPrice } from '../shared/card-format.mjs';
import SettingsPanel from './SettingsPanel';
import * as shellView from '../shared/gym-panel-shell.mjs';
import * as coachView from '../shared/gym-coach-card.mjs';
import SetupStrip from './SetupStrip';

// ── Icons ──────────────────────────────────────────────────────────────────

const GearIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.56-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z" />
  </svg>
);

const GoogleDriveIcon: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M4.53 21L0 13.5 4.53 6h4.52L4.53 21z" />
    <path fill="#34A853" d="M19.47 21H4.53l2.26-3.9h15.2z" />
    <path fill="#EA4335" d="M19.47 21l4.53-7.5L19.47 6l-2.26 3.9 4.52 7.6z" />
    <path fill="#0F9D58" d="M9.88 21l2.26-3.9h5.07L9.88 21z" />
    <path fill="#1565C0" d="M4.53 6h4.52l2.26 3.9H6.8z" />
    <path fill="#FFC107" d="M14.14 9.9h5.07l-2.26 3.9h-5.08z" />
  </svg>
);


type GDriveState = 'idle' | 'exporting' | 'success' | 'error';

const GDriveButton: React.FC<{
  onError: (msg: string) => void;
}> = ({ onError }) => {
  const [gState, setGState]   = useState<GDriveState>('idle');
  const stateTimerRef         = useRef<ReturnType<typeof setTimeout> | null>(null);


  useEffect(() => {
    return () => { if (stateTimerRef.current) clearTimeout(stateTimerRef.current); };
  }, []);

  const setTempState = (s: GDriveState, ms: number) => {
    setGState(s);
    if (stateTimerRef.current) clearTimeout(stateTimerRef.current);
    stateTimerRef.current = setTimeout(() => { setGState('idle'); stateTimerRef.current = null; }, ms);
  };

  const handleExport = async () => {
    setGState('exporting');
    try {
      const result = await window.api.exportToDrive();
      if (result.cancelled) { setGState('idle'); return; }
      setTempState('success', 2000);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Export failed');
      setTempState('error', 3000);
    }
  };

  const label = () => {
    switch (gState) {
      case 'exporting': return 'Saving…';
      case 'success':   return 'Saved ✓';
      case 'error':     return 'Failed';
      default:          return 'Save HTML';
    }
  };

  const btnClass = [
    'gdrive-btn-left',
    gState === 'success' ? 'success' : '',
    gState === 'error'   ? 'error-state' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className="gdrive-wrap">
      <button
        className={btnClass}
        onClick={handleExport}
        disabled={gState === 'exporting'}
        title="Save analysis as HTML"
      >
        {gState === 'exporting'
          ? <span className="gdrive-spinner" />
          : <GoogleDriveIcon />
        }
        {label()}
      </button>
    </div>
  );
};

const BackArrowIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" />
  </svg>
);

const EyeOnIcon: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z" />
  </svg>
);

const EyeOffIcon: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.43-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7zM2 4.27l2.28 2.28.46.46C3.08 8.3 1.78 10.02 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3 2 4.27zM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2zm4.31-.78l3.15 3.15.02-.16c0-1.66-1.34-3-3-3l-.17.01z" />
  </svg>
);


// ── Verdict helpers ────────────────────────────────────────────────────────

const VERDICT_LABEL: Record<SetupVerdict, string> = {
  valid_long:       'Buy Setup',
  valid_long_was:   'Missed Buy',
  valid_short:      'Sell Setup',
  valid_short_was:  'Missed Sell',
  no_trade:         'No Setup',
  wait:             'Wait',
};

function verdictColor(v: SetupVerdict): string {
  switch (v) {
    case 'valid_long':
    case 'valid_long_was':
      return 'var(--accent)';
    case 'valid_short':
    case 'valid_short_was':
      return 'var(--bearish)';
    case 'wait':
      return '#f59e0b';
    case 'no_trade':
    default:
      return 'var(--text-secondary)';
  }
}

// ── Key level color helpers ────────────────────────────────────────────────

function levelColors(lvl: KeyLevel, currentPrice: number): { primary: string; secondary: string } {
  if (lvl.color === 'yellow') {
    return { primary: '#f59e0b', secondary: '#fcd34d' };
  }
  const isSupport = lvl.price < currentPrice;
  return isSupport
    ? { primary: '#ef5350', secondary: '#ef9a9a' }
    : { primary: '#42a5f5', secondary: '#90caf9' };
}

function levelKind(lvl: KeyLevel, currentPrice: number): string {
  if (lvl.color === 'yellow' || lvl.color === 'gray') return 'neutral';
  if (lvl.color === 'green') return 'support';
  if (lvl.color === 'red') return 'resistance';
  return lvl.price < currentPrice ? 'support' : 'resistance';
}

// ── Text helpers ───────────────────────────────────────────────────────────

function stripLeadingNumber(text: string): string {
  return text.replace(/^\d+[.)]\s*/, '');
}

function splitBullets(text: unknown): string[] {
  // Defence in depth. commentary.js normalizes card shapes at the provider
  // boundary, but a model can always invent a new one, and a single mistyped
  // field must never throw — an uncaught render error unmounts the whole panel
  // and leaves the trader staring at a blank window mid-session.
  const str = Array.isArray(text)
    ? text.filter(x => typeof x === 'string').join('\n')
    : typeof text === 'string' ? text
    : text == null ? ''
    : String(text);
  if (!str) return [];
  const parts = str.split(/\s*[•·]\s*|\n+/).map(s => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts : [str];
}

// ── Countdown formatter ────────────────────────────────────────────────────

function formatCountdown(ms: number): string {
  if (ms <= 0) return '0:00';
  const totalSeconds = Math.ceil(ms / 1000);
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

// ── Markdown formatter for clipboard ──────────────────────────────────────

function formatAnalysis(result: AnalysisResult): string {
  const { commentary, symbol, timeframe, closedBarPrice } = result;
  const {
    headline, setup_verdict, objective,
    steps_what_happened, what_now, what_not,
    trade_plan, key_levels_to_watch,
    bottom_line, next_trigger, key_lesson,
  } = commentary;

  const lines: string[] = [];
  lines.push(`# ${VERDICT_LABEL[setup_verdict]}: ${headline}`);
  lines.push(`**${symbol} ${timeframe}m @ ${closedBarPrice}**`);
  lines.push('');

  if (key_levels_to_watch && key_levels_to_watch.length > 0) {
    lines.push('## Key Levels');
    for (const lvl of key_levels_to_watch) {
      lines.push(`- **${formatLevelPrice(lvl.price)}** ${lvl.label} — ${lvl.action}`);
    }
    lines.push('');
  }

  if (steps_what_happened.length > 0) {
    lines.push('## What Happened');
    steps_what_happened.forEach((s, i) => {
      lines.push(`${i + 1}. ${stripLeadingNumber(s)}`);
    });
    lines.push('');
  }

  lines.push('## Chart State');
  lines.push(objective);
  lines.push('');

  lines.push('## Directives');
  lines.push(`**NOW:** ${what_now}`);
  lines.push(`**NOT:** ${what_not}`);
  lines.push('');

  if (trade_plan && trade_plan.direction !== 'none') {
    const tp = trade_plan;
    lines.push(`## Trade Plan (${tp.direction.toUpperCase()})`);
    // The same unguarded .toFixed that froze the card lived here too: pressing Copy on
    // the 13:07:24 card would have thrown in the clipboard builder (TVCM-60).
    const entry  = safePrice(tp.entry  ?? tp.entry_text);
    const stop   = safePrice(tp.stop   ?? tp.stop_text);
    const target = safePrice(tp.target ?? tp.target_text);
    const rr     = safeRR(tp.rr ?? tp.rr_text);
    lines.push(`Entry: ${entry} | Stop: ${stop} | Target: ${target} | R:R: ${rr} | ${tp.confidence.toUpperCase()}`);
    if (tp.rationale) lines.push(tp.rationale);
    lines.push('');
  }

  lines.push('## Summary');
  lines.push(bottom_line);
  if (next_trigger) { lines.push(''); lines.push(`**IF** ${next_trigger}`); }
  if (key_lesson)   { lines.push(''); lines.push(`**LESSON** ${key_lesson}`); }

  return lines.join('\n');
}

// ── CommentaryCard ─────────────────────────────────────────────────────────

interface AnnotationState {
  drawnSlots:          Set<number>;
  pendingSlots:        Set<number>;
  autoDraw:            boolean;
  isAnnotationStale:   boolean;
  onToggle:            (idx: number, lvl: KeyLevel) => void;
  onDrawAll:           () => void;
  onClearAll:          () => void;
  onToggleAutoDraw:    (checked: boolean) => void;
}

interface TradePlanCtrl {
  tpDrawn:   boolean;
  tpPending: boolean;
  onDrawTP:  () => void;
  onClearTP: () => void;
}

interface AlertCtrl {
  alertedPrices:    Set<number>;
  pendingAlertPrices: Set<number>;
  alertErrorPrices:   Map<number, string>;
  onAlertToggle:    (slotIndex: number, price: number, label: string) => void;
}

function hptBiasColor(bias: HighestProbabilityTrade['bias']): string {
  if (bias === 'long')  return 'var(--accent)';
  if (bias === 'short') return 'var(--bearish)';
  return 'var(--text-secondary)';
}

/** A chart-marking error code turned into something Jim can act on. */
function markFailure(code: string | undefined): string {
  switch (code) {
    case 'TVCM-CHART-NO-BARS':  return 'No candles are attached to this card yet.';
    case 'TVCM-CHART-NO-CHART': return 'No chart is open in TradingView.';
    default:                    return 'Could not draw on the chart.';
  }
}

function patternSignalStyle(signal: CandlestickPattern['signal']): { label: string; color: string } {
  switch (signal) {
    case 'bullish':  return { label: '▲ Bullish', color: 'var(--accent)' };
    case 'bearish':  return { label: '▼ Bearish', color: 'var(--bearish)' };
    default:         return { label: '◆ Neutral', color: '#f59e0b' };
  }
}

const CommentaryCard: React.FC<{
  commentary:   CommentaryResult;
  currentPrice: number;
  annotation:   AnnotationState;
  tradePlanCtrl: TradePlanCtrl;
  alertCtrl:    AlertCtrl;
  /** How often TVCM's own rules saw each pattern, for the library view (TVCM-55). */
  patternCounts?: Record<string, number>;
  /** The chart's timeframe, so a pattern card can say where to find its candles. */
  timeframe?: string | null;
  /** Identifies this analysis, so a tripped section clears when the next one lands. */
  resetKey?: unknown;
  /**
   * GYM-PANEL-SHELL: which group of sections to render. 'all' is the classic panel and is
   * the default, so nothing changes for a caller that does not pass it. Sections are
   * HIDDEN, never removed — every line of logic below still runs.
   */
  group?: string | null;
}> = ({ commentary, currentPrice, annotation, tradePlanCtrl, alertCtrl, patternCounts, timeframe, resetKey, group = 'all' }) => {
  /** Whether one old section renders right now, by the rules in gym-panel-shell. */
  const shows = (section: string) => shellView.showsSection(group, section);
  const [detailsOpen, setDetailsOpen] = React.useState(false);
  /** Which pattern card is expanded, by index. Null when all are collapsed. */
  const [openPattern, setOpenPattern] = React.useState<number | null>(null);
  const [libraryOpen, setLibraryOpen] = React.useState(false);
  /** Which pattern card is boxed on Jim's chart, by index. At most one, ever (TVCM-57). */
  const [markedPattern, setMarkedPattern] = React.useState<number | null>(null);
  const [markPending, setMarkPending]     = React.useState(false);
  const [markError, setMarkError]         = React.useState<string | null>(null);

  // TVCM-58: a new analysis no longer wipes the box. Jim asked for it to STAY until he
  // clears it or shows another, because it vanishing under him mid-study was the point of
  // drawing it. The card indexes belong to the old cards though, so nothing is shown as
  // marked any more — the box is simply replaced by the next Show.
  React.useEffect(() => {
    setMarkedPattern(null);
    setMarkError(null);
  }, [commentary]);

  // TVCM-64: Jim changed the chart's timeframe or symbol, so the main process took the
  // box off — it bounded candle times that no longer exist. The button has to stop
  // saying "Clear from chart" about a box that is already gone.
  // Guarded for the same reason as the panel's: a hot-reloaded renderer can be newer
  // than the preload it is talking to, and a missing bridge must not break the card.
  React.useEffect(() => {
    if (typeof window.api.onChartChanged !== 'function') return;
    return window.api.onChartChanged(() => {
      setMarkedPattern(null);
      setMarkError(null);
    });
  }, []);

  /** Box this card's candles, or take the box away when it is already this card's. */
  const toggleMark = React.useCallback(async (index: number, pattern: CandlestickPattern) => {
    const want = nextMarkState(markedPattern, index);
    setMarkPending(true);
    setMarkError(null);
    try {
      const res = want === null
        ? await window.api.clearPatternOnChart()
        : await window.api.markPatternOnChart({ pattern });
      if (res && res.ok) {
        setMarkedPattern(want);
      } else {
        setMarkError(markFailure(res?.error));
      }
    } catch {
      setMarkError('Could not reach TradingView.');
    } finally {
      setMarkPending(false);
    }
  }, [markedPattern]);

  const {
    headline, objective, steps_what_happened,
    setup_verdict, what_now, what_not,
    next_trigger, key_lesson, bottom_line,
    trade_plan, key_levels_to_watch,
    structure_read, highest_probability_trade,
    candlestick_patterns,
  } = commentary;

  const showTradePlan = trade_plan !== null && trade_plan !== undefined && trade_plan.direction !== 'none';
  const tradeBorderColor = trade_plan?.direction === 'long' ? 'var(--accent)' : 'var(--bearish)';

  // TVCM-60: these used to null-check only, so a trade plan written in prose threw on
  // .toFixed and froze the whole card. They now type-check and, when the model wrote
  // words instead of a number, show the words.
  const formatPrice = (n: unknown) => safePrice(n, { maxLength: 28 });
  const formatRR    = (n: unknown) => safeRR(n, { maxLength: 28 });

  const objectiveBullets = splitBullets(objective);
  const hasLevels = key_levels_to_watch && key_levels_to_watch.length > 0;
  const hasPatterns = candlestick_patterns && candlestick_patterns.length > 0;

  if (libraryOpen) {
    return (
      <div className="commentary-card">
        <PatternLibraryView counts={patternCounts ?? {}} onClose={() => setLibraryOpen(false)} />
      </div>
    );
  }

  return (
    <div className="commentary-card">

      {shows('verdict') && (<>
      {/* Section A — Verdict + Headline */}
      <div className="commentary-section">
        <span
          className="verdict-badge"
          style={{ backgroundColor: verdictColor(setup_verdict) }}
        >
          {VERDICT_LABEL[setup_verdict]}
        </span>
        <p style={{ marginTop: 6, fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.4 }}>
          {headline}
        </p>
      </div>

      </>)}
      {shows('patterns') && (<>
      {/* Section A1.5 — Candlestick Pattern Card */}
      <ErrorBoundary section="patterns" resetKeys={[resetKey]}>
      {hasPatterns && (
        <div className="commentary-section">
          <div className="section-label">Patterns</div>
          <div className="pattern-list">
            {candlestick_patterns!.map((p, i) => {
              const sig = patternSignalStyle(p.signal);
              const open = openPattern === i;
              const v = p.view;
              return (
                <div key={i} className={`pattern-card${open ? ' open' : ''}`} style={{ borderLeftColor: sig.color }}>
                  {/* Clicking expands. It costs nothing: the candles are already here and
                      the verdict was computed in the main process (TVCM-55). */}
                  <div className="pattern-card-header clickable"
                       role="button" tabIndex={0} aria-expanded={open}
                       title={open ? 'Hide the candles' : 'Show the candles behind this pattern'}
                       onClick={() => setOpenPattern(open ? null : i)}
                       onKeyDown={(e) => {
                         if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenPattern(open ? null : i); }
                       }}>
                    <span className="pattern-caret">{open ? '▾' : '▸'}</span>
                    <span className="pattern-name">{p.name}</span>
                    <span className="pattern-badge" style={{ color: sig.color }}>{sig.label}</span>
                    {v && v.confirmed === false && (
                      <span className="pattern-flag" title={v.confirmText}>unconfirmed</span>
                    )}
                  </div>
                  <p className="pattern-meaning">{p.meaning}</p>
                  {/* Where to find it on the chart — on the collapsed face too. */}
                  <PatternWhere pattern={p} timeframe={timeframe ?? null} />
                  {open && (
                    <PatternDetail
                      pattern={p}
                      onSeeAll={() => setLibraryOpen(true)}
                      mark={{
                        marked:  markedPattern === i,
                        pending: markPending,
                        error:   markedPattern === i || markError ? markError : null,
                        toggle:  () => { void toggleMark(i, p); },
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      </ErrorBoundary>

      </>)}
      {shows('todaysPatterns') && (<>
      {/* Section A1.6 — Today's patterns, from TVCM's own rules (TVCM-58). No AI call. */}
      <ErrorBoundary section="today&apos;s patterns" resetKeys={[resetKey]}>
      <div className="commentary-section">
        <div className="section-label">Today&apos;s patterns</div>
        <SessionPatternsPanel timeframe={timeframe ?? null} />
      </div>
      </ErrorBoundary>

      </>)}
      {shows('bestSetup') && (<>
      {/* Section B2 — Best Setup (HPT) — moved before levels */}
      <ErrorBoundary section="best setup" resetKeys={[resetKey]}>
      {highest_probability_trade && (
        <div className="commentary-section">
          <div className="hpt-card" style={{ borderLeftColor: hptBiasColor(highest_probability_trade.bias) }}>
            <div className="hpt-header">
              <div className="section-label" style={{ margin: 0 }}>Best Setup</div>
              <span className="verdict-badge" style={{ backgroundColor: hptBiasColor(highest_probability_trade.bias) }}>
                {highest_probability_trade.bias.toUpperCase()}
              </span>
            </div>
            <p className="hpt-setup">{highest_probability_trade.setup}</p>
            <div className="hpt-details">
              <div className="hpt-detail-item">
                <span className="hpt-detail-label">Entry</span>
                <span className="hpt-detail-value">{highest_probability_trade.entry_zone}</span>
              </div>
              <div className="hpt-detail-item">
                <span className="hpt-detail-label">Stop</span>
                <span className="hpt-detail-value">{highest_probability_trade.stop}</span>
              </div>
              <div className="hpt-detail-item">
                <span className="hpt-detail-label">Targets</span>
                <span className="hpt-detail-value">{highest_probability_trade.targets}</span>
              </div>
            </div>
            {highest_probability_trade.condition && (
              <div className="callout-box callout-amber" style={{ marginTop: 8 }}>
                <span className="callout-prefix">IF</span>
                <span>{highest_probability_trade.condition}</span>
              </div>
            )}
            <div className="hpt-bracket-row">
              {tradePlanCtrl.tpDrawn ? (
                <button
                  className="annotate-btn annotate-btn-clear"
                  onClick={tradePlanCtrl.onClearTP}
                  disabled={tradePlanCtrl.tpPending}
                  title="Remove bracket from chart"
                >
                  Clear Bracket
                </button>
              ) : (
                <button
                  className="annotate-btn"
                  onClick={tradePlanCtrl.onDrawTP}
                  disabled={tradePlanCtrl.tpPending}
                  title="Draw entry/stop/target bracket on chart"
                >
                  Draw on Chart
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      </ErrorBoundary>

      </>)}
      {shows('levels') && (<>
      {/* Section B — Watch These Levels (renamed from Key Levels) */}
      <ErrorBoundary section="levels" resetKeys={[resetKey]}>
      {hasLevels && (
        <div className="commentary-section">
          <div className="level-section-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span className="section-label" style={{ margin: 0 }}>Watch These Levels</span>
              {annotation.isAnnotationStale && <span className="stale-badge">Stale</span>}
            </div>
            <div className="level-toolbar">
              <label className="auto-draw-switch" title="Auto-draw levels on every refresh">
                <input
                  type="checkbox"
                  checked={annotation.autoDraw}
                  onChange={e => annotation.onToggleAutoDraw(e.target.checked)}
                />
                <span className="switch-track" />
                <span className="switch-label">Auto</span>
              </label>
              <button
                className="annotate-btn"
                onClick={annotation.onDrawAll}
                title="Draw all levels on chart"
              >
                Draw All
              </button>
              <button
                className="annotate-btn annotate-btn-clear"
                onClick={annotation.onClearAll}
                title="Remove all chart annotations"
              >
                Clear All
              </button>
            </div>
          </div>
          <div className="level-list">
            {key_levels_to_watch!.map((lvl, i) => {
              const { primary, secondary } = levelColors(lvl, currentPrice);
              const isDrawn   = annotation.drawnSlots.has(i);
              const isPending = annotation.pendingSlots.has(i);
              const isSecondary = lvl.priority === 'secondary';
              const isBellPending = alertCtrl.pendingAlertPrices.has(lvl.price);
              const isBellActive  = alertCtrl.alertedPrices.has(lvl.price);
              const bellError     = alertCtrl.alertErrorPrices.get(lvl.price);
              return (
                <div
                  key={i}
                  className={`level-card${isSecondary ? ' level-card-secondary' : ''}`}
                  style={{ borderLeftColor: primary }}
                >
                  <button
                    className={`eye-btn${isDrawn ? ' eye-on' : ''}${isPending ? ' eye-pending' : ''}`}
                    onClick={() => annotation.onToggle(i, lvl)}
                    disabled={isPending}
                    aria-label={isDrawn ? 'Hide level on chart' : 'Draw level on chart'}
                    style={{ color: isDrawn ? primary : 'var(--text-secondary)' }}
                  >
                    {isDrawn ? <EyeOnIcon /> : <EyeOffIcon />}
                  </button>
                  <span className="level-price" style={{ color: primary }}>{formatLevelPrice(lvl.price)}</span>
                  <span
                    className="level-label"
                    style={{
                      color:   isBellActive ? 'var(--accent)' : bellError ? 'var(--bearish)' : secondary,
                      cursor:  isBellPending ? 'default' : 'pointer',
                      opacity: isBellPending ? 0.5 : 1,
                    }}
                    onClick={() => !isBellPending && alertCtrl.onAlertToggle(i, lvl.price, lvl.label)}
                    title={
                      bellError    ? `Alert failed: ${bellError} — click to retry` :
                      isBellActive ? 'Alert armed — click to disarm' :
                      isBellPending ? 'Setting alert…' :
                                     'Click to arm a price-crossing alert'
                    }
                  >
                    {lvl.label}
                    {isBellActive  && <span className="alert-badge">🔔</span>}
                    {isBellPending && <span className="alert-badge alert-badge-pending">…</span>}
                    {bellError     && <span className="alert-badge alert-badge-error">!</span>}
                  </span>
                  <span className="level-action">{lvl.action}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      </ErrorBoundary>

      </>)}
      {shows('tradePlan') && (<>
      {/* Section C — Trade Plan */}
      <ErrorBoundary section="trade plan" resetKeys={[resetKey]}>
      {showTradePlan && trade_plan && (
        <div className="commentary-section">
          <div
            className="trade-plan-card"
            style={{ borderLeftColor: tradeBorderColor }}
          >
            <div className="price-row">
              <div className="price-item">
                <span className="price-item-label">Entry</span>
                <span className="price-item-value">{formatPrice(trade_plan.entry ?? trade_plan.entry_text)}</span>
              </div>
              <div className="price-item">
                <span className="price-item-label">Stop</span>
                <span className="price-item-value">{formatPrice(trade_plan.stop ?? trade_plan.stop_text)}</span>
              </div>
              <div className="price-item">
                <span className="price-item-label">Target</span>
                <span className="price-item-value">{formatPrice(trade_plan.target ?? trade_plan.target_text)}</span>
              </div>
              <div className="price-item">
                <span className="price-item-label">R:R</span>
                <span className="price-item-value">{formatRR(trade_plan.rr ?? trade_plan.rr_text)}</span>
              </div>
            </div>
            <div style={{ marginBottom: 6 }}>
              <span
                className="verdict-badge"
                style={{
                  backgroundColor:
                    trade_plan.confidence === 'high' ? 'var(--accent)'
                    : trade_plan.confidence === 'medium' ? '#f59e0b'
                    : 'var(--text-secondary)',
                }}
              >
                {trade_plan.confidence.toUpperCase()}
              </span>
            </div>
            {trade_plan.rationale && (
              <p style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.4 }}>
                {trade_plan.rationale}
              </p>
            )}
          </div>
        </div>
      )}
      </ErrorBoundary>

      </>)}
      {shows('whatNow') && (<>
      {/* Section F — What Now / What Not */}
      <div className="commentary-section">
        <div className="what-row">
          <span className="what-prefix">NOW</span>
          <span style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.4 }}>{what_now}</span>
        </div>
        <div className="what-row">
          <span className="what-prefix">NOT</span>
          <span style={{ fontSize: 12, color: 'var(--bearish)', opacity: 0.85, lineHeight: 1.4 }}>{what_not}</span>
        </div>
      </div>

      {/* Details toggle — collapses What Happened, Structure Read, Chart State */}
      <div
        className="details-toggle"
        onClick={() => setDetailsOpen(v => !v)}
        role="button"
        aria-expanded={detailsOpen}
      >
        <span className="section-label" style={{ margin: 0 }}>Details</span>
        <span className="details-chevron">{detailsOpen ? '▲' : '▼'}</span>
      </div>
      {detailsOpen && (
        <div className="details-body">
          {structure_read && (
            <div className="commentary-section">
              <div className="section-label">Structure</div>
              <p className="structure-read-text">{structure_read}</p>
            </div>
          )}
          {steps_what_happened.length > 0 && (
            <div className="commentary-section">
              <div className="section-label">What Happened</div>
              <ol style={{ paddingLeft: 18, margin: 0 }}>
                {steps_what_happened.map((step, i) => (
                  <li key={i} style={{ fontSize: 12, color: 'var(--text-primary)', marginBottom: 3, lineHeight: 1.45 }}>
                    {stripLeadingNumber(step)}
                  </li>
                ))}
              </ol>
            </div>
          )}
          <div className="commentary-section">
            <div className="section-label">Chart State</div>
            {objectiveBullets.length > 1 ? (
              <ul style={{ paddingLeft: 16, margin: 0 }}>
                {objectiveBullets.map((b, i) => (
                  <li key={i} style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.5, marginBottom: 2 }}>
                    {b}
                  </li>
                ))}
              </ul>
            ) : (
              <p style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                {objective}
              </p>
            )}
          </div>
        </div>
      )}

      </>)}
      {shows('bottomLine') && (<>
      {/* Section G — Bottom line + callouts */}
      <div className="commentary-section" style={{ marginBottom: 0, marginTop: 8 }}>
        <p className="bottom-line">{bottom_line}</p>
        {next_trigger && (
          <div className="callout-box callout-amber">
            <span className="callout-prefix">IF</span>
            <span>{next_trigger}</span>
          </div>
        )}
        {key_lesson && (
          <div className="callout-box callout-accent">
            <span className="callout-prefix">LESSON</span>
            <em>{key_lesson}</em>
          </div>
        )}
      </div>

      </>)}
    </div>
  );
};

// ── Loading message mapper ─────────────────────────────────────────────────

function mapLoadingMessage(status: string): string {
  switch (status) {
    case 'capturing':                   return 'Connecting to TradingView...';
    case 'analyzing':                   return 'Analyzing with Claude...';
    case 'Connecting to TradingView...':
    case 'Reading chart data...':
    case 'Analyzing...':               return status;
    default:                           return status;
  }
}

// ── App ────────────────────────────────────────────────────────────────────

type UIStatus = 'idle' | 'loading' | 'complete' | 'error';

/**
 * The mode strip: what TVCM is doing right now, and when it last did it (TVCM-61).
 *
 * It is always visible in the analysis view, because a panel that is quiet because it is
 * off-hours looks exactly like a panel that is quiet because it is broken — which is how
 * TVCM-59 started. The switch is only offered where it would actually change something.
 */
const ModeStrip: React.FC<{
  mode: AiMode | null;
  onToggleOffHours: (on: boolean) => void;
  busy: boolean;
}> = ({ mode, onToggleOffHours, busy }) => {
  if (!mode) return null;
  return (
    <div className={`mode-strip mode-${mode.mode}`}>
      <span className="mode-headline">{mode.headline}</span>
      {mode.callsText && <span className="mode-calls" title="AI calls made today">{mode.callsText}</span>}
      <span className="mode-last">last {mode.lastAnalysisText}</span>
      {mode.canAutoOffHours && (
        <label className="mode-switch" title="Analyse every bar outside 7:30–4:30 as well">
          <input
            type="checkbox"
            checked={mode.autoOffHours}
            disabled={busy}
            onChange={(e) => onToggleOffHours(e.target.checked)}
          />
          Auto off-hours
        </label>
      )}
    </div>
  );
};

const App: React.FC = () => {
  const [view, setView]                     = useState<'analysis' | 'settings'>('analysis');
  /** AI chart analysis. Off since TVCM-44; the panel says so instead of showing nothing. */
  /** AI chart analysis at all. On by default since TVCM-46; the window bounds the cost. */
  const [aiEnabled, setAiEnabled]           = useState(true);
  /**
   * Whether the scheduler would analyse on its own right now, and the sentence to show
   * when it would not. Both come from the MAIN process: the rule is one CommonJS module,
   * which the renderer must never import — doing so blanked this panel with
   * "module is not defined" (TVCM-46).
   */
  const [autoWindowOpen, setAutoWindowOpen]         = useState(true);
  const [autoWindowSentence, setAutoWindowSentence] = useState('');
  /** Which mode TVCM is in, for the strip at the top of the panel (TVCM-61). */
  const [aiMode, setAiMode] = useState<AiMode | null>(null);
  const [offHoursBusy, setOffHoursBusy] = useState(false);
  const [uiStatus, setUiStatus]             = useState<UIStatus>('idle');
  const [loadingMessage, setLoadingMessage] = useState('');
  const [result, setResult]                 = useState<AnalysisResult | null>(null);
  const [errorMessage, setErrorMessage]     = useState('');
  const [nextTickMs, setNextTickMs]         = useState<number | null>(null);
  const [countdown, setCountdown]           = useState('');
  const [copied, setCopied]                 = useState(false);
  const [drawnSlots, setDrawnSlots]           = useState<Set<number>>(new Set());
  const [pendingSlots, setPendingSlots]       = useState<Set<number>>(new Set());
  const [annotateError, setAnnotateError]     = useState<string | null>(null);
  const [autoDraw, setAutoDraw]               = useState(false);
  const [persistLevels, setPersistLevels]     = useState(false);
  const [autoTrade, setAutoTrade]             = useState(false);
  const [autoTradeTestMode, setAutoTradeTestMode] = useState(false);
  const [autoTradeStopDollars, setAutoTradeStopDollars]     = useState(15.00);
  const [autoTradeTargetDollars, setAutoTradeTargetDollars] = useState(30.00);
  const [cooldownActive, setCooldownActive] = useState(false);
  const [atWindow, setAtWindow] = useState<{ inWindow: boolean; remainingSecs: number; opensInSecs: number } | null>(null);
  const [isAnnotationStale, setIsAnnotationStale] = useState(false);
  const [tpDrawn, setTpDrawn]                 = useState(false);
  const [tpPending, setTpPending]             = useState(false);
  // Kept only for accountType, which drives the live-money safety banner. P&L itself
  // lives in the Order History & P&L window now.
  const [pnlSnap, setPnlSnap]                 = useState<PnlSnapshot | null>(null);
  /** GYM-PANEL-SHELL: the old layout, as a safety net. Off unless Jim turns it on. */
  const [classicPanel, setClassicPanel]       = useState(shellView.CLASSIC_DEFAULT);
  /** Which detail button is open. Remembered for the session, closed on each launch. */
  const [openGroup, setOpenGroup]             = useState<string | null>(null);
  /** GYM-PANEL-SHELL: the session the tray shows — the only source of today's net. */
  const [sessionState, setSessionState]       = useState<OrderImportState | null>(null);
  /** GYM-COACH-CARD: the costliest habit of the period, re-read when a trade closes. */
  const [coach, setCoach]                     = useState<coachView.CoachCard | null>(null);
  /** GYM-SHELL-COUNT: the record's trade count for the day the line is showing. */
  const [dayCount, setDayCount]               = useState<{ sessionDate: string | null; trades: number | null } | null>(null);
  const countdownRef                          = useRef<ReturnType<typeof setInterval> | null>(null);
  const copiedTimerRef                        = useRef<ReturnType<typeof setTimeout> | null>(null);
  const annotateErrTimerRef                   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoDrawRef                           = useRef(false);
  const persistLevelsRef                      = useRef(false);
  const drawnSlotsRef                         = useRef<Set<number>>(new Set());
  const [alertedPrices, setAlertedPrices]           = useState<Set<number>>(new Set());
  const [pendingAlertPrices, setPendingAlertPrices] = useState<Set<number>>(new Set());
  const [alertErrorPrices, setAlertErrorPrices]     = useState<Map<number, string>>(new Map());
  const prevSymbolRef                               = useRef<string | null>(null);
  const [tradeToast, setTradeToast]                 = useState<{ msg: string; ok: boolean } | null>(null);
  const tradeToastTimerRef                          = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Most recent auto-trade decision — including the ones that declined to trade.
  const [autoTradeStatus, setAutoTradeStatus]       = useState<AutoTradeStatus | null>(null);

  // Load persisted settings on mount
  useEffect(() => {
    window.api.getSettings().then(s => {
      setAutoDraw(s.autoDraw);
      autoDrawRef.current = s.autoDraw;
      setPersistLevels(s.persistLevels);
      persistLevelsRef.current = s.persistLevels;
      setAutoTrade(s.autoTrade);
      setClassicPanel(s.classicPanel === true);
      setAutoTradeTestMode(s.autoTradeTestMode);
      setAutoTradeStopDollars(s.autoTradeStopDollars ?? 15);
      setAutoTradeTargetDollars(s.autoTradeTargetDollars ?? 30);
      setAiEnabled(s.aiAnalysisEnabled !== false);
    }).catch(() => {/* ignore */});
  }, []);

  // The window opens and closes while the panel is sitting there, so it is re-read on a
  // minute timer rather than only on mount.
  useEffect(() => {
    let alive = true;
    const read = () => window.api.getAiWindowStatus().then(w => {
      if (!alive) return;
      setAutoWindowOpen(w.autoOpen);
      setAutoWindowSentence(w.sentence);
      setAiEnabled(w.enabled);
      if (w.mode) setAiMode(w.mode);
    }).catch(() => {});
    read();
    // The main process pushes the mode when it changes by itself — the window closing,
    // the market shutting, the off-hours switch expiring — so the strip is not waiting
    // on its own poll to notice (TVCM-61).
    const unsub = window.api.onAiModeChange((m) => { if (alive) setAiMode(m); });
    // Every 20s rather than every minute: the strip carries "last analysed", and a strip
    // that is itself a minute stale is the thing this feature exists to prevent.
    const t = setInterval(read, 20_000);
    return () => { alive = false; clearInterval(t); unsub(); };
  }, []);

  // Poll cooldown status every 5 s so the Del CD button colour stays current
  useEffect(() => {
    const check = () => window.api.getCooldownStatus().then(s => setCooldownActive(s.active)).catch(() => {});
    check();
    const id = setInterval(check, 5000);
    return () => clearInterval(id);
  }, []);

  // 1-second AT window countdown — only runs when autoTrade is on
  useEffect(() => {
    if (!autoTrade) { setAtWindow(null); return; }
    const tick = () => window.api.getTradeWindowStatus().then(setAtWindow).catch(() => {});
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [autoTrade]);

  // Keep refs in sync so stale closures (onAnalysis) see current values
  useEffect(() => { autoDrawRef.current = autoDraw; }, [autoDraw]);
  useEffect(() => { persistLevelsRef.current = persistLevels; }, [persistLevels]);
  useEffect(() => { drawnSlotsRef.current = drawnSlots; }, [drawnSlots]);

  // Returns true when the result has enough data to draw a trade plan bracket
  const hasBracketData = useCallback((r: AnalysisResult): boolean => {
    const tp  = r.commentary.trade_plan;
    const hpt = r.commentary.highest_probability_trade;
    if (tp && tp.entry != null && tp.stop != null && tp.target != null) return true;
    if (hpt) {
      return (
        parsePrice(hpt.entry_zone) != null &&
        parsePrice(hpt.stop)       != null &&
        parsePrice(hpt.targets)    != null
      );
    }
    return false;
  }, []);

  // Derive drawn slot set for a pushed result given current autoDraw state
  const drawnSlotsForResult = useCallback((pushed: AnalysisResult, ad: boolean): Set<number> => {
    if (!ad) return new Set();
    const count = pushed.commentary.key_levels_to_watch?.length ?? 0;
    return new Set(Array.from({ length: Math.min(count, 8) }, (_, i) => i));
  }, []);

  // Subscribe to IPC events
  /**
   * GYM-COACH-CARD: picks the period, reads that period's habits, and takes the costliest
   * trade behind the worst one. The wording is all in gym-coach-card.mjs; this only fetches.
   */
  const loadCoach = React.useCallback(async () => {
    try {
      const basis = await window.api.getCoachBasis();
      const period = coachView.periodFor(basis);
      if (!period) { setCoach(coachView.coachCard({ habits: null, period: null })); return; }
      const habits = await window.api.getHabits(period.from, period.to);
      const worst = (habits.rows ?? []).filter(r => r.cost > 0)
        .sort((a, b) => b.cost - a.cost)[0] ?? null;
      const behind = worst
        ? await window.api.getHabitTrades(worst.flag, period.from, period.to)
        : [];
      setCoach(coachView.coachCard({ habits, period, worstTrade: behind[0] ?? null }));
    } catch { /* the coach card is a nicety; it must never blank the panel */ }
  }, []);
  /** GYM-SHELL-COUNT: how many trades the record holds for the day on screen. */
  const loadDayCount = React.useCallback(async (sessionDate: string | null) => {
    if (!sessionDate) { setDayCount(null); return; }
    try { setDayCount(await window.api.getDayTrades(sessionDate)); }
    catch { setDayCount(null); }   // a count we could not read is not a zero
  }, []);

  useEffect(() => {
    const unsubStatus = window.api.onStatus((status, message) => {
      setLoadingMessage(mapLoadingMessage(status));
      // A scheduled bar-close failure arrives here, not through the manual
      // refresh path. Show its message instead of only turning the dot red.
      if (status === 'error') {
        setErrorMessage(message && message.trim() ? message : 'Background analysis failed');
        setUiStatus('error');
      }
    });

    const unsubAnalysis = window.api.onAnalysis((pushed) => {
      if (!pushed || typeof pushed !== 'object' || !('commentary' in pushed)) return;
      if (pushed.symbol !== prevSymbolRef.current) {
        setAlertedPrices(new Set());
        setAlertErrorPrices(new Map());
        prevSymbolRef.current = pushed.symbol;
      }
      setResult(pushed);
      setUiStatus('complete');
      // Manual replay stepping outran the analysis — bars went by uncounted.
      if (pushed.pacingWarning) showTradeToast(pushed.pacingWarning, false);
      if (pushed.barCloseMs > Date.now()) setNextTickMs(pushed.barCloseMs);

      const ad = autoDrawRef.current;
      const pl = persistLevelsRef.current;
      if (ad) {
        // autoDraw wins — overwrite chart with current levels
        setDrawnSlots(drawnSlotsForResult(pushed, true));
        setIsAnnotationStale(false);
        setTpDrawn(hasBracketData(pushed));
      } else if (pl) {
        // persist ON: keep existing eye state; mark stale if any levels are drawn
        if (drawnSlotsRef.current.size > 0) setIsAnnotationStale(true);
      } else {
        // default: reset eye icons on each new analysis
        setDrawnSlots(new Set());
        setIsAnnotationStale(false);
      }
      setPendingSlots(new Set());
    });

    const unsubNextTick = window.api.onNextTick((_nextMs) => { /* barCloseMs drives countdown */ });

    const unsubAcct = window.api.onPnlUpdate((snap) => { setPnlSnap(snap); });
    // GYM-COACH-CARD: a trade closing pushes a new session, which is exactly when the
    // costliest habit of the period can have changed. Read once on open, then on each push.
    const unsubSession = window.api.onSessionUpdate((state) => {
      setSessionState(state);
      void loadCoach();
      // A trade closing changes the count for the day being shown, and nothing else does.
      void loadDayCount(state?.session?.sessionDate ?? null);
    });
    void loadCoach();

    const unsubAutoTrade = window.api.onAutoTradeStatus((status) => { setAutoTradeStatus(status); });

    // accountType only; the P&L numbers live in the Order History & P&L window.
    window.api.getPnl().then(setPnlSnap).catch(() => {});
    window.api.getSettings().then(s => {
    }).catch(() => {});

    return () => {
      unsubStatus();
      unsubAnalysis();
      unsubNextTick();
      unsubAcct(); unsubSession();
      unsubAutoTrade();
    };
  }, []);

  // Countdown ticker
  useEffect(() => {
    if (countdownRef.current) { clearInterval(countdownRef.current); countdownRef.current = null; }
    if (nextTickMs === null) { setCountdown(''); return; }
    const tick = () => {
      const remaining = nextTickMs - Date.now();
      if (remaining <= 0) {
        setCountdown('');
        if (countdownRef.current) { clearInterval(countdownRef.current); countdownRef.current = null; }
      } else {
        setCountdown(formatCountdown(remaining));
      }
    };
    tick();
    countdownRef.current = setInterval(tick, 1000);
    return () => { if (countdownRef.current) clearInterval(countdownRef.current); };
  }, [nextTickMs]);

  // Re-sync settings when returning from settings panel
  useEffect(() => {
    if (view === 'analysis') {
      window.api.getSettings().then(s => {
        setAutoDraw(s.autoDraw);
        autoDrawRef.current = s.autoDraw;
        setPersistLevels(s.persistLevels);
        persistLevelsRef.current = s.persistLevels;
        if (!s.persistLevels) setIsAnnotationStale(false);
          setAutoTrade(s.autoTrade);
        setAutoTradeTestMode(s.autoTradeTestMode);
        setAutoTradeStopDollars(s.autoTradeStopDollars ?? 15);
        setAutoTradeTargetDollars(s.autoTradeTargetDollars ?? 30);
        setAiEnabled(s.aiAnalysisEnabled !== false);
        }).catch(() => {});
    }
  }, [view]);

  const fmtSecs = (s: number) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`
      : `${m}:${String(sec).padStart(2,'0')}`;
  };

  const showTradeToast = (msg: string, ok: boolean) => {
    setTradeToast({ msg, ok });
    if (tradeToastTimerRef.current) clearTimeout(tradeToastTimerRef.current);
    tradeToastTimerRef.current = setTimeout(() => {
      setTradeToast(null);
      tradeToastTimerRef.current = null;
    }, 5000);
  };

  const handleTestTrade = async (direction: 'long' | 'short') => {
    const price = result?.closedBarPrice;
    console.log('[test-trade] click:', direction, '| closedBarPrice:', price);
    if (!price) {
      console.warn('[test-trade] no price available — result state:', result);
      showTradeToast('No price available — run an analysis first', false);
      return;
    }
    // Convert dollar amounts to price offsets: MES tick value = $1.25, tick size = 0.25 pts
    const TICK_VALUE = 1.25;
    const TICK_SIZE  = 0.25;
    const stopOffset   = Math.round(autoTradeStopDollars   / TICK_VALUE) * TICK_SIZE;
    const targetOffset = Math.round(autoTradeTargetDollars / TICK_VALUE) * TICK_SIZE;
    const stop   = direction === 'long'
      ? Math.round((price - stopOffset)   * 4) / 4
      : Math.round((price + stopOffset)   * 4) / 4;
    const target = direction === 'long'
      ? Math.round((price + targetOffset) * 4) / 4
      : Math.round((price - targetOffset) * 4) / 4;
    console.log('[test-trade] computed — stop:', stop, 'target:', target, `(SL=$${autoTradeStopDollars} TP=$${autoTradeTargetDollars})`);
    try {
      const attempt = await window.api.testAutoTrade(direction, stop, target, price);
      console.log('[test-trade] outcome:', attempt.outcome, '|', attempt.reason);
      showTradeToast(`${direction} → ${attempt.outcome}: ${attempt.reason}`, attempt.outcome === 'submitted');
    } catch (err) {
      console.error('[test-trade] IPC error:', err);
      showTradeToast(`[auto-trade] IPC error: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  };

  const handleRefresh = async () => {
    setUiStatus('loading');
    setErrorMessage('');
    setLoadingMessage('Requesting analysis…');
    try {
      const analysisResult = await window.api.requestAnalysis();
      setResult(analysisResult);
      setUiStatus('complete');
      if (analysisResult.barCloseMs > Date.now()) setNextTickMs(analysisResult.barCloseMs);
      if (autoDraw) {
        setDrawnSlots(drawnSlotsForResult(analysisResult, true));
        setIsAnnotationStale(false);
        setTpDrawn(hasBracketData(analysisResult));
      } else if (persistLevels) {
        if (drawnSlots.size > 0) setIsAnnotationStale(true);
      } else {
        setDrawnSlots(new Set());
        setIsAnnotationStale(false);
      }
      setPendingSlots(new Set());
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unknown error');
      setUiStatus('error');
    }
  };

  const handleCopy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(formatAnalysis(result));
      setCopied(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => { setCopied(false); copiedTimerRef.current = null; }, 2000);
    } catch { /* clipboard unavailable */ }
  };

  const showAnnotateError = (msg: string) => {
    setAnnotateError(msg);
    if (annotateErrTimerRef.current) clearTimeout(annotateErrTimerRef.current);
    annotateErrTimerRef.current = setTimeout(() => {
      setAnnotateError(null);
      annotateErrTimerRef.current = null;
    }, 3000);
  };

  const handleToggle = async (idx: number, lvl: KeyLevel) => {
    if (pendingSlots.has(idx) || !result) return;
    const isDrawn = drawnSlots.has(idx);
    const kind    = levelKind(lvl, result.closedBarPrice);
    setPendingSlots(prev => new Set([...prev, idx]));
    try {
      const chartLabel = !isDrawn && alertedPrices.has(lvl.price) ? armedLabel(lvl.label) : lvl.label;
      await window.api.toggleLevel(idx + 1, lvl.price, kind, chartLabel, isDrawn ? 0 : 1, lvl.priority ?? 'primary');
      setDrawnSlots(prev => {
        const next = new Set(prev);
        if (isDrawn) next.delete(idx); else next.add(idx);
        return next;
      });
    } catch (err) {
      showAnnotateError(err instanceof Error ? err.message : 'Annotation failed');
    } finally {
      setPendingSlots(prev => { const next = new Set(prev); next.delete(idx); return next; });
    }
  };

  const handleDrawAll = async () => {
    if (!result?.commentary.key_levels_to_watch) return;
    const levels = result.commentary.key_levels_to_watch.slice(0, 8);
    const currentPrice = result.closedBarPrice;
    const annotations: LevelAnnotation[] = levels.map((lvl, i) => ({
      slotIndex: i + 1,
      price:     lvl.price,
      kind:      levelKind(lvl, currentPrice),
      label:     alertedPrices.has(lvl.price) ? armedLabel(lvl.label) : lvl.label,
      visible:   1,
      priority:  lvl.priority ?? 'primary',
    }));
    try {
      await window.api.drawAllLevels(annotations);
      setDrawnSlots(new Set(levels.map((_, i) => i)));
      setIsAnnotationStale(false);
    } catch (err) {
      showAnnotateError(err instanceof Error ? err.message : 'Draw failed');
    }
  };

  const handleClearAll = async () => {
    try {
      await window.api.clearAllLevels();
      setDrawnSlots(new Set());
      setIsAnnotationStale(false);
    } catch (err) {
      showAnnotateError(err instanceof Error ? err.message : 'Clear failed');
    }
  };

  const armedLabel = (base: string) => base.slice(0, 17).trimEnd() + ' 🔔';

  const updateChartLabel = (slotIndex: number, lvl: KeyLevel, armed: boolean) => {
    if (!result || !drawnSlots.has(slotIndex)) return;
    const kind       = levelKind(lvl, result.closedBarPrice);
    const chartLabel = armed ? armedLabel(lvl.label) : lvl.label;
    window.api.toggleLevel(slotIndex + 1, lvl.price, kind, chartLabel, 1, lvl.priority ?? 'primary')
      .catch(() => {});
  };

  const handleAlertToggle = async (slotIndex: number, price: number, label: string) => {
    const lvl = result?.commentary.key_levels_to_watch?.[slotIndex];
    if (alertedPrices.has(price)) {
      try { await window.api.removeAlert(price); } catch (_) {}
      setAlertedPrices(prev => { const s = new Set(prev); s.delete(price); return s; });
      if (lvl) updateChartLabel(slotIndex, lvl, false);
      return;
    }
    if (pendingAlertPrices.has(price)) return;
    setPendingAlertPrices(prev => { const s = new Set(prev); s.add(price); return s; });
    setAlertErrorPrices(prev => { const m = new Map(prev); m.delete(price); return m; });
    try {
      const res: AlertCreateResult = await window.api.createAlert({ price, label });
      if (res.ok) {
        setAlertedPrices(prev => { const s = new Set(prev); s.add(price); return s; });
        if (lvl) updateChartLabel(slotIndex, lvl, true);
      } else {
        setAlertErrorPrices(prev => { const m = new Map(prev); m.set(price, res.error); return m; });
      }
    } catch (err) {
      setAlertErrorPrices(prev => {
        const m = new Map(prev);
        m.set(price, err instanceof Error ? err.message : 'Unknown error');
        return m;
      });
    } finally {
      setPendingAlertPrices(prev => { const s = new Set(prev); s.delete(price); return s; });
    }
  };

  const handleDrawTP = async () => {
    if (!result) return;
    const tp  = result.commentary.trade_plan;
    const hpt = result.commentary.highest_probability_trade;

    let entry: number | null = null;
    let stop:  number | null = null;
    let target: number | null = null;

    // HPT has priority — it is the highest-confidence setup.
    if (hpt) {
      entry  = parsePrice(hpt.entry_zone);
      stop   = parsePrice(hpt.stop);
      target = parsePrice(hpt.targets);
    }
    // Fallback to trade_plan numeric values if HPT parse failed.
    if ((entry == null || stop == null || target == null) && tp && tp.entry != null && tp.stop != null && tp.target != null) {
      entry = tp.entry; stop = tp.stop; target = tp.target;
    }

    if (entry == null || stop == null || target == null) return;
    setTpPending(true);
    try {
      await window.api.writeTradePlan(entry, stop, target);
      setTpDrawn(true);
    } catch (err) {
      showAnnotateError(err instanceof Error ? err.message : 'Bracket draw failed');
    } finally {
      setTpPending(false);
    }
  };

  const handleClearTP = async () => {
    setTpPending(true);
    try {
      await window.api.clearTradePlan();
      setTpDrawn(false);
    } catch (err) {
      showAnnotateError(err instanceof Error ? err.message : 'Bracket clear failed');
    } finally {
      setTpPending(false);
    }
  };

  const handleToggleAutoDraw = async (checked: boolean) => {
    setAutoDraw(checked);
    autoDrawRef.current = checked;
    try {
      await window.api.updateSettings({ autoDraw: checked });
    } catch { /* ignore */ }
  };

  const dotClass = uiStatus === 'complete' ? 'status-dot active'
    : uiStatus === 'error' ? 'status-dot error'
    : 'status-dot';

  const renderBody = () => {
    if (view === 'settings') {
      return (
        <div className="result-body-wrap">
          <ErrorBoundary section="settings">
            <SettingsPanel />
          </ErrorBoundary>
        </div>
      );
    }
    // With AI switched off entirely there is no loading, no error and no card to report,
    // and the reason is the only useful thing on screen.
    if (!aiEnabled) {
      return (
        <div className="body">
          <p className="ai-off-title">AI analysis is off</p>
          <p className="ai-off-note">
            Chart commentary, auto-draw and the trade-plan bracket are all switched off, and
            nothing is being sent to an AI provider. Turn it back on in Settings.
          </p>
          <p className="ai-off-note dim">
            P&amp;L, the live feed, the menu bar and the Order History window are unaffected —
            they have never used AI.
          </p>
        </div>
      );
    }
    // AI is on, but nothing has been analysed yet and the scheduler will not do it on its
    // own right now. Say which hours it would, and what to press meanwhile (TVCM-46).
    if (!result && uiStatus !== 'loading' && uiStatus !== 'error' && !autoWindowOpen) {
      return (
        <div className="body">
          <p className="ai-off-title">{autoWindowSentence}</p>
          <p className="ai-off-note">
            Outside those hours TVCM does not analyse on its own, so nothing is sent to an
            AI provider on a timer. Refresh runs one analysis whenever you want it.
          </p>
        </div>
      );
    }
    if (uiStatus === 'loading') {
      return <div className="body"><p className="loading-text">{loadingMessage}</p></div>;
    }
    if (uiStatus === 'error') {
      return <div className="body"><p className="error-text">{errorMessage}</p></div>;
    }
    if (uiStatus === 'complete' && result) {
      return (
        <div className="result-body-wrap">
          <div className="result-body">
            {/* resetKeys: a NEW analysis clears a tripped boundary by itself. Without it
                one bad card froze this section for 43 analyses (TVCM-59). */}
            <ErrorBoundary section="analysis card" resetKeys={[result.closedBarTime]}>
            <CommentaryCard
              group={shellView.groupFor(classicPanel, openGroup)}
              commentary={result.commentary}
              currentPrice={result.closedBarPrice}
              patternCounts={result.patternCounts}
              timeframe={result.timeframe}
              resetKey={result.closedBarTime}
              annotation={{
                drawnSlots,
                pendingSlots,
                autoDraw,
                isAnnotationStale,
                onToggle:         handleToggle,
                onDrawAll:        handleDrawAll,
                onClearAll:       handleClearAll,
                onToggleAutoDraw: handleToggleAutoDraw,
              }}
              tradePlanCtrl={{
                tpDrawn,
                tpPending,
                onDrawTP:  handleDrawTP,
                onClearTP: handleClearTP,
              }}
              alertCtrl={{
                alertedPrices,
                pendingAlertPrices,
                alertErrorPrices,
                onAlertToggle: handleAlertToggle,
              }}
            />
            </ErrorBoundary>
          </div>
          <div className="scroll-fade" />
        </div>
      );
    }
    return <div className="body"><p className="placeholder-text">No analysis yet. Click refresh to capture.</p></div>;
  };

  /** Turn automatic off-hours analysis on or off, and show the new mode straight away. */
  const handleToggleOffHours = async (on: boolean) => {
    setOffHoursBusy(true);
    try {
      await window.api.updateSettings({ autoOffHours: on, autoOffHoursSetAt: on ? Date.now() : null });
      const w = await window.api.getAiWindowStatus();
      if (w.mode) setAiMode(w.mode);
    } catch { /* the strip will catch up on its next poll */ }
    finally { setOffHoursBusy(false); }
  };

  return (
    <div className="app">
      <header className="header">
        {/* Row 1: title + gear (or back arrow + Settings title when in settings view) */}
        {view === 'settings' ? (
          <div className="header-row1">
            <button
              className="icon-btn"
              aria-label="Back to analysis"
              title="Back"
              onClick={() => setView('analysis')}
            >
              <BackArrowIcon />
            </button>
            <h1 className="title">Settings</h1>
            <button
              className="icon-btn icon-btn-active"
              aria-label="Close settings"
              title="Close settings"
              onClick={() => setView('analysis')}
            >
              <GearIcon />
            </button>
          </div>
        ) : (
          <div className="header-row1">
            {classicPanel
              ? <h1 className="title">Trading Analyzer</h1>
              : (() => {
                  const h = shellView.headerOf(pnlSnap);
                  return (
                    <h1 className="title">
                      {h.title}
                      {h.badge && <span className={`shell-badge shell-badge-${h.badge.toLowerCase()}`}>{h.badge}</span>}
                    </h1>
                  );
                })()}
            <div className="header-actions">
              {autoTrade && autoTradeTestMode && result && (
                <>
                  <button
                    className="trade-btn trade-btn-long"
                    title={`Test Long: stop −$${autoTradeStopDollars} / target +$${autoTradeTargetDollars}`}
                    onClick={() => handleTestTrade('long')}
                  >
                    Long
                  </button>
                  <button
                    className="trade-btn trade-btn-short"
                    title={`Test Short: stop +$${autoTradeStopDollars} / target −$${autoTradeTargetDollars}`}
                    onClick={() => handleTestTrade('short')}
                  >
                    Short
                  </button>
                  <button
                    className={`trade-btn trade-btn-cd${cooldownActive ? ' trade-btn-cd-active' : ''}`}
                    title={cooldownActive ? 'Cooldown active — click to clear' : 'No active cooldown'}
                    onClick={async () => {
                      const r = await window.api.deleteCooldown();
                      setCooldownActive(false);
                      showTradeToast(r.deleted ? 'Cooldown cleared' : 'No cooldown file', r.deleted);
                    }}
                  >
                    Del CD
                  </button>
                </>
              )}
              {result && (
                <GDriveButton
                  onError={showAnnotateError}
                />
              )}
              <button
                className="icon-btn"
                aria-label="Settings"
                title="Settings"
                onClick={() => setView('settings')}
              >
                <GearIcon />
              </button>
            </div>
          </div>
        )}
        {/* Live-money safety: can this app place a real order right now? */}
        {(() => {
          const b = liveSafetyBanner({
            accountType: pnlSnap?.accountType ?? null,
            autoTrade,
            autoTradeTestMode,
          });
          return b ? <div className={`live-safety ${b.level}`}>{b.text}</div> : null;
        })()}
        {/* Row 2: only in analysis view */}
        {view === 'analysis' && (
          <div className="header-row2">
            <div className="header-row2-left">
              <span className={dotClass} aria-label={`Status: ${uiStatus}`} />
              {result && (
                <span className="header-symbol">
                  {result.symbol}
                  <span className="header-symbol-sep"> · {result.timeframe}m</span>
                </span>
              )}
            </div>
            {result && (
              <span className="header-price">
                <span className="header-price-at">@</span>{result.closedBarPrice}
              </span>
            )}
            {countdown
              ? <span className="countdown-chip"><span className="countdown-label">Next:</span><span className="countdown-value">{countdown}</span></span>
              : <span />
            }
            {autoTrade && atWindow && (
              atWindow.inWindow
                ? <span className="at-window-chip at-window-open" title="Auto-trade window open">
                    AT {atWindow.remainingSecs > 0 ? fmtSecs(atWindow.remainingSecs) : '24h'}
                  </span>
                : <span className="at-window-chip at-window-closed" title="Auto-trade window closed">AT closed</span>
            )}
          </div>
        )}
        {/* Row 3: why the last auto-trade decision went the way it did. Every
            guard used to fail silently to the console. */}
        {view === 'analysis' && autoTrade && autoTradeStatus && (
          <div
            className={`at-status at-status-${autoTradeStatus.outcome}`}
            title={`Auto-trade decision at ${new Date(autoTradeStatus.at).toLocaleTimeString()}`}
          >
            <span className="at-status-label">
              {autoTradeStatus.outcome === 'submitted'
                ? `Traded ${autoTradeStatus.direction ?? ''}`.trim()
                : autoTradeStatus.outcome === 'error' ? 'Failed' : 'No trade'}
            </span>
            <span className="at-status-reason">{autoTradeStatus.reason}</span>
          </div>
        )}
      </header>

      {/* TVCM-61: what TVCM is doing, always visible, never a guess. */}
      {view === 'analysis' && (
        <ModeStrip mode={aiMode} onToggleOffHours={handleToggleOffHours} busy={offHoursBusy} />
      )}

      {/* GYM-PANEL-SHELL: layout B — today's money, the coach, then detail behind buttons.
          Classic panel skips all of this and leaves the old layout exactly as it was. */}
      {view === 'analysis' && !classicPanel && (() => {
        const line = shellView.todayLine(pnlSnap, sessionState, dayCount);
        return (
          <>
            <div className={`shell-today shell-${line.tone}`}>
              {/* GYM-SHELL-COUNT: name the day when the figures are not today's. */}
              {line.day && <span className="shell-day">{line.day}:</span>}
              <span className="shell-net">{line.net}</span>
              <span className="shell-pos">{line.position}</span>
              <span className="shell-trades">{line.trades}</span>
            </div>
            <section className={`shell-coach shell-coach-${coach ? coach.tone : 'clear'}`}>
              <h2>{coach ? coach.heading : 'COACH'}</h2>
              <p className="shell-coach-lead">
                {coach ? coach.headline : 'Reading the record\u2026'}
              </p>
              {coach?.support && <p className="shell-coach-support">{coach.support}</p>}
              {coach?.button && coach.open && (
                <button className="shell-coach-button"
                        onClick={() => { void window.api.openPnlWindow(); }}>
                  {coach.button}
                </button>
              )}
            </section>
          </>
        );
      })()}

      {/* GYM-TAG-BUTTON: which setup is being traded, in one click. */}
      {view === 'analysis' && <SetupStrip />}

      {/* GYM-PANEL-SHELL: one button per group of the old sections. Nothing was deleted —
          each button reveals its sections in place, and a second click closes them. */}
      {view === 'analysis' && !classicPanel && (
        <nav className="shell-buttons">
          {shellView.BUTTONS.map(b => (
            <button
              key={b.key}
              className={`shell-button${openGroup === b.key ? ' active' : ''}`}
              aria-expanded={b.opens === 'section' ? openGroup === b.key : undefined}
              onClick={() => {
                if (b.opens === 'window') { void window.api.openPnlWindow(); return; }
                if (b.opens === 'view') { setView('settings'); return; }
                setOpenGroup(cur => shellView.nextOpen(cur, b.key));
              }}
            >{b.label}</button>
          ))}
        </nav>
      )}

      {renderBody()}

      {view === 'analysis' && (
        <footer className="footer">
          <div className="footer-row">
            {result && (
              <button
                className="copy-btn"
                onClick={handleCopy}
                title="Copy analysis to clipboard"
              >
                {copied ? 'Copied!' : 'Copy'}
              </button>
            )}
            <button
              className="refresh-btn"
              onClick={handleRefresh}
              disabled={uiStatus === 'loading' || !aiEnabled}
              title={aiEnabled ? 'Run one analysis now' : 'AI analysis is off'}
            >
              {!aiEnabled ? 'AI off' : uiStatus === 'loading' ? 'Loading...' : 'Refresh'}
            </button>
          </div>
        </footer>
      )}

      {annotateError && <div className="toast toast-error">{annotateError}</div>}
      {tradeToast && (
        <div className={`toast ${tradeToast.ok ? 'toast-trade-ok' : 'toast-error'}`}>
          {tradeToast.msg}
        </div>
      )}
    </div>
  );
};

export default App;
