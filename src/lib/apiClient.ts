import type {
  HyperliquidPosition,
  PolymarketMarket,
  PolymarketPosition,
  TelegramStatusSnapshot,
} from '../types';
import { computeHyperliquidOnChainBalances, roundUsd } from './balanceMath';

const API_BASE = ((import.meta as any).env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export function apiUrl(path: string): string {
  return API_BASE ? `${API_BASE}${path}` : path;
}

export interface HyperliquidStateResponse {
  traderAddress: string;
  routerAddress: string;
  isFundedOnChain: boolean;
  usdcBalance: number;
  withdrawableUsd: number;
  realizedPnlUsd?: number;
  positions: HyperliquidPosition[];
  ethMidPx: number;
  btcMidPx: number;
}

export interface ServerPortfolioStateResponse {
  balanceUsd: number;
  realizedPnl: number;
  realizedHlPnl: number;
  updatedAtMs: number;
  positions: PolymarketPosition[];
}

async function fetchJsonWithTimeout<T = any>(
  url: string,
  init?: RequestInit,
  timeoutMs = 3500
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonArrayField(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Fetches Hyperliquid Testnet state from the Jarvid API server, with direct browser
 * read-only fallback to api.hyperliquid-testnet.xyz (whitelisted in app.json) so standalone
 * .ehpk bundles continue streaming real live feeds even without a local proxy.
 */
export async function fetchHyperliquidStateWithFallback(
  traderAddress: string,
  routerAddress: string
): Promise<{ state: HyperliquidStateResponse; viaBackend: boolean } | null> {
  const local = await fetchJsonWithTimeout<{ ok?: boolean; state?: HyperliquidStateResponse }>(
    apiUrl('/api/hyperliquid/state'),
    undefined,
    3000
  );
  if (local?.ok && local.state) {
    return { state: local.state, viaBackend: true };
  }

  // Standalone .ehpk read-only direct fallback (needs a wallet to read)
  if (!traderAddress) return null;
  const postInfo = (payload: Record<string, unknown>) =>
    fetchJsonWithTimeout('https://api.hyperliquid-testnet.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

  const [perpState, spotState, allMids, userAbstraction] = await Promise.all([
    postInfo({ type: 'clearinghouseState', user: traderAddress }),
    postInfo({ type: 'spotClearinghouseState', user: traderAddress }),
    postInfo({ type: 'allMids' }),
    postInfo({ type: 'userAbstraction', user: traderAddress }),
  ]);

  // Require both clearinghouse responses so partial outages never drop half a balance or fabricate $150
  if (!perpState || !spotState) return null;

  const ethMidPx = parseFloat(allMids?.ETH || '2650.0') || 2650.0;
  const btcMidPx = parseFloat(allMids?.BTC || '94500.0') || 94500.0;

  const positions: HyperliquidPosition[] = [];
  if (Array.isArray(perpState?.assetPositions)) {
    for (const row of perpState.assetPositions) {
      const p = row?.position;
      const szi = parseFloat(p?.szi ?? '0');
      if (!p || !Number.isFinite(szi) || Math.abs(szi) === 0) continue;
      const coin = String(p.coin || 'ETH');
      const markPx = parseFloat(allMids?.[coin] ?? p.entryPx ?? '0') || 0;
      const entryPx = parseFloat(p.entryPx ?? '0') || markPx;
      positions.push({
        coin: `${coin}-PERP`,
        side: szi >= 0 ? 'LONG' : 'SHORT',
        sizeCoins: Math.abs(szi),
        notionalUsd: Math.abs(szi) * markPx,
        entryPx,
        markPx,
        unrealizedPnl: parseFloat(p.unrealizedPnl ?? '0') || 0,
        roePct: (parseFloat(p.returnOnEquity ?? '0') || 0) * 100,
        leverage: parseFloat(p.leverage?.value ?? '5') || 5,
        isSimulatedFallback: false,
      });
    }
  }

  const perpAccountValue = parseFloat(perpState?.marginSummary?.accountValue ?? '0') || 0;
  const withdrawable = parseFloat(perpState?.withdrawable ?? '0') || 0;
  const usdcRow = Array.isArray(spotState?.balances)
    ? spotState.balances.find((b: any) => b.coin === 'USDC')
    : null;
  const spotUsdc = parseFloat(usdcRow?.total ?? '0') || 0;
  const spotHold = parseFloat(usdcRow?.hold ?? '0') || 0;
  const unrealizedPnl = positions.reduce((sum, p) => sum + p.unrealizedPnl, 0);

  const balances = computeHyperliquidOnChainBalances({
    perpAccountValue,
    withdrawable,
    spotUsdc,
    spotHold,
    unrealizedPnl,
    userAbstraction: typeof userAbstraction === 'string' ? userAbstraction : 'default',
  });
  const isFundedOnChain = balances.totalOnChainUsd > 0.01 || positions.length > 0;

  return {
    viaBackend: false,
    state: {
      traderAddress,
      routerAddress,
      isFundedOnChain,
      usdcBalance: roundUsd(isFundedOnChain ? balances.totalOnChainUsd : 150),
      withdrawableUsd: roundUsd(isFundedOnChain ? balances.withdrawableUsd : 150),
      positions,
      ethMidPx,
      btcMidPx,
    },
  };
}

async function fetchDirectPolymarketWindow(
  assetPrefix: 'btc' | 'eth',
  intervalSec: 300 | 900
): Promise<PolymarketMarket[]> {
  const nowSec = Math.floor(Date.now() / 1000);
  const aligned = Math.floor(nowSec / intervalSec) * intervalSec;
  const labelWindow = intervalSec === 300 ? '5m' : '15m';

  for (const ts of [aligned, aligned + intervalSec]) {
    const slug = `${assetPrefix}-updown-${labelWindow}-${ts}`;
    const events = await fetchJsonWithTimeout<any[]>(
      `https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(slug)}`,
      undefined,
      3000
    );
    const ev = Array.isArray(events) ? events[0] : null;
    const mkt = Array.isArray(ev?.markets) ? ev.markets[0] : null;
    if (!mkt || ev.closed === true || mkt.closed === true) continue;

    const closesAtSec = mkt.endDate
      ? Math.floor(new Date(mkt.endDate).getTime() / 1000)
      : ts + intervalSec;
    if (closesAtSec <= nowSec + 5) continue;

    const outcomes = parseJsonArrayField(mkt.outcomes);
    const prices = parseJsonArrayField(mkt.outcomePrices);
    const tokenIds = parseJsonArrayField(mkt.clobTokenIds);
    const upIdx = Math.max(0, outcomes.findIndex((o) => /up|yes/i.test(o)));
    const downIdx = upIdx === 0 ? 1 : 0;

    let upCents = Math.round(parseFloat(prices[upIdx] ?? '0.52') * 100);
    if (tokenIds[upIdx]) {
      const mid = await fetchJsonWithTimeout<{ mid?: string }>(
        `https://clob.polymarket.com/midpoint?token_id=${encodeURIComponent(tokenIds[upIdx])}`,
        undefined,
        2000
      );
      if (mid?.mid) {
        const val = Math.round(parseFloat(mid.mid) * 100);
        if (Number.isFinite(val) && val >= 1 && val <= 99) upCents = val;
      }
    }
    upCents = Math.min(98, Math.max(2, Number.isFinite(upCents) ? upCents : 52));
    const upper = assetPrefix.toUpperCase();
    const category = intervalSec === 300 ? 'CRYPTO_5M' : 'CRYPTO_15M';

    return [
      {
        id: `${mkt.id ?? slug}-up`,
        slug,
        title: ev.title || `${upper} Up or Down (${labelWindow})`,
        shortLabel: `${upper} ${labelWindow} Up`,
        category,
        outcome: outcomes[upIdx] || 'Up',
        priceCents: upCents,
        tokenId: tokenIds[upIdx],
        closesAtSec,
        isLiveFeed: true,
      },
      {
        id: `${mkt.id ?? slug}-down`,
        slug,
        title: ev.title || `${upper} Up or Down (${labelWindow})`,
        shortLabel: `${upper} ${labelWindow} Down`,
        category,
        outcome: outcomes[downIdx] || 'Down',
        priceCents: 100 - upCents,
        tokenId: tokenIds[downIdx],
        closesAtSec,
        isLiveFeed: true,
      },
    ];
  }
  return [];
}

/**
 * Fetches live Polymarket markets via local API proxy, falling back directly to
 * gamma-api.polymarket.com + clob.polymarket.com (whitelisted in app.json) in standalone .ehpk mode.
 */
export async function fetchPolymarketMarketsWithFallback(): Promise<PolymarketMarket[] | null> {
  const local = await fetchJsonWithTimeout<{ ok?: boolean; markets?: PolymarketMarket[] }>(
    apiUrl('/api/polymarket/markets'),
    undefined,
    3000
  );
  if (local?.ok && Array.isArray(local.markets)) {
    return local.markets;
  }

  const [btc, eth] = await Promise.all([
    fetchDirectPolymarketWindow('btc', 300),
    fetchDirectPolymarketWindow('eth', 900),
  ]);
  const combined = [...btc, ...eth];
  return combined.length > 0 ? combined : null;
}

export async function fetchTelegramStatusSafe(): Promise<TelegramStatusSnapshot | null> {
  const data = await fetchJsonWithTimeout<{ ok?: boolean; telegram?: TelegramStatusSnapshot }>(
    apiUrl('/api/telegram/status'),
    undefined,
    2500
  );
  return data?.ok && data.telegram ? data.telegram : null;
}

export async function notifyTelegramSafe(title: string, lines: string[]): Promise<void> {
  try {
    await fetch(apiUrl('/api/telegram/notify'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, lines }),
    });
  } catch {
    // Non-blocking optional notification
  }
}

export async function fetchServerPortfolioStateSafe(): Promise<ServerPortfolioStateResponse | null> {
  const data = await fetchJsonWithTimeout<{
    ok?: boolean;
    portfolio?: ServerPortfolioStateResponse;
  }>(apiUrl('/api/portfolio/state'), undefined, 2500);
  return data?.ok && data.portfolio ? data.portfolio : null;
}

export async function resolvePolymarketOutcomeSafe(
  slug: string,
  outcome: string
): Promise<{ resolved: boolean; won: boolean | null; finalCents: number | null } | null> {
  if (!slug) return null;
  const data = await fetchJsonWithTimeout<{
    ok?: boolean;
    resolved?: boolean;
    won?: boolean | null;
    finalCents?: number | null;
  }>(
    apiUrl(
      `/api/polymarket/resolve?slug=${encodeURIComponent(slug)}&outcome=${encodeURIComponent(outcome)}`
    ),
    undefined,
    2500
  );
  if (!data?.ok) return null;
  return {
    resolved: Boolean(data.resolved),
    won: typeof data.won === 'boolean' ? data.won : null,
    finalCents: typeof data.finalCents === 'number' ? data.finalCents : null,
  };
}

export async function syncPortfolioSnapshotSafe(payload: {
  balanceUsd: number;
  realizedPnl: number;
  realizedHlPnl: number;
  updatedAtMs: number;
  positions: PolymarketPosition[];
}): Promise<void> {
  try {
    await fetch(apiUrl('/api/portfolio/sync'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    // Non-blocking optional sync for Telegram /portfolio & cross-tab reconciliation
  }
}
