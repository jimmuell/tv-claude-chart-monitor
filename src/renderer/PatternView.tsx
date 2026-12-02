import React from 'react';
import type { CandlestickPattern, OhlcBar } from '../shared/types';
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
