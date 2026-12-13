// Ambient types for the coach card's wording (GYM-COACH-CARD). The module is plain ESM
// JavaScript so the Node tests and the panel share one implementation — the same
// arrangement gym-strip-view.mjs uses, and required because the renderer may not load
// CommonJS (TVCM-46).
declare module '*/gym-coach-card.mjs' {
  export const TODAY_MIN_TRADES: number;
  export const FALLBACK_DAYS: number;

  /** The stretch the card is about. */
  export interface CoachPeriod { from: string; to: string; label: string }

  /** The card, ready to render. */
  export interface CoachCard {
    heading: string;
    headline: string;
    support: string | null;
    tone: string;
    flag: string | null;
    cost: number;
    trades: number;
    button: string | null;
    open: { flag: string; from: string; to: string } | null;
  }

  export function periodFor(input: unknown): CoachPeriod | null;
  export function coachCard(input: unknown): CoachCard;
}
