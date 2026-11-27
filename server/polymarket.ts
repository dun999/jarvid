import type { PolymarketMarket } from '../src/types';
import { resolvePaperPolymarketWin } from '../src/lib/balanceMath';

interface CachedMarkets {
  fetchedAtMs: number;
  markets: PolymarketMarket[];
}

let cache: CachedMarkets | null = null;
const CACHE_TTL_MS = 2500;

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

async function fetchWithTimeout(url: string, timeoutMs = 3500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchClobMidpointCents(tokenId?: string): Promise<number | null> {
  if (!tokenId) return null;
  try {
    const res = await fetchWithTimeout(
      `https://clob.polymarket.com/midpoint?token_id=${encodeURIComponent(tokenId)}`,
      2000
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { mid?: string };
    if (!data?.mid) return null;
    const val = Math.round(parseFloat(data.mid) * 100);
    return Number.isFinite(val) && val >= 1 && val <= 99 ? val : null;
  } catch {
    return null;
  }
}

async function resolveIntervalCryptoMarket(
  assetPrefix: 'btc' | 'eth',
  intervalSec: 300 | 900
): Promise<PolymarketMarket[]> {
  const nowSec = Math.floor(Date.now() / 1000);
  const aligned = Math.floor(nowSec / intervalSec) * intervalSec;
  const labelWindow = intervalSec === 300 ? '5m' : '15m';
  const candidateSlugs = [
    `${assetPrefix}-updown-${labelWindow}-${aligned}`,
    `${assetPrefix}-updown-${labelWindow}-${aligned + intervalSec}`,
  ];

  for (const slug of candidateSlugs) {
    try {
      const res = await fetchWithTimeout(
        `https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(slug)}`
      );
      if (!res.ok) continue;
      const events = (await res.json()) as any[];
      if (!Array.isArray(events) || events.length === 0) continue;

      const ev = events[0];
      const mkt = Array.isArray(ev.markets) ? ev.markets[0] : null;
      if (!mkt || ev.closed === true || mkt.closed === true) continue;

      const closesAtSec = mkt.endDate
        ? Math.floor(new Date(mkt.endDate).getTime() / 1000)
        : aligned + intervalSec;

      // Skip windows that have already closed or are within 5s of rolling over
      if (closesAtSec <= nowSec + 5) continue;

      const outcomes = parseJsonArrayField(mkt.outcomes);
      const prices = parseJsonArrayField(mkt.outcomePrices);
      const tokenIds = parseJsonArrayField(mkt.clobTokenIds);

      const upIdx = Math.max(
        0,
        outcomes.findIndex((o) => /up|yes/i.test(o))
      );
      const downIdx = upIdx === 0 ? 1 : 0;

      let upCents = Math.round(parseFloat(prices[upIdx] ?? '0.52') * 100);
      const liveMid = await fetchClobMidpointCents(tokenIds[upIdx]);
      if (liveMid !== null) upCents = liveMid;
      upCents = Math.min(98, Math.max(2, Number.isFinite(upCents) ? upCents : 52));
      const downCents = 100 - upCents;

      const upperAsset = assetPrefix.toUpperCase();
      const category = intervalSec === 300 ? 'CRYPTO_5M' : 'CRYPTO_15M';
      const volumeUsd = parseFloat(mkt.volume ?? ev.volume ?? '0') || undefined;

      const results: PolymarketMarket[] = [
        {
          id: `${mkt.id ?? slug}-up`,
          slug,
          title: ev.title || `${upperAsset} Up or Down (${labelWindow})`,
          shortLabel: `${upperAsset} ${labelWindow} Up`,
          category,
          outcome: outcomes[upIdx] || 'Up',
          priceCents: upCents,
          tokenId: tokenIds[upIdx],
          closesAtSec,
          volumeUsd,
          isLiveFeed: true,
        },
        {
          id: `${mkt.id ?? slug}-down`,
          slug,
          title: ev.title || `${upperAsset} Up or Down (${labelWindow})`,
          shortLabel: `${upperAsset} ${labelWindow} Down`,
          category,
          outcome: outcomes[downIdx] || 'Down',
          priceCents: downCents,
          tokenId: tokenIds[downIdx],
          closesAtSec,
          volumeUsd,
          isLiveFeed: true,
        },
      ];

      return results;
    } catch {
      // Continue to next candidate slug
    }
  }
  return [];
}

async function fetchTopFeaturedMarket(): Promise<PolymarketMarket | null> {
  try {
    const res = await fetchWithTimeout(
      'https://gamma-api.polymarket.com/events?active=true&closed=false&limit=8&order=volume24hr&ascending=false'
    );
    if (!res.ok) return null;
    const events = (await res.json()) as any[];
    if (!Array.isArray(events)) return null;

    for (const ev of events) {
      const mkt = Array.isArray(ev.markets) ? ev.markets[0] : null;
      if (!mkt || ev.closed === true || mkt.closed === true) continue;
      const prices = parseJsonArrayField(mkt.outcomePrices);
      const outcomes = parseJsonArrayField(mkt.outcomes);
      const tokenIds = parseJsonArrayField(mkt.clobTokenIds);
      let yesCents = Math.round(parseFloat(prices[0] ?? '0.5') * 100);
      if (!Number.isFinite(yesCents) || yesCents < 18 || yesCents > 82) continue;

      const liveMid = await fetchClobMidpointCents(tokenIds[0]);
      if (liveMid !== null) yesCents = liveMid;

      const rawTitle = String(mkt.groupItemTitle || ev.title || mkt.question || 'Featured Market');
      const shortLabel = rawTitle.length > 22 ? `${rawTitle.slice(0, 20).trim()}…` : rawTitle;

      return {
        id: String(mkt.id ?? ev.id),
        slug: String(ev.slug ?? 'featured'),
        title: rawTitle,
        shortLabel,
        category: 'MACRO',
        outcome: outcomes[0] || 'Yes',
        priceCents: yesCents,
        tokenId: tokenIds[0],
        volumeUsd: parseFloat(ev.volume24hr ?? ev.volume ?? '0') || undefined,
        isLiveFeed: true,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export async function getLivePolymarketMarkets(): Promise<PolymarketMarket[]> {
  if (cache && Date.now() - cache.fetchedAtMs < CACHE_TTL_MS) {
    return cache.markets;
  }

  const [btcMarkets, ethMarkets, featured] = await Promise.all([
    resolveIntervalCryptoMarket('btc', 300),
    resolveIntervalCryptoMarket('eth', 900),
    fetchTopFeaturedMarket(),
  ]);

  const nowSec = Math.floor(Date.now() / 1000);
  const next5mClose = (Math.floor(nowSec / 300) + 1) * 300;
  const next15mClose = (Math.floor(nowSec / 900) + 1) * 900;

  // Deterministic live drift fallback if a 5m slug is mid-rollover
  const wave = Math.round(Math.sin(nowSec / 9) * 3);
  const fallbackBtcUp = 53 + wave;

  const finalMarkets: PolymarketMarket[] = [];

  if (btcMarkets.length > 0) {
    finalMarkets.push(...btcMarkets);
  } else {
    const btcFallbackSlug = `btc-updown-5m-${next5mClose - 300}`;
    finalMarkets.push(
      {
        id: `${btcFallbackSlug}-up`,
        slug: btcFallbackSlug,
        title: 'Bitcoin Up or Down — 5 Minute Window',
        shortLabel: 'BTC 5m Up',
        category: 'CRYPTO_5M',
        outcome: 'Up',
        priceCents: fallbackBtcUp,
        closesAtSec: next5mClose,
        isLiveFeed: false,
      },
      {
        id: `${btcFallbackSlug}-down`,
        slug: btcFallbackSlug,
        title: 'Bitcoin Up or Down — 5 Minute Window',
        shortLabel: 'BTC 5m Down',
        category: 'CRYPTO_5M',
        outcome: 'Down',
        priceCents: 100 - fallbackBtcUp,
        closesAtSec: next5mClose,
        isLiveFeed: false,
      }
    );
  }

  if (ethMarkets.length > 0) {
    finalMarkets.push(...ethMarkets);
  } else {
    const fallbackEthUp = 51 - Math.round(Math.cos(nowSec / 11) * 2);
    const ethFallbackSlug = `eth-updown-15m-${next15mClose - 900}`;
    finalMarkets.push(
      {
        id: `${ethFallbackSlug}-up`,
        slug: ethFallbackSlug,
        title: 'Ethereum Up or Down — 15 Minute Window',
        shortLabel: 'ETH 15m Up',
        category: 'CRYPTO_15M',
        outcome: 'Up',
        priceCents: fallbackEthUp,
        closesAtSec: next15mClose,
        isLiveFeed: false,
      },
      {
        id: `${ethFallbackSlug}-down`,
        slug: ethFallbackSlug,
        title: 'Ethereum Up or Down — 15 Minute Window',
        shortLabel: 'ETH 15m Down',
        category: 'CRYPTO_15M',
        outcome: 'Down',
        priceCents: 100 - fallbackEthUp,
        closesAtSec: next15mClose,
        isLiveFeed: false,
      }
    );
  }

  if (featured) {
    finalMarkets.push(featured);
  } else {
    finalMarkets.push({
      id: 'psg-vs-roma-yes',
      slug: 'psg-vs-roma',
      title: 'PSG vs Roma — Match Winner (PSG)',
      shortLabel: 'PSG vs Roma',
      category: 'SPORTS',
      outcome: 'PSG',
      priceCents: 62,
      isLiveFeed: false,
    });
  }

  cache = {
    fetchedAtMs: Date.now(),
    markets: finalMarkets.slice(0, 5),
  };

  return cache.markets;
}

/**
 * Resolves a closed Polymarket market outcome against Gamma API so expired paper bets
 * settle using real outcome prices whenever available instead of stale pre-close midpoints.
 */
export async function resolvePolymarketMarketOutcome(
  slug: string,
  outcome: string
): Promise<{ resolved: boolean; won: boolean | null; finalCents: number | null }> {
  if (!slug) return { resolved: false, won: null, finalCents: null };
  try {
    const res = await fetchWithTimeout(
      `https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(slug)}`,
      3000
    );
    if (!res.ok) return { resolved: false, won: null, finalCents: null };
    const events = (await res.json()) as any[];
    const ev = Array.isArray(events) ? events[0] : null;
    const mkt = Array.isArray(ev?.markets) ? ev.markets[0] : null;
    if (!mkt) return { resolved: false, won: null, finalCents: null };

    const outcomes = parseJsonArrayField(mkt.outcomes);
    const prices = parseJsonArrayField(mkt.outcomePrices);
    const targetLower = outcome.trim().toLowerCase();
    let idx = outcomes.findIndex((o) => o.trim().toLowerCase() === targetLower);
    if (idx < 0) {
      idx = /\b(down|no)\b/i.test(outcome) ? 1 : 0;
    }

    const rawPrice = parseFloat(prices[idx] ?? '');
    if (!Number.isFinite(rawPrice)) {
      return { resolved: false, won: null, finalCents: null };
    }

    const finalCents = Math.max(0, Math.min(100, Math.round(rawPrice * 100)));
    const isResolved = ev?.closed === true || mkt?.closed === true || rawPrice >= 0.95 || rawPrice <= 0.05;
    if (!isResolved) {
      return { resolved: false, won: null, finalCents };
    }

    return {
      resolved: true,
      won: resolvePaperPolymarketWin(outcome, finalCents),
      finalCents,
    };
  } catch {
    return { resolved: false, won: null, finalCents: null };
  }
}
