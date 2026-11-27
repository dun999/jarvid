import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PolymarketPosition } from '../src/types';
import { formatSignedNumber, roundUsd } from '../src/lib/balanceMath';
import { getLivePolymarketMarkets, resolvePolymarketMarketOutcome } from './polymarket';
import {
  executeHyperliquidPerpOrder,
  getHyperliquidState,
  resetHyperliquidDemoSession,
  routeHyperliquidToPolymarket,
} from './hyperliquid';
import { transcribeAudioBuffer, warmUpWhisperInBackground } from './stt';
import {
  getTelegramStatus,
  sendTelegramReceipt,
  startTelegramPolling,
} from './telegram';

const PORT = Number(process.env.PORT || 5174);
const SESSION_FILE = join(process.cwd(), '.cache', 'jarvid-session.json');

interface SyncedPolymarketSnapshot {
  balanceUsd: number;
  realizedPnl: number;
  realizedHlPnl: number;
  updatedAtMs: number;
  positions: PolymarketPosition[];
}

interface PersistedServerSession {
  totalRoutedUsdInSession: number;
  syncedPolymarket: SyncedPolymarketSnapshot;
}

function defaultPolymarketSnapshot(): SyncedPolymarketSnapshot {
  return {
    balanceUsd: 2.0,
    realizedPnl: 0,
    realizedHlPnl: 0,
    updatedAtMs: 0,
    positions: [],
  };
}

function sanitizePositions(raw: unknown): PolymarketPosition[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 12).map((p: any, idx: number) => {
    const stakeUsd = Math.max(0.01, roundUsd(Number(p?.stakeUsd ?? p?.currentValueUsd ?? 10)));
    const entryCents = Math.max(1, Math.min(99, Math.round(Number(p?.entryCents ?? p?.currentCents ?? 50))));
    const currentCents = Math.max(1, Math.min(99, Math.round(Number(p?.currentCents ?? entryCents))));
    const shares =
      typeof p?.shares === 'number' && Number.isFinite(p.shares) && p.shares > 0
        ? Number(p.shares.toFixed(2))
        : Number((stakeUsd / (entryCents / 100)).toFixed(2));
    const currentValueUsd =
      typeof p?.currentValueUsd === 'number' && Number.isFinite(p.currentValueUsd)
        ? roundUsd(Math.max(0, p.currentValueUsd))
        : roundUsd((shares * currentCents) / 100);
    const unrealizedPnl =
      typeof p?.unrealizedPnl === 'number' && Number.isFinite(p.unrealizedPnl)
        ? roundUsd(p.unrealizedPnl)
        : roundUsd(currentValueUsd - stakeUsd);
    const roiPct =
      typeof p?.roiPct === 'number' && Number.isFinite(p.roiPct)
        ? roundUsd(p.roiPct)
        : roundUsd((unrealizedPnl / stakeUsd) * 100);

    return {
      id: String(p?.id || `poly-sync-${idx}`).slice(0, 64),
      marketId: String(p?.marketId || p?.label || `mkt-${idx}`).slice(0, 80),
      slug: typeof p?.slug === 'string' ? p.slug.slice(0, 96) : undefined,
      label: String(p?.label || 'Bet').slice(0, 48),
      outcome: String(p?.outcome || 'Up').slice(0, 24),
      stakeUsd,
      shares,
      entryCents,
      currentCents,
      currentValueUsd,
      unrealizedPnl,
      roiPct,
      openedAtMs:
        typeof p?.openedAtMs === 'number' && Number.isFinite(p.openedAtMs)
          ? p.openedAtMs
          : Date.now(),
      closesAtSec:
        typeof p?.closesAtSec === 'number' && Number.isFinite(p.closesAtSec)
          ? p.closesAtSec
          : undefined,
    };
  });
}

function loadServerSession(): PersistedServerSession {
  const defaults: PersistedServerSession = {
    totalRoutedUsdInSession: 0,
    syncedPolymarket: defaultPolymarketSnapshot(),
  };
  try {
    if (!existsSync(SESSION_FILE)) return defaults;
    const parsed = JSON.parse(readFileSync(SESSION_FILE, 'utf8')) as Partial<PersistedServerSession>;
    const pm = parsed.syncedPolymarket;
    return {
      totalRoutedUsdInSession:
        typeof parsed.totalRoutedUsdInSession === 'number' &&
        Number.isFinite(parsed.totalRoutedUsdInSession)
          ? Math.max(0, roundUsd(parsed.totalRoutedUsdInSession))
          : 0,
      syncedPolymarket: pm
        ? {
            balanceUsd:
              typeof pm.balanceUsd === 'number' && Number.isFinite(pm.balanceUsd)
                ? Math.max(0, roundUsd(pm.balanceUsd))
                : 2.0,
            realizedPnl:
              typeof pm.realizedPnl === 'number' && Number.isFinite(pm.realizedPnl)
                ? roundUsd(pm.realizedPnl)
                : 0,
            realizedHlPnl:
              typeof pm.realizedHlPnl === 'number' && Number.isFinite(pm.realizedHlPnl)
                ? roundUsd(pm.realizedHlPnl)
                : 0,
            updatedAtMs:
              typeof pm.updatedAtMs === 'number' && Number.isFinite(pm.updatedAtMs)
                ? pm.updatedAtMs
                : 0,
            positions: sanitizePositions(pm.positions),
          }
        : defaultPolymarketSnapshot(),
    };
  } catch {
    return defaults;
  }
}

let { totalRoutedUsdInSession, syncedPolymarket } = loadServerSession();

function persistServerSession() {
  try {
    mkdirSync(dirname(SESSION_FILE), { recursive: true });
    writeFileSync(
      SESSION_FILE,
      JSON.stringify({ totalRoutedUsdInSession, syncedPolymarket }, null, 2),
      'utf8'
    );
  } catch {
    // Non-fatal if filesystem is read-only
  }
}

function computeHlEquityFromSnapshot(hl: {
  usdcBalance: number;
  positions: Array<{ isSimulatedFallback?: boolean; unrealizedPnl: number }>;
}): number {
  const simHlPnl = hl.positions
    .filter((p) => p.isSimulatedFallback)
    .reduce((sum, p) => sum + p.unrealizedPnl, 0);
  return roundUsd(Math.max(0, hl.usdcBalance + simHlPnl));
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
    },
  });
}

warmUpWhisperInBackground();
startTelegramPolling({
  getPortfolioSummary: async () => {
    const hl = await getHyperliquidState();
    const hlEquity = computeHlEquityFromSnapshot(hl);
    const polyValue = roundUsd(
      syncedPolymarket.positions.reduce((sum, p) => sum + p.currentValueUsd, 0)
    );
    const polyEquity = roundUsd(syncedPolymarket.balanceUsd + polyValue);
    const unifiedUsd = roundUsd(hlEquity + polyEquity);

    const hlLines =
      hl.positions.length > 0
        ? hl.positions.map(
            (p) =>
              `HL ${p.coin} ${p.side} ${p.leverage}x: ${formatSignedNumber(p.unrealizedPnl)} USD (${p.roePct.toFixed(1)}%)${p.isSimulatedFallback ? ' [SIM]' : ''}`
          )
        : ['HL: No open perps'];
    const polyLines =
      syncedPolymarket.positions.length > 0
        ? syncedPolymarket.positions.map(
            (p) =>
              `PM ${p.label} @ ${p.currentCents}c: $${p.currentValueUsd.toFixed(2)} (${formatSignedNumber(p.unrealizedPnl)} USD)`
          )
        : ['PM: No active bets'];
    return [
      `Unified Equity: $${unifiedUsd.toFixed(2)} (HL $${hlEquity.toFixed(2)} + PM $${polyEquity.toFixed(2)})`,
      `ETH $${hl.ethMidPx.toFixed(1)} | BTC $${hl.btcMidPx.toFixed(0)}`,
      ...hlLines,
      ...polyLines,
    ];
  },
  getOddsSummary: async () => {
    const mkts = await getLivePolymarketMarkets();
    return mkts.map((m) => `${m.shortLabel}: ${m.priceCents}c`);
  },
});

const server = Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  async fetch(req) {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(req.url);

    try {
      if (url.pathname === '/api/health') {
        return jsonResponse({ ok: true, service: 'jarvid-api', ts: Date.now() });
      }

      if (url.pathname === '/api/polymarket/markets' && req.method === 'GET') {
        const markets = await getLivePolymarketMarkets();
        return jsonResponse({ ok: true, markets });
      }

      if (url.pathname === '/api/polymarket/resolve' && req.method === 'GET') {
        const slug = url.searchParams.get('slug') || '';
        const outcome = url.searchParams.get('outcome') || 'Up';
        const resolution = await resolvePolymarketMarketOutcome(slug, outcome);
        return jsonResponse({ ok: true, ...resolution });
      }

      if (url.pathname === '/api/hyperliquid/state' && req.method === 'GET') {
        const state = await getHyperliquidState();
        return jsonResponse({ ok: true, state });
      }

      if (url.pathname === '/api/hyperliquid/route' && req.method === 'POST') {
        const body = (await req.json().catch(() => null)) as { amountUsd?: unknown } | null;
        const parsedAmount = Number(body?.amountUsd);
        if (!Number.isFinite(parsedAmount) || parsedAmount < 1) {
          return jsonResponse({ ok: false, error: 'amountUsd must be a number >= 1' }, 400);
        }
        const amountUsd = roundUsd(parsedAmount);
        const receipt = await routeHyperliquidToPolymarket(amountUsd);
        if (!receipt.ok) {
          const currentState = await getHyperliquidState(true);
          return jsonResponse(
            { ok: false, error: receipt.error || 'Routing failed', receipt, state: currentState },
            400
          );
        }
        if (receipt.mode === 'ONCHAIN_TESTNET') {
          totalRoutedUsdInSession = roundUsd(totalRoutedUsdInSession + amountUsd);
        }
        // Credit server-side canonical Polymarket ledger immediately so multi-tab / Telegram stay in sync
        syncedPolymarket = {
          ...syncedPolymarket,
          balanceUsd: roundUsd(syncedPolymarket.balanceUsd + amountUsd),
          updatedAtMs: Date.now(),
        };
        persistServerSession();
        const updatedState = await getHyperliquidState(true);
        const updatedHlEquity = computeHlEquityFromSnapshot(updatedState);
        void sendTelegramReceipt('Cross-Venue Route Settled', [
          `Amount: $${amountUsd.toFixed(2)} USDC (Hyperliquid -> Polymarket)`,
          `Mode: ${receipt.mode} (${receipt.latencyMs}ms, $0.00 fee)`,
          `HL Equity: $${updatedHlEquity.toFixed(2)}`,
        ]);
        return jsonResponse({
          ok: true,
          receipt,
          state: updatedState,
          portfolio: syncedPolymarket,
        });
      }

      if (url.pathname === '/api/hyperliquid/order' && req.method === 'POST') {
        const body = (await req.json().catch(() => null)) as {
          coin?: string;
          side?: string;
          notionalUsd?: unknown;
        } | null;
        const coin = body?.coin?.toUpperCase() === 'BTC' ? 'BTC' : 'ETH';
        const rawSide = body?.side?.toUpperCase();
        const side: 'LONG' | 'SHORT' | 'CLOSE' =
          rawSide === 'SHORT' ? 'SHORT' : rawSide === 'CLOSE' ? 'CLOSE' : 'LONG';
        const parsedNotional = Number(body?.notionalUsd ?? 20);
        if (side !== 'CLOSE' && (!Number.isFinite(parsedNotional) || parsedNotional < 10)) {
          return jsonResponse(
            { ok: false, error: 'Hyperliquid perp orders require at least $10 notional' },
            400
          );
        }
        const receipt = await executeHyperliquidPerpOrder({
          coin,
          side,
          notionalUsd: Number.isFinite(parsedNotional) ? parsedNotional : 20,
        });
        const updatedState = await getHyperliquidState(true);
        if (!receipt.ok) {
          return jsonResponse(
            { ok: false, error: receipt.error || 'Order failed', receipt, state: updatedState },
            400
          );
        }
        if (typeof receipt.realizedPnlUsd === 'number' && Number.isFinite(receipt.realizedPnlUsd)) {
          syncedPolymarket = {
            ...syncedPolymarket,
            realizedHlPnl: updatedState.isFundedOnChain
              ? roundUsd(syncedPolymarket.realizedHlPnl + receipt.realizedPnlUsd)
              : roundUsd(updatedState.realizedPnlUsd ?? syncedPolymarket.realizedHlPnl + receipt.realizedPnlUsd),
            updatedAtMs: Date.now(),
          };
          persistServerSession();
        }
        void sendTelegramReceipt('Hyperliquid Perp Executed', [
          `${receipt.side} ${receipt.coin} (${receipt.sizeCoins} @ ~$${receipt.fillPx.toFixed(2)})`,
          `Notional: $${receipt.notionalUsd.toFixed(2)} · Mode: ${receipt.mode}`,
          ...(typeof receipt.realizedPnlUsd === 'number' && Number.isFinite(receipt.realizedPnlUsd)
            ? [`Realized PnL: ${formatSignedNumber(receipt.realizedPnlUsd)} USD`]
            : []),
        ]);
        return jsonResponse({ ok: true, receipt, state: updatedState });
      }

      if (url.pathname === '/api/portfolio/state' && req.method === 'GET') {
        return jsonResponse({ ok: true, portfolio: syncedPolymarket });
      }

      if (url.pathname === '/api/portfolio/sync' && req.method === 'POST') {
        const body = (await req.json().catch(() => null)) as Partial<SyncedPolymarketSnapshot> | null;
        if (body && typeof body.balanceUsd === 'number' && Number.isFinite(body.balanceUsd)) {
          const incomingTs =
            typeof body.updatedAtMs === 'number' && Number.isFinite(body.updatedAtMs)
              ? body.updatedAtMs
              : Date.now();
          // Ignore stale client syncs older than the canonical server ledger (prevents fresh tabs clobbering routes)
          if (incomingTs >= syncedPolymarket.updatedAtMs) {
            syncedPolymarket = {
              balanceUsd: Math.max(0, roundUsd(body.balanceUsd)),
              realizedPnl:
                typeof body.realizedPnl === 'number' && Number.isFinite(body.realizedPnl)
                  ? roundUsd(body.realizedPnl)
                  : syncedPolymarket.realizedPnl,
              realizedHlPnl:
                typeof body.realizedHlPnl === 'number' && Number.isFinite(body.realizedHlPnl)
                  ? roundUsd(body.realizedHlPnl)
                  : syncedPolymarket.realizedHlPnl,
              updatedAtMs: incomingTs,
              positions: sanitizePositions(body.positions),
            };
            persistServerSession();
          }
        }
        return jsonResponse({ ok: true, portfolio: syncedPolymarket });
      }

      if (url.pathname === '/api/telegram/status' && req.method === 'GET') {
        return jsonResponse({ ok: true, telegram: getTelegramStatus() });
      }

      if (url.pathname === '/api/telegram/notify' && req.method === 'POST') {
        const body = (await req.json().catch(() => null)) as {
          title?: string;
          lines?: string[];
        } | null;
        const title = String(body?.title || 'Update').slice(0, 80);
        const lines = Array.isArray(body?.lines)
          ? body.lines.slice(0, 6).map((l) => String(l).slice(0, 140))
          : [];
        const result = await sendTelegramReceipt(title, lines);
        return jsonResponse(result);
      }

      if (url.pathname === '/api/telegram/test' && req.method === 'POST') {
        const result = await sendTelegramReceipt('Connection Verified', [
          'Even Realities G2 HUD linked to Telegram alerts.',
        ]);
        return jsonResponse(result, result.ok ? 200 : 400);
      }

      if (url.pathname === '/api/hyperliquid/reset' && req.method === 'POST') {
        const resetRes = await resetHyperliquidDemoSession(totalRoutedUsdInSession);
        syncedPolymarket = {
          balanceUsd: 2.0,
          realizedPnl: 0,
          realizedHlPnl: 0,
          updatedAtMs: Date.now(),
          positions: [],
        };
        totalRoutedUsdInSession = Math.max(
          0,
          roundUsd(totalRoutedUsdInSession - (resetRes.refundedUsd || 0))
        );
        persistServerSession();
        const updatedState = await getHyperliquidState(true);
        return jsonResponse({
          ok: true,
          refundedUsd: resetRes.refundedUsd,
          state: updatedState,
          portfolio: syncedPolymarket,
        });
      }

      if (url.pathname === '/api/stt' && req.method === 'POST') {
        const contentLength = Number(req.headers.get('content-length') || '0');
        if (contentLength > 10 * 1024 * 1024) {
          return jsonResponse({ ok: false, error: 'Audio payload too large (max 10MB)' }, 413);
        }
        const contentType = req.headers.get('content-type') || 'application/octet-stream';
        const arrayBuf = await req.arrayBuffer();
        if (arrayBuf.byteLength > 10 * 1024 * 1024) {
          return jsonResponse({ ok: false, error: 'Audio payload too large (max 10MB)' }, 413);
        }
        const result = await transcribeAudioBuffer(new Uint8Array(arrayBuf), contentType);
        return jsonResponse({ ok: true, ...result });
      }

      return jsonResponse({ ok: false, error: 'Not found' }, 404);
    } catch (err: any) {
      console.error('[API Error]', url.pathname, err);
      return jsonResponse(
        { ok: false, error: err?.message || 'Internal server error' },
        500
      );
    }
  },
});

console.log(`[Jarvid API] Listening on http://127.0.0.1:${server.port}`);
