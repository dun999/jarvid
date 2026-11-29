export function roundUsd(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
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
