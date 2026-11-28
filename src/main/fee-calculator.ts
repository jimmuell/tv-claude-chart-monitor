import type { FeeBreakdown } from '../shared/types';

/**
 * Fee model for AMP Futures / MES, reconciled against AMP's 13-NOV-26, 17-NOV-26 and
 * 23-NOV-26 statements.
 *
 * Units matter here and used to be ambiguous: the rate is charged **per contract,
 * per side** — one contract bought is one side, the same contract sold later is a
 * second side. A 5-lot round trip is therefore 10 contract-sides, not 1 "trade".
 * Every function below counts in contract-sides; `contractSidesFromRoundTrips()`
 * is the only sanctioned way to convert from a round-trip count.
 *
 * **The rate moved under TVCM.** It was $0.60 on the 17-NOV-26 statement (162.00 / 270
 * sides, exactly) and $0.59 on the 23-NOV-26 one, component by component, with the $0.01
 * commission line gone. TVCM-48 then reconciled 11-20, 11-23 and 11-24 to the cent at
 * 0.59 and showed none of them reconcile at 0.60. Nothing in TVCM notices a rate change;
 * it was caught only because three independent days agreed.
 *
 * The second charge is **liquidation**: AMP flattens whatever is still open shortly
 * before the 16:00 CT cutoff and bills $2.50 for every contract it closes itself. It is
 * per CONTRACT, not per day and not per order — statement-proven for the single contract
 * closed on 2026-11-23, and the two-contract case on 2026-11-20 closes that day's cash
 * gap of exactly $5.00. Unlike the daily fixed charges below it IS part of the net,
 * because AMP really debits it.
 */
export interface FeeConfig {
  /** $ per contract PER SIDE. AMP: 0.59 (see AMP_SIDE_FEE_COMPONENTS). */
  perContractSideFee:  number;
  /** $ per contract AMP closes itself at the 15:55 CT cutoff. AMP: 2.50. Charged. */
  liquidationPerContract: number;
  /**
   * $/day flat. Misleadingly named: AMP's liquidation fee is per CONTRACT, which is
   * `liquidationPerContract` above. Kept for brokers that bill a flat daily charge;
   * AMP's statements show none, so it defaults to 0 and is EXCLUDED from net.
   */
  liquidationDaily:    number;
  /** $/month data feed. AMP's statement shows none — defaults to 0 and is EXCLUDED from net. */
  dataFeedMonthly:     number;
  /** Divisor that amortises `dataFeedMonthly` across a month. Only used by dailyFixedFee(). */
  tradingDaysPerMonth: number;
}

/**
 * What AMP's $0.59 per contract per side is actually made of, per the 23-NOV-26
 * statement, where every component divided exactly by the day's 91 contract-sides:
 * exchange 31.85, NFA 0.91, clearing 11.83, CQG TRF 9.10 — total 53.69.
 *
 * `commission` is 0 and is kept as a named line rather than deleted, because the $0.01
 * it used to carry is the whole difference between the old rate and this one.
 */
export const AMP_SIDE_FEE_COMPONENTS: Record<string, number> = {
  exchange:   0.35,
  clearing:   0.13,
  cqg:        0.10,
  nfa:        0.01,
  commission: 0,
};

/** The AMP per-side rate, derived from its components so the two can never drift apart. */
export const AMP_PER_CONTRACT_SIDE_FEE: number =
  Object.values(AMP_SIDE_FEE_COMPONENTS).reduce((sum, part) => sum + part, 0);

/** One contract in and back out again is two chargeable sides. */
export const SIDES_PER_ROUND_TRIP = 2;

/** $ AMP bills for each contract it closes itself at the cutoff. 23-NOV-26 statement. */
export const AMP_LIQUIDATION_PER_CONTRACT = 2.50;

export const DEFAULT_FEE_CONFIG: FeeConfig = {
  perContractSideFee:     AMP_PER_CONTRACT_SIDE_FEE,     // 0.59
  liquidationPerContract: AMP_LIQUIDATION_PER_CONTRACT,  // 2.50 per contract AMP closes
  liquidationDaily:       0,                             // AMP bills no flat daily charge
  dataFeedMonthly:        0,                             // AMP bills none
  tradingDaysPerMonth:    21,
};

// MES: 1 point = $5.00 (0.25-tick × $1.25/tick × 4 ticks/point)
const MES_POINT_VALUE = 5.0;

/**
 * Flat per-day charges. Kept for brokers that bill them, but deliberately NOT part of
 * `totalFees` — AMP charges neither, and folding a phantom $4.64/day into the daily
 * net is what made the old model disagree with the statement.
 */
export function dailyFixedFee(cfg: FeeConfig): number {
  const amortisedFeed = cfg.tradingDaysPerMonth > 0
    ? cfg.dataFeedMonthly / cfg.tradingDaysPerMonth
    : 0;
  return cfg.liquidationDaily + amortisedFeed;
}

/** Contract-sides implied by N round trips of `contractsPerRoundTrip` contracts each. */
export function contractSidesFromRoundTrips(roundTrips: number, contractsPerRoundTrip = 1): number {
  return roundTrips * contractsPerRoundTrip * SIDES_PER_ROUND_TRIP;
}

/** What a completed round trip of `contracts` contracts costs in fees (both sides). */
export function roundTripFee(contracts: number, cfg: FeeConfig): number {
  return contracts * SIDES_PER_ROUND_TRIP * cfg.perContractSideFee;
}

/** A liquidated-contract count that cannot poison the total: nonsense counts as none. */
function liquidatedCount(contracts: unknown): number {
  const n = Number(contracts);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Fees for a number of contract-sides, plus the contracts AMP closed itself.
 *
 * `totalFees` excludes the daily FIXED charges by design — AMP bills none, and folding a
 * phantom $4.64/day into the daily net is what made the old model disagree with the
 * statement. It DOES include the liquidation fee, which AMP really debits.
 */
export function calculateFees(contractSides: number, cfg: FeeConfig,
                              liquidatedContracts: unknown = 0): FeeBreakdown {
  const variableFees = cfg.perContractSideFee * contractSides;
  const liquidated = liquidatedCount(liquidatedContracts);
  const liquidationFees = (cfg.liquidationPerContract || 0) * liquidated;
  return {
    perContractRate: cfg.perContractSideFee,
    contractCount:   contractSides,
    variableFees,
    liquidatedContracts: liquidated,
    liquidationFees,
    dailyFixed:      dailyFixedFee(cfg), // reported for visibility only
    totalFees:       variableFees + liquidationFees, // daily FIXED is still not charged
  };
}

/** Gross P&L less fees, for a number of contract-sides and liquidated contracts. */
export function calculateNetPnl(grossPnl: number, contractSides: number, cfg: FeeConfig,
                                liquidatedContracts: unknown = 0) {
  const fees = calculateFees(contractSides, cfg, liquidatedContracts);
  return { grossPnl, totalFees: fees.totalFees, netPnl: grossPnl - fees.totalFees, feeBreakdown: fees };
}

/** Points needed on the next 1-contract round trip to reach net-zero for the day. */
export function getBreakevenPoints(netPnl: number): number {
  if (netPnl >= 0) return 0;
  return Math.abs(netPnl) / MES_POINT_VALUE;
}
