// Ambient types for the ESM display-rules module, which is plain JavaScript so that
// the Node tests and the browser share exactly one implementation.
declare module '*/pnl-view.mjs' {
  export interface SummaryRow {
    key: string; label: string; value: string; tone: string;
    headline?: boolean; note?: boolean;
  }
  export interface TradeRowView {
    id: number; time: string; direction: string; size: string;
    avgEntry: string; avgExit: string; fees: string; net: string;
    tone: string; isOpen: boolean; crosses: boolean;
  }
  // Null is accepted and reads as zero: a ledger day TVCM refused to price has no
  // figure, and the caller decides whether to render the blank or the reason.
  export function fmtMoney(value: number | null | undefined, opts?: { signed?: boolean }): string;
  export function moneyClass(value: number | null | undefined): string;
  /** The Past-days Difference cell: a tick, the gap, or why there is nothing to compare. */
  export function ledgerMark(row: unknown): string;
  /** "Closed", "Open", or "Ended by reset" for a trade a paper reset cut short. */
  export function tradeStatusLabel(trade: unknown): string;
  export function fmtClock(fillTime: string | null | undefined): string;
  export function fmtStamp(fillTime: string | null | undefined): string;
  export function fmtDayStamp(fillTime: string | null | undefined): string;
  export function dayOf(fillTime: string | null | undefined): string | null;
  export function fmtImportedAt(ms: number | null | undefined): string;
  export function fmtContracts(contractSides: number): string;
  export function emptyMessage(state: unknown): string;
  export function summaryRows(detail: unknown, state: unknown): SummaryRow[];
  export function carriedExplanation(detail: unknown): string | null;
  export function tradeRow(trade: unknown): TradeRowView;
  export function tradeRows(trades: unknown[]): Array<TradeRowView & { number: number }>;
  export function fillsForTrade<T>(trade: unknown, fills: T[] | null | undefined): T[];
}
