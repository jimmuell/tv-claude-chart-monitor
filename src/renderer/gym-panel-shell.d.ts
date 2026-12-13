// Ambient types for the cleaner main panel's layout rules (GYM-PANEL-SHELL). The module is
// plain ESM JavaScript so the Node tests and the panel share one implementation — the same
// arrangement gym-strip-view.mjs uses, and required because the renderer may not load
// CommonJS (TVCM-46).
declare module '*/gym-panel-shell.mjs' {
  export const MIN_TOUCH_PX: number;
  export const CLASSIC_DEFAULT: boolean;
  export const BUTTONS: Array<{ key: string; label: string; opens: string }>;
  export const ALL_SECTIONS: string[];
  export const SECTION_GROUPS: Record<string, string[]>;

  export function openSection(current: string | null): string | null;
  export function nextOpen(current: string | null, key: string): string | null;
  export function groupFor(classic: boolean, open: string | null): string | null;
  export function showsSection(group: string | null | undefined, section: string): boolean;
  export function headerOf(snapshot: unknown): { title: string; badge: string | null };
  export function todayLine(snapshot: unknown, session?: unknown): {
    net: string; tone: string; position: string; trades: string };
  export function coachPlaceholder(): { heading: string; body: string };
}
