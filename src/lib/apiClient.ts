import type {
  HyperliquidPosition,
  PolymarketMarket,
  PolymarketPosition,
  TelegramStatusSnapshot,
} from '../types';

const API_BASE = ((import.meta as any).env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export function apiUrl(path: string): string {
  return API_BASE ? `${API_BASE}${path}` : path;
}

/** The Hyperliquid paper account. `usdcBalance` is cash; equity adds the open PnL of `positions`. */
export interface HyperliquidStateResponse {
  usdcBalance: number;
  withdrawableUsd: number;
  realizedPnlUsd: number;
  positions: HyperliquidPosition[];
  ethMidPx: number;
  btcMidPx: number;
}

export interface ServerPortfolioStateResponse {
  balanceUsd: number;
  realizedPnl: number;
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
 * Fetches the Hyperliquid paper account from the Jarvid API server, which holds the ledger.
 * There is no direct fallback: without the server there is no paper balance to show.
 */
export async function fetchHyperliquidState(): Promise<HyperliquidStateResponse | null> {
  const local = await fetchJsonWithTimeout<{ ok?: boolean; state?: HyperliquidStateResponse }>(
    apiUrl('/api/hyperliquid/state'),
    undefined,
    3000
  );
  return local?.ok && local.state ? local.state : null;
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

  // Bets are Bitcoin only: the current BTC 5-minute Up/Down market
  const btc = await fetchDirectPolymarketWindow('btc', 300);
  return btc.length > 0 ? btc : null;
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
