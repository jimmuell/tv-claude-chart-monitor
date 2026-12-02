// Ambient types for the renderer's half of "Show on chart" (TVCM-57). The module is plain
// ESM JavaScript so the Node tests and the browser share one implementation — the same
// arrangement pattern-library.mjs uses, and required because the renderer may not load
// CommonJS (TVCM-46).
declare module '*/chart-mark.mjs' {
  export function nextMarkState(current: number | null, requested: number): number | null;
  export function canMark(pattern: unknown): boolean;
}
