// Ambient types for the panel's safe number formatting (TVCM-60). Plain ESM JavaScript so
// the Node tests and the browser share one implementation — the same arrangement
// pattern-library.mjs and chart-mark.mjs use, and required because the renderer may not
// load CommonJS (TVCM-46).
declare module '*/card-format.mjs' {
  export const NO_VALUE: string;
  export interface NumericField { number: number | null; text: string | null }
  export function coerceNumericField(value: unknown): NumericField;
  export function shorten(text: string, maxLength?: number): string;
  export function formatPrice(value: unknown, options?: { maxLength?: number }): string;
  export function formatLevelPrice(value: unknown, options?: { maxLength?: number }): string;
  export function formatRR(value: unknown, options?: { maxLength?: number }): string;
  export function resetKeysChanged(prev: ReadonlyArray<unknown> | undefined,
                                   next: ReadonlyArray<unknown> | undefined): boolean;
}
