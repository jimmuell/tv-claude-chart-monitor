// Ambient types for the ESM pattern library, which is plain JavaScript so the Node
// tests and the browser share exactly one implementation — the same arrangement
// pnl-view.mjs uses. The renderer may not load CommonJS (TVCM-46), which is why the
// teaching half is .mjs while the detector half (pattern-map.js) stays CommonJS.
declare module '*/pattern-library.mjs' {
  export interface IdealCandle { open: number; high: number; low: number; close: number }
  export interface ChecklistLine { label: string; test: (bars: unknown[]) => boolean }
  export interface PatternEntry {
    title:     string;
    candles:   number;
    signal:    'bullish' | 'bearish' | 'neutral';
    meaning:   string;
    usually:   string;
    cancels:   string;
    ideal:     IdealCandle[];
    checklist: ChecklistLine[];
  }
  export interface CheckedLine { label: string; met: boolean }
  export interface CandleShape {
    open: number; high: number; low: number; close: number;
    range: number; body: number; bodyRatio: number;
    upperWick: number; lowerWick: number; green: boolean; red: boolean;
  }

  export const PATTERN_LIBRARY: Record<string, PatternEntry>;
  export function candleShape(bar: unknown): CandleShape;
  /** "10:30–10:40 CT · 5m · 7396.75–7414.75" — where to find it on the chart. */
  export function patternWhere(bars: unknown[], timeframe: string | number | null): string | null;
  export function libraryEntry(tag: string | null | undefined): PatternEntry | null;
  export function allPatterns(): Array<PatternEntry & { tag: string }>;
  /** Each checklist line ticked against real candles. Never throws. */
  export function runChecklist(tag: string, bars: unknown[]): CheckedLine[];
}
