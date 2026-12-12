// Ambient types for what the Setup strip says (GYM-STRIP-SHOW). The module is plain ESM
// JavaScript so the Node tests and the panel share one implementation — the same
// arrangement chart-mark.mjs uses, and required because the renderer may not load
// CommonJS (TVCM-46).
declare module '*/gym-strip-view.mjs' {
  export const IN_TRADE: string;
  export const SHOWING: string;
  export const WAITING: string;
  export const EMPTY: string;
  export const MODES: string[];

  /** One row of the Setup strip, decided from one status read. */
  export interface StripView {
    mode: string;
    headline: string;
    detail: string | null;
    tone: string;
    expandable: boolean;
    supports: string[];
    against: string[];
  }

  export function stripView(status: unknown): StripView;
  export function labelWords(label: unknown): string | null;
  export function clockOf(stamp: unknown): string;
  export function money(n: unknown): string;
}
