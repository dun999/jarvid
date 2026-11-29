import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HyperliquidPosition } from '../src/types';
import { computePaperHyperliquidMetrics, roundUsd } from '../src/lib/balanceMath';

/**
 * Hyperliquid paper account: live prices, paper money.
 *
 * Prices come from Hyperliquid mainnet's public read-only `allMids` endpoint. The balance,
 * positions and fills are a local ledger saved to .cache/jarvid-hl-paper.json, so they survive
 * a restart. A new account is $150 cash with no positions. No wallet is used and nothing is
 * signed or sent to Hyperliquid.
 */

const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';
const LEDGER_FILE = join(process.cwd(), '.cache', 'jarvid-hl-paper.json');
const STARTING_BALANCE_USD = 150;
const PAPER_LEVERAGE = 5;
const MIN_NOTIONAL_USD = 10;
/** Orders only fill on a price fetched this recently, never on a stale or placeholder mark. */
const MAX_FILL_PRICE_AGE_MS = 60_000;
const STATE_CACHE_TTL_MS = 2000;

type Coin = 'ETH' | 'BTC';

// Mirror Hyperliquid perp `szDecimals` so paper sizes match real lot sizes (BTC 0.00001, ETH 0.0001)
const SZ_DECIMALS: Record<Coin, number> = { ETH: 4, BTC: 5 };
// Shown only until the first live price arrives. Never used to fill or route.
const PLACEHOLDER_MIDS: Record<Coin, number> = { ETH: 2650, BTC: 94500 };

interface PaperPosition {
  coin: Coin;
  side: 'LONG' | 'SHORT';
  sizeCoins: number;
  entryPx: number;
  leverage: number;
}

interface PaperLedger {
  cashUsd: number;
  realizedPnlUsd: number;
  positions: PaperPosition[];
}

interface Mids {
  ETH: number;
  BTC: number;
  isFresh: boolean;
}

/** `usdcBalance` is cash; equity is cash plus the open PnL of `positions`. */
export interface HyperliquidAccountSnapshot {
  usdcBalance: number;
  withdrawableUsd: number;
  realizedPnlUsd: number;
  positions: HyperliquidPosition[];
  ethMidPx: number;
  btcMidPx: number;
}

export interface PaperPerpReceipt {
  ok: boolean;
  mode: 'PAPER';
  coin: string;
  side: 'LONG' | 'SHORT' | 'CLOSE';
  sizeCoins: number;
  fillPx: number;
  notionalUsd: number;
  realizedPnlUsd?: number;
  latencyMs: number;
  error?: string;
}

export interface PaperRouteReceipt {
  ok: boolean;
  mode: 'PAPER';
  latencyMs: number;
  error?: string;
}

function roundSz(coin: Coin, sz: number): number {
  return Number(sz.toFixed(SZ_DECIMALS[coin]));
}

function freshLedger(): PaperLedger {
  return { cashUsd: STARTING_BALANCE_USD, realizedPnlUsd: 0, positions: [] };
}

function readPosition(raw: any): PaperPosition | null {
  const coin: Coin | null = raw?.coin === 'BTC' ? 'BTC' : raw?.coin === 'ETH' ? 'ETH' : null;
  const side = raw?.side === 'SHORT' ? 'SHORT' : raw?.side === 'LONG' ? 'LONG' : null;
  const sizeCoins = Number(raw?.sizeCoins);
  const entryPx = Number(raw?.entryPx);
  const leverage = Number(raw?.leverage);
  if (!coin || !side || !(sizeCoins > 0) || !(entryPx > 0)) return null;
  return {
    coin,
    side,
    sizeCoins: roundSz(coin, sizeCoins),
    entryPx,
    leverage: leverage >= 1 ? leverage : PAPER_LEVERAGE,
  };
}

function loadLedger(): PaperLedger {
  try {
    if (!existsSync(LEDGER_FILE)) return freshLedger();
    const raw = JSON.parse(readFileSync(LEDGER_FILE, 'utf8')) as Partial<PaperLedger>;
    const cashUsd = Number(raw.cashUsd);
    const realizedPnlUsd = Number(raw.realizedPnlUsd);
    return {
      cashUsd: Number.isFinite(cashUsd) ? Math.max(0, roundUsd(cashUsd)) : STARTING_BALANCE_USD,
      realizedPnlUsd: Number.isFinite(realizedPnlUsd) ? roundUsd(realizedPnlUsd) : 0,
      positions: Array.isArray(raw.positions)
        ? raw.positions
            .map(readPosition)
            .filter((p): p is PaperPosition => p !== null)
            .slice(0, 8)
        : [],
    };
  } catch {
    return freshLedger();
  }
}

let ledger: PaperLedger = loadLedger();
let lastMids: { ETH: number; BTC: number; fetchedAtMs: number } | null = null;
let stateCache: { fetchedAtMs: number; snapshot: HyperliquidAccountSnapshot } | null = null;

function saveLedger() {
  stateCache = null;
  try {
    mkdirSync(dirname(LEDGER_FILE), { recursive: true });
    writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 2), 'utf8');
  } catch {
    // Read-only filesystem: the ledger still works until the server restarts
  }
}

async function fetchMids(): Promise<Mids> {
  const controller = new AbortController();
  // Under the WebView's 3s timeout, so a slow price feed still returns the ledger in time
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(HL_INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'allMids' }),
      signal: controller.signal,
    });
    if (res.ok) {
      const json = (await res.json()) as Record<string, string> | null;
      const eth = parseFloat(json?.ETH ?? '');
      const btc = parseFloat(json?.BTC ?? '');
      if (eth > 0 && btc > 0) lastMids = { ETH: eth, BTC: btc, fetchedAtMs: Date.now() };
    }
  } catch {
    // Keep the last known prices
  } finally {
    clearTimeout(timer);
  }
  return {
    ETH: lastMids?.ETH ?? PLACEHOLDER_MIDS.ETH,
    BTC: lastMids?.BTC ?? PLACEHOLDER_MIDS.BTC,
    isFresh: Boolean(lastMids && Date.now() - lastMids.fetchedAtMs <= MAX_FILL_PRICE_AGE_MS),
  };
}

function markPositions(positions: PaperPosition[], mids: Mids): HyperliquidPosition[] {
  return positions.map((s) => {
    const markPx = mids[s.coin];
    const priceDiff = s.side === 'LONG' ? markPx - s.entryPx : s.entryPx - markPx;
    const unrealizedPnl = Number((priceDiff * s.sizeCoins).toFixed(2));
    const marginUsed = Math.max(0.01, (s.entryPx * s.sizeCoins) / s.leverage);
    return {
      coin: `${s.coin}-PERP`,
      side: s.side,
      sizeCoins: roundSz(s.coin, s.sizeCoins),
      notionalUsd: Number((markPx * s.sizeCoins).toFixed(2)),
      entryPx: Number(s.entryPx.toFixed(2)),
      markPx: Number(markPx.toFixed(2)),
      unrealizedPnl,
      roePct: Number(((unrealizedPnl / marginUsed) * 100).toFixed(2)),
      leverage: s.leverage,
    };
  });
}

function paperMetrics(positions: PaperPosition[], mids: Mids) {
  return computePaperHyperliquidMetrics({
    cashBalanceUsd: ledger.cashUsd,
    positions: markPositions(positions, mids),
  });
}

/** Books realized PnL into cash. Cash never goes below zero; the PnL booked is what cash moved. */
function bookRealized(rawRealizedUsd: number): number {
  const nextCash = roundUsd(Math.max(0, ledger.cashUsd + rawRealizedUsd));
  const actual = roundUsd(nextCash - ledger.cashUsd);
  ledger.cashUsd = nextCash;
  ledger.realizedPnlUsd = roundUsd(ledger.realizedPnlUsd + actual);
  return actual;
}

export async function getHyperliquidState(forceFresh = false): Promise<HyperliquidAccountSnapshot> {
  if (!forceFresh && stateCache && Date.now() - stateCache.fetchedAtMs < STATE_CACHE_TTL_MS) {
    return stateCache.snapshot;
  }
  const mids = await fetchMids();
  const open = ledger.positions;
  const snapshot: HyperliquidAccountSnapshot = {
    usdcBalance: roundUsd(ledger.cashUsd),
    withdrawableUsd: paperMetrics(open, mids).withdrawableUsd,
    realizedPnlUsd: roundUsd(ledger.realizedPnlUsd),
    positions: markPositions(open, mids),
    ethMidPx: mids.ETH,
    btcMidPx: mids.BTC,
  };
  stateCache = { fetchedAtMs: Date.now(), snapshot };
  return snapshot;
}

/** Moves paper USDC out of the Hyperliquid account. The caller credits Polymarket. */
export async function routeHyperliquidToPolymarket(amountUsd: number): Promise<PaperRouteReceipt> {
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const mids = await fetchMids();
  const open = ledger.positions;
  // Withdrawable depends on open PnL, so it needs a live mark whenever a position is open
  if (open.length > 0 && !mids.isFresh) {
    return { ok: false, mode: 'PAPER', latencyMs: elapsed(), error: 'Hyperliquid prices unavailable, retry in a moment' };
  }
  const { withdrawableUsd } = paperMetrics(open, mids);
  if (amountUsd > withdrawableUsd + 0.001) {
    return {
      ok: false,
      mode: 'PAPER',
      latencyMs: elapsed(),
      error: `Insufficient Hyperliquid balance ($${withdrawableUsd.toFixed(2)} withdrawable)`,
    };
  }
  ledger.cashUsd = roundUsd(Math.max(0, ledger.cashUsd - amountUsd));
  saveLedger();
  return { ok: true, mode: 'PAPER', latencyMs: elapsed() };
}

/**
 * Fills a paper perp order at the live Hyperliquid mid. One-way netting like Hyperliquid: an
 * order against an open position reduces or flips it instead of opening a second one.
 */
export async function executeHyperliquidPerpOrder(params: {
  coin: Coin;
  side: 'LONG' | 'SHORT' | 'CLOSE';
  notionalUsd: number;
}): Promise<PaperPerpReceipt> {
  const startedAt = performance.now();
  const mids = await fetchMids();
  const markPx = mids[params.coin];
  const coinLabel = `${params.coin}-PERP`;
  const result = (fields: Partial<PaperPerpReceipt> & { ok: boolean }): PaperPerpReceipt => ({
    mode: 'PAPER',
    coin: coinLabel,
    side: params.side,
    sizeCoins: 0,
    fillPx: markPx,
    notionalUsd: params.side === 'CLOSE' ? 0 : params.notionalUsd,
    latencyMs: Math.round(performance.now() - startedAt),
    ...fields,
  });

  if (!mids.isFresh) {
    return result({ ok: false, error: 'Hyperliquid prices unavailable, retry in a moment' });
  }

  const open = ledger.positions;

  if (params.side === 'CLOSE') {
    const idx = open.findIndex((s) => s.coin === params.coin);
    if (idx < 0) return result({ ok: false, error: `No open ${coinLabel} position to close` });
    const target = open[idx];
    const diff = target.side === 'LONG' ? markPx - target.entryPx : target.entryPx - markPx;
    const realizedPnlUsd = bookRealized(roundUsd(diff * target.sizeCoins));
    open.splice(idx, 1);
    saveLedger();
    return result({
      ok: true,
      sizeCoins: target.sizeCoins,
      notionalUsd: roundUsd(target.sizeCoins * markPx),
      realizedPnlUsd,
    });
  }

  const notional = Math.max(MIN_NOTIONAL_USD, params.notionalUsd);
  // Round UP to the lot size, so a $10 order never fills below Hyperliquid's $10 minimum
  const szFactor = 10 ** SZ_DECIMALS[params.coin];
  const sizeCoins = roundSz(params.coin, Math.ceil((notional / markPx) * szFactor) / szFactor);
  const { withdrawableUsd } = paperMetrics(open, mids);

  const oppositeIdx = open.findIndex((s) => s.coin === params.coin && s.side !== params.side);
  if (oppositeIdx >= 0) {
    const opposite = open[oppositeIdx];
    const closeSz = Math.min(opposite.sizeCoins, sizeCoins);
    const flipSz = roundSz(params.coin, Math.max(0, sizeCoins - opposite.sizeCoins));

    if (flipSz > 0) {
      const freedMargin = (opposite.entryPx * opposite.sizeCoins) / Math.max(1, opposite.leverage);
      const flipMargin = (markPx * flipSz) / PAPER_LEVERAGE;
      const availableAfterClose = roundUsd(withdrawableUsd + freedMargin);
      if (flipMargin > availableAfterClose + 0.001) {
        return result({
          ok: false,
          error: `Insufficient margin ($${availableAfterClose.toFixed(2)} available, need $${flipMargin.toFixed(2)})`,
        });
      }
    }

    const diff = opposite.side === 'LONG' ? markPx - opposite.entryPx : opposite.entryPx - markPx;
    const realizedPnlUsd = bookRealized(roundUsd(diff * closeSz));

    const remainingOppositeSz = roundSz(params.coin, opposite.sizeCoins - closeSz);
    if (remainingOppositeSz <= 0.00001) {
      open.splice(oppositeIdx, 1);
      if (flipSz > 0.00001) {
        open.unshift({
          coin: params.coin,
          side: params.side,
          sizeCoins: flipSz,
          entryPx: markPx,
          leverage: PAPER_LEVERAGE,
        });
      }
    } else {
      opposite.sizeCoins = remainingOppositeSz;
    }
    saveLedger();
    return result({
      ok: true,
      sizeCoins,
      notionalUsd: roundUsd(sizeCoins * markPx),
      realizedPnlUsd,
    });
  }

  // Margin is checked against every open position and its unrealized PnL
  const requiredMargin = roundUsd(notional / PAPER_LEVERAGE);
  if (requiredMargin > withdrawableUsd + 0.001) {
    return result({
      ok: false,
      error: `Insufficient margin ($${withdrawableUsd.toFixed(2)} available, need $${requiredMargin.toFixed(2)})`,
    });
  }

  const existing = open.find((s) => s.coin === params.coin && s.side === params.side);
  if (existing) {
    const totalSz = existing.sizeCoins + sizeCoins;
    existing.entryPx = (existing.entryPx * existing.sizeCoins + markPx * sizeCoins) / totalSz;
    existing.sizeCoins = roundSz(params.coin, totalSz);
  } else {
    open.unshift({
      coin: params.coin,
      side: params.side,
      sizeCoins,
      entryPx: markPx,
      leverage: PAPER_LEVERAGE,
    });
  }
  saveLedger();
  return result({ ok: true, sizeCoins, notionalUsd: roundUsd(sizeCoins * markPx) });
}

/** Back to $150 cash, no positions, no realized PnL. */
export function resetHyperliquidPaperAccount() {
  ledger = freshLedger();
  saveLedger();
}
