import React from 'react';
import type { CandlestickPattern, OhlcBar, SessionPatternScan, SessionMarksResult } from '../shared/types';
import * as lib from '../shared/pattern-library.mjs';
import { canMark } from '../shared/chart-mark.mjs';

/**
 * The learning half of a pattern card: the real candles it is about, a checklist ticked
 * against those candles, the textbook shape beside them, and what it means.
 *
 * Nothing here calls an AI provider and nothing is drawn on TradingView's chart. The
 * candles arrive on the analysis result (`closedBars`), the verdict arrives on the card
 * (`view.confirmed`, from patterns.js in the main process), and the words come from
 * `pattern-library.mjs`. Clicking a card is free (TVCM-55).
 */

/** A candle drawn as SVG: one wick line and one body rect, scaled into `height`. */
function Candle({ bar, x, w, lo, hi, height, dim, highlight, label }: {
  bar: { open: number; high: number; low: number; close: number };
  x: number; w: number; lo: number; hi: number; height: number;
  dim?: boolean; highlight?: boolean; label?: string;
}) {
  const span = hi - lo || 1;
  const y = (v: number) => ((hi - v) / span) * height;
  const up = bar.close >= bar.open;
  const colour = up ? 'var(--accent)' : 'var(--bearish)';
  const bodyTop = y(Math.max(bar.open, bar.close));
  const bodyBot = y(Math.min(bar.open, bar.close));
  return (
    <g opacity={dim ? 0.28 : 1}>
      <line x1={x + w / 2} x2={x + w / 2} y1={y(bar.high)} y2={y(bar.low)} stroke={colour} strokeWidth={1} />
      <rect x={x} y={bodyTop} width={w} height={Math.max(1, bodyBot - bodyTop)} fill={colour} />
      {highlight && (
        <rect x={x - 2} y={y(bar.high) - 3} width={w + 4} height={y(bar.low) - y(bar.high) + 6}
              fill="none" stroke="var(--text-primary)" strokeWidth={1} strokeDasharray="2 2" rx={2} />
      )}
      {label && (
        <text x={x + w / 2} y={height + 11} textAnchor="middle" fontSize={9} fill="var(--text-primary)">{label}</text>
      )}
    </g>
  );
}

/** The real bars behind a pattern, with the pattern's own candles ringed and numbered. */
function RealChart({ bars, highlight }: { bars: OhlcBar[]; highlight: number[] }) {
  if (!bars || bars.length === 0) return <p className="pattern-note">No bars were available for this card.</p>;
  const H = 86, GAP = 3, W = 13;
  const width = bars.length * (W + GAP);
  const lo = Math.min(...bars.map(b => b.low));
  const hi = Math.max(...bars.map(b => b.high));
  const mark = new Set(highlight);
  const clock = (t: number) => new Date(t * 1000).toLocaleTimeString('en-US',
    { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
  return (
    <svg width={width} height={H + 16} className="pattern-chart" role="img"
         aria-label={`${bars.length} recent candles, ${highlight.length} highlighted`}>
      {bars.map((b, i) => (
        <g key={i}>
          <title>{`${clock(b.time)} CT  O ${b.open}  H ${b.high}  L ${b.low}  C ${b.close}`}</title>
          <Candle bar={b} x={i * (W + GAP)} w={W} lo={lo} hi={hi} height={H}
                  dim={mark.size > 0 && !mark.has(i)} highlight={mark.has(i)}
                  label={mark.has(i) ? String(highlight.indexOf(i) + 1) : undefined} />
        </g>
      ))}
    </svg>
  );
}

/** The textbook shape, on its own arbitrary scale — what the pattern looks like in a book. */
function IdealChart({ ideal }: { ideal: Array<{ open: number; high: number; low: number; close: number }> }) {
  const H = 86, GAP = 4, W = 13;
  const lo = Math.min(...ideal.map(c => c.low));
  const hi = Math.max(...ideal.map(c => c.high));
  return (
    <svg width={ideal.length * (W + GAP)} height={H + 16} className="pattern-chart" role="img" aria-label="the textbook shape">
      {ideal.map((c, i) => (
        <Candle key={i} bar={c} x={i * (W + GAP)} w={W} lo={lo} hi={hi} height={H} label={String(i + 1)} />
      ))}
    </svg>
  );
}

/**
 * Where to find the pattern on Jim's chart: its candle times, the timeframe and the
 * price range. Shown on the card's COLLAPSED face, so it is readable at a glance
 * (TVCM-56). It is deliberately plain text and not a chart write — see the report:
 * createMultipointShape registers a shape on TradingView Desktop 3.5.1 but does not
 * render it, so "Show on chart" is not shipped rather than shipped broken.
 */
export function PatternWhere({ pattern, timeframe }: {
  pattern: CandlestickPattern; timeframe: string | null;
}) {
  const bars = pattern.view?.bars;
  const where = bars && bars.length ? lib.patternWhere(bars as unknown[], timeframe) : null;
  if (!where) return null;
  return <div className="pattern-where" title="Find these candles on the chart">{where}</div>;
}

/** How a pattern card drives the box on Jim's TradingView chart. */
export interface MarkCtrl {
  /** True when THIS card is the one currently boxed on the chart. */
  marked:  boolean;
  /** Press: box this card's candles, or take the box away if it is already this card. */
  toggle:  () => void;
  /** Set while the chart is being written to, so the button cannot be double-pressed. */
  pending: boolean;
  /** What went wrong on the last press, in Jim's words. Null when it worked. */
  error:   string | null;
}

/** The expanded body of a pattern card: candles, checklist, diagram and plain English. */
export function PatternDetail({ pattern, onSeeAll, mark }: {
  pattern: CandlestickPattern; onSeeAll: () => void; mark?: MarkCtrl;
}) {
  const view = pattern.view;
  const entry = view ? lib.libraryEntry(view.tag) : null;
  const checks = view && entry ? lib.runChecklist(view.tag, view.bars as unknown[]) : [];

  return (
    <div className="pattern-detail">
      {view && (
        <div className={`pattern-confirm ${view.confirmed === true ? 'ok' : view.confirmed === false ? 'bad' : 'unsure'}`}>
          {view.confirmed === true ? '✓ ' : view.confirmed === false ? '✗ ' : '· '}{view.confirmText}
        </div>
      )}

      <div className="pattern-charts">
        <div>
          <div className="pattern-chart-label">These candles</div>
          <RealChart bars={view?.chart ?? []} highlight={view?.chartHighlight ?? []} />
        </div>
        {entry && (
          <div>
            <div className="pattern-chart-label">The textbook shape</div>
            <IdealChart ideal={entry.ideal} />
          </div>
        )}
      </div>

      {checks.length > 0 && (
        <>
          <div className="pattern-chart-label">How to spot it</div>
          <ul className="pattern-checklist">
            {checks.map((c, i) => (
              <li key={i} className={c.met ? 'met' : 'unmet'}>
                <span className="tick">{c.met ? '✓' : '✗'}</span>{c.label}
              </li>
            ))}
          </ul>
        </>
      )}

      {entry && (
        <div className="pattern-prose">
          <p><strong>What it usually means.</strong> {entry.usually}</p>
          <p><strong>What would cancel it.</strong> {entry.cancels}</p>
        </div>
      )}

      {mark && canMark(pattern) && (
        <div className="pattern-mark-row">
          <button
            className={`pattern-mark${mark.marked ? ' on' : ''}`}
            onClick={mark.toggle}
            disabled={mark.pending}
            title={mark.marked
              ? 'Take the box off the chart'
              : 'Draw a box around these candles on your TradingView chart'}>
            {mark.pending ? 'Working…' : mark.marked ? '✕ Clear from chart' : '▢ Show on chart'}
          </button>
          {mark.marked && !mark.error && (
            <span className="pattern-mark-note">
              Boxed on your chart. If TradingView is behind another window it appears when you switch to it.
            </span>
          )}
          {mark.error && <span className="pattern-mark-error">{mark.error}</span>}
        </div>
      )}

      <button className="pattern-link" onClick={onSeeAll}>See all patterns →</button>
    </div>
  );
}

/**
 * The "Candle patterns" view: every entry with its diagram, checklist and meaning, and
 * how often TVCM's own rules saw it in today's bars. Still no AI call — the counts come
 * from running patterns.js over the bars the panel already has.
 */
export function PatternLibraryView({ counts, onClose }: {
  counts: Record<string, number>; onClose: () => void;
}) {
  const all = lib.allPatterns();
  return (
    <div className="pattern-library">
      <div className="pattern-library-head">
        <div className="section-label" style={{ margin: 0 }}>Candle patterns</div>
        <button className="pattern-link" onClick={onClose}>← Back</button>
      </div>
      <p className="pattern-note">
        Every pattern TVCM can recognise. The count is how many times its own rules saw
        that shape in the bars on screen — not an opinion, just the tally.
      </p>
      {all.map((p) => (
        <div key={p.tag} className={`pattern-lib-row ${p.signal}`}>
          <div className="pattern-lib-diagram"><IdealChart ideal={p.ideal} /></div>
          <div className="pattern-lib-body">
            <div className="pattern-card-header">
              <span className="pattern-name">{p.title}</span>
              <span className="pattern-badge">{p.signal}</span>
              <span className="pattern-count" title="times seen in the bars on screen">
                seen {counts[p.tag] ?? 0}×
              </span>
            </div>
            <p className="pattern-meaning">{p.meaning}</p>
            <ul className="pattern-checklist plain">
              {p.checklist.map((c, i) => <li key={i}>{c.label}</li>)}
            </ul>
            <p className="pattern-prose-sm"><strong>Usually.</strong> {p.usually}</p>
            <p className="pattern-prose-sm"><strong>Cancelled by.</strong> {p.cancels}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * "Today's patterns" — every pattern TVCM's own rules found in the session, on the chart
 * and in a plain-English summary (TVCM-58).
 *
 * No AI call is made here: the scan is patterns.js over the bars TradingView already
 * holds, which is what makes showing a whole day's worth affordable. Jim's real session
 * produced 309 hits in 396 bars, so the filter and the cap are not decoration — without
 * them the chart is unreadable.
 */
export function SessionPatternsPanel({ timeframe }: { timeframe?: string | null }) {
  const [scan, setScan]       = React.useState<SessionPatternScan | null>(null);
  const [shown, setShown]     = React.useState(false);
  const [busy, setBusy]       = React.useState(false);
  const [error, setError]     = React.useState<string | null>(null);
  const [result, setResult]   = React.useState<SessionMarksResult | null>(null);
  const [tags, setTags]       = React.useState<string[]>([]);
  const [bull, setBull]       = React.useState(true);
  const [bear, setBear]       = React.useState(true);
  /** TVCM-63: spell the names out on the chart instead of abbreviating them. */
  const [fullNames, setFullNames] = React.useState(false);

  // Read the stored preference once, so the checkbox matches what the chart will do.
  React.useEffect(() => {
    void window.api.getSettings()
      .then(s => setFullNames(s.patternFullNames === true))
      .catch(() => { /* the default is off */ });
  }, []);

  /** Which directions the toggles currently allow. Both off means show nothing. */
  const signals = React.useMemo(() => {
    const out: Array<'bullish' | 'bearish' | 'neutral'> = [];
    if (bull) out.push('bullish');
    if (bear) out.push('bearish');
    return out;
  }, [bull, bear]);

  const refresh = React.useCallback(async (draw: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (draw) {
        const res = await window.api.showSessionMarks({ tags, signals });
        setResult(res);
        if (res.scan) setScan(res.scan);
        if (!res.ok) setError(res.error ?? 'Could not draw on the chart.');
      } else {
        const s = await window.api.scanSessionPatterns();
        setScan(s);
        if (!s.ok) setError(s.error ?? 'Could not read the chart.');
      }
    } catch {
      setError('Could not reach TradingView.');
    } finally {
      setBusy(false);
    }
  }, [tags, signals]);

  // Read the session once so the filter can show real names and counts before anything
  // is drawn. It costs a chart read, not an AI call.
  React.useEffect(() => { void refresh(false); /* eslint-disable-next-line */ }, []);

  // While the marks are up, new bars keep closing. Redraw on a timer: the draw is a DIFF,
  // so the marks already correct are left alone and the chart does not flash.
  React.useEffect(() => {
    if (!shown) return;
    const id = window.setInterval(() => { void refresh(true); }, 45000);
    return () => window.clearInterval(id);
  }, [shown, refresh]);

  // Changing the filter while the marks are up applies straight away.
  React.useEffect(() => {
    if (shown) void refresh(true);
    /* eslint-disable-next-line */
  }, [tags, bull, bear]);

  // TVCM-64: Jim changed the chart's timeframe or symbol. The main process has already
  // swept TVCM's own marks — they were pinned to bar times that no longer land on a
  // candle — so this re-scans for the chart that is there now and redraws if the marks
  // were up. Waiting for the 45-second timer would leave the panel describing a chart
  // Jim is no longer looking at.
  //
  // Guarded on the function existing: in dev the renderer hot-reloads while the preload
  // does not, so a panel built against a newer bridge would otherwise throw on mount and
  // take "Today's patterns" down over a feature that is merely absent.
  React.useEffect(() => {
    if (typeof window.api.onChartChanged !== 'function') return;
    return window.api.onChartChanged(() => { void refresh(shown); });
  }, [shown, refresh]);

  /** Switch between "SPIN" and "Bearish Pin Bar" on the chart, and redraw if marks are up. */
  const toggleFullNames = async (on: boolean) => {
    setFullNames(on);
    try { await window.api.updateSettings({ patternFullNames: on }); } catch { /* keep the UI */ }
    if (shown) void refresh(true);
  };

  const toggleAll = async () => {
    if (shown) {
      setBusy(true);
      try { await window.api.hideSessionMarks(); setShown(false); setResult(null); }
      catch { setError('Could not reach TradingView.'); }
      finally { setBusy(false); }
    } else {
      setShown(true);
      await refresh(true);
    }
  };

  const toggleTag = (tag: string) => {
    setTags(prev => prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]);
  };

  const when = (t: number | null) => t === null ? '' :
    new Date(t * 1000).toLocaleTimeString('en-US',
      { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });

  const summary = scan?.summary ?? [];
  /** The abbreviations currently on the chart, so the legend explains those and no more. */
  const legend = summary
    .filter(row => tags.length === 0 || tags.includes(row.tag))
    .filter(row => signals.includes(row.signal));

  return (
    <div className="session-patterns">
      <div className="session-head">
        <button className={`session-toggle${shown ? ' on' : ''}`} onClick={() => { void toggleAll(); }} disabled={busy}>
          {busy ? 'Working…' : shown ? '✕ Hide all' : "▦ Show today's patterns"}
        </button>
        {scan?.ok && (
          <span className="session-count">
            {scan.hits.length} found{scan.timeframe ? ` on ${scan.timeframe}m` : ''}
          </span>
        )}
      </div>

      {/* Say honestly how much of the session could be seen. TradingView only holds the
          bars it has loaded, and TVCM may not scroll Jim's chart to get more. */}
      {scan?.ok && scan.partial && (
        <div className="session-note">
          From {when(scan.coveredFrom)} CT only — TradingView is holding {scan.barsInSession} bars,
          which does not reach back to the 17:00 session open.
        </div>
      )}
      {error && <div className="session-error">{error}</div>}
      {result?.note && <div className="session-note">{result.note}</div>}

      {summary.length > 0 && (
        <>
          <div className="session-filter">
            <button className={`session-chip${tags.length === 0 ? ' on' : ''}`}
                    onClick={() => setTags([])} title="Show every pattern">All</button>
            {summary.map(row => (
              <button key={row.tag}
                      className={`session-chip ${row.signal}${tags.includes(row.tag) ? ' on' : ''}`}
                      onClick={() => toggleTag(row.tag)}
                      title={row.line}>
                {row.short} <span className="session-chip-n">{row.count}</span>
              </button>
            ))}
          </div>

          <div className="session-signals">
            <label><input type="checkbox" checked={bull} onChange={e => setBull(e.target.checked)} /> Bullish</label>
            <label><input type="checkbox" checked={bear} onChange={e => setBear(e.target.checked)} /> Bearish</label>
          </div>

          <div className="session-summary">
            {summary
              .filter(row => tags.length === 0 || tags.includes(row.tag))
              .filter(row => signals.includes(row.signal))
              .slice(0, 8)
              .map(row => <p key={row.tag} className={`session-line ${row.signal}`}>{row.line}</p>)}
          </div>
          {/* TVCM-63: the chart can only fit abbreviations, so say what they mean. Built
              from the patterns actually found today, not a list of all 18. */}
          {!fullNames && legend.length > 0 && (
            <div className="session-legend">
              <span className="session-legend-head">On the chart:</span>
              {legend.map(row => (
                <span key={row.tag} className={`session-legend-item ${row.signal}`}>
                  <b>{row.short}</b> = {row.title}
                </span>
              ))}
            </div>
          )}

          <label className="session-fullnames" title="Longer labels, fewer of them legible at once">
            <input type="checkbox" checked={fullNames}
                   onChange={(e) => { void toggleFullNames(e.target.checked); }} />
            Full names on chart
          </label>

          <div className="session-foot">
            Scored over the {scan?.outcomeBars ?? 5} bars after each pattern. "…" means too recent to score.
          </div>
        </>
      )}
    </div>
  );
}
