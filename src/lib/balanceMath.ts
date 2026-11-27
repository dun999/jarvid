export function roundUsd(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function shortAddress(address: string): string {
  return address ? `${address.slice(0, 6)}…${address.slice(-4)}` : 'not set';
}

export function formatSignedUsd(value: number): string {
  const r = roundUsd(value);
  return r >= 0 ? `+$${r.toFixed(2)}` : `-$${Math.abs(r).toFixed(2)}`;
}

export function formatSignedNumber(value: number): string {
  const r = roundUsd(value);
  return r >= 0 ? `+${r.toFixed(2)}` : r.toFixed(2);
}

export function formatSignedPct(value: number): string {
  const r = roundUsd(value);
  return `${r >= 0 ? '+' : ''}${r.toFixed(2)}%`;
}

/**
 * Computes on-chain Hyperliquid total equity and withdrawable USDC while respecting
 * account abstraction mode (`default`/`disabled` vs `unifiedAccount`/`portfolioMargin`).
 *
 * On standard accounts, Perp (`clearinghouseState.marginSummary.accountValue`) and Spot
 * (`spotClearinghouseState` USDC) are segregated ledgers and sum cleanly.
 * On Unified Accounts / Portfolio Margin, Spot USDC backs Perp margin as a single shared
 * collateral pool, so naively summing `perpAccountValue + spotUsdc` or `withdrawable + spotAvail`
 * would double-count USDC.
 */
export function computeHyperliquidOnChainBalances(params: {
  perpAccountValue: number;
  withdrawable: number;
  spotUsdc: number;
  spotHold: number;
  unrealizedPnl: number;
  userAbstraction?: string | null;
}): {
  totalOnChainUsd: number;
  spotAvail: number;
  withdrawableUsd: number;
  isUnifiedAccount: boolean;
} {
  const perpAccountValue = Number.isFinite(params.perpAccountValue)
    ? Math.max(0, params.perpAccountValue)
    : 0;
  const withdrawable = Number.isFinite(params.withdrawable) ? Math.max(0, params.withdrawable) : 0;
  const spotUsdc = Number.isFinite(params.spotUsdc) ? Math.max(0, params.spotUsdc) : 0;
  const spotHold = Number.isFinite(params.spotHold) ? Math.max(0, params.spotHold) : 0;
  const unrealizedPnl = Number.isFinite(params.unrealizedPnl) ? params.unrealizedPnl : 0;

  const spotAvail = Math.max(0, spotUsdc - spotHold);
  const abstraction = String(params.userAbstraction || 'default');
  const isUnifiedAccount = abstraction === 'unifiedAccount' || abstraction === 'portfolioMargin';

  if (isUnifiedAccount) {
    // Avoid double-counting shared USDC across spot & perp views while still supporting
    // unified accounts where perpAccountValue reports 0 and collateral lives in spotUsdc.
    const spotBackedEquity = Math.max(0, spotUsdc + unrealizedPnl);
    const totalOnChainUsd = Math.max(perpAccountValue, spotBackedEquity);
    const sharedAvail =
      withdrawable > 0 && spotAvail > 0
        ? Math.min(withdrawable, spotAvail)
        : Math.max(withdrawable, spotAvail);
    const withdrawableUsd = Math.max(0, Math.min(totalOnChainUsd, sharedAvail));
    return {
      totalOnChainUsd,
      spotAvail,
      withdrawableUsd,
      isUnifiedAccount: true,
    };
  }

  const totalOnChainUsd = Math.max(0, perpAccountValue + spotUsdc);
  const withdrawableUsd = Math.max(0, Math.min(totalOnChainUsd, withdrawable + spotAvail));
  return {
    totalOnChainUsd,
    spotAvail,
    withdrawableUsd,
    isUnifiedAccount: false,
  };
}

/**
 * Computes equity, locked initial margin, and withdrawable collateral for paper-mode
 * Hyperliquid positions so users cannot over-leverage or withdraw locked margin.
 */
export function computePaperHyperliquidMetrics(params: {
  cashBalanceUsd: number;
  positions: Array<{
    entryPx: number;
    sizeCoins: number;
    leverage: number;
    unrealizedPnl: number;
  }>;
}): {
  unrealizedPnlUsd: number;
  marginUsedUsd: number;
  equityUsd: number;
  withdrawableUsd: number;
} {
  const cash = Number.isFinite(params.cashBalanceUsd) ? Math.max(0, params.cashBalanceUsd) : 0;
  const unrealizedPnlUsd = roundUsd(
    params.positions.reduce(
      (sum, p) => sum + (Number.isFinite(p.unrealizedPnl) ? p.unrealizedPnl : 0),
      0
    )
  );
  const marginUsedUsd = roundUsd(
    params.positions.reduce((sum, p) => {
      const lev = Math.max(1, Number.isFinite(p.leverage) ? p.leverage : 5);
      const entry = Math.max(0, Number.isFinite(p.entryPx) ? p.entryPx : 0);
      const sz = Math.max(0, Number.isFinite(p.sizeCoins) ? Math.abs(p.sizeCoins) : 0);
      return sum + (entry * sz) / lev;
    }, 0)
  );
  const equityUsd = roundUsd(Math.max(0, cash + unrealizedPnlUsd));
  const withdrawableUsd = roundUsd(Math.max(0, equityUsd - marginUsedUsd));

  return {
    unrealizedPnlUsd,
    marginUsedUsd,
    equityUsd,
    withdrawableUsd,
  };
}

/**
 * Deterministic binary paper-market settlement rule when an official Gamma resolution is
 * unavailable. Strictly prevents exact 50c/50c ties from paying out both Up/Yes and Down/No.
 */
export function resolvePaperPolymarketWin(outcome: string, priceCents: number): boolean {
  if (priceCents > 50) return true;
  if (priceCents < 50) return false;
  return !/\b(down|no)\b/i.test(outcome);
}
