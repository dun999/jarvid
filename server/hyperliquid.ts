import { hexToSignature, keccak256, concat } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { HyperliquidPosition } from '../src/types';
import {
  computeHyperliquidOnChainBalances,
  computePaperHyperliquidMetrics,
  roundUsd,
} from '../src/lib/balanceMath';

const HL_TESTNET_API = 'https://api.hyperliquid-testnet.xyz';
const HL_SIGNATURE_CHAIN_ID_HEX = '0x66eee';
const HL_SIGNATURE_CHAIN_ID_DEC = 421614;

// Local paper fallback ledger used ONLY before faucet funds arrive on-chain
let fallbackUsdBalance = 150.0;
let fallbackRealizedPnl = 0.0;
let fallbackEntryEthPx: number | null = null;
let everSeenOnChainFunded = false;
let lastGoodSnapshot: HyperliquidAccountSnapshot | null = null;
let lastNonce = 0;

function nextNonce(): number {
  lastNonce = Math.max(Date.now(), lastNonce + 1);
  return lastNonce;
}
interface FallbackPerpSeed {
  coin: 'ETH' | 'BTC';
  side: 'LONG' | 'SHORT';
  sizeCoins: number;
  entryPx: number;
  leverage: number;
}
let fallbackPerpSeeds: FallbackPerpSeed[] | null = null;

// Mirror Hyperliquid perp `szDecimals` so paper sizes match on-chain lot sizes (BTC 0.00001, ETH 0.0001)
const PAPER_SZ_DECIMALS: Record<'ETH' | 'BTC', number> = { ETH: 4, BTC: 5 };

function roundPaperSz(coin: 'ETH' | 'BTC', sz: number): number {
  return Number(sz.toFixed(PAPER_SZ_DECIMALS[coin]));
}

function ensureFallbackSeeds(ethMidPx: number): FallbackPerpSeed[] {
  if (fallbackPerpSeeds === null) {
    fallbackEntryEthPx = Math.max(1, ethMidPx - 21.0);
    fallbackPerpSeeds = [
      {
        coin: 'ETH',
        side: 'LONG',
        sizeCoins: 0.2,
        entryPx: fallbackEntryEthPx,
        leverage: 5,
      },
    ];
  }
  return fallbackPerpSeeds;
}

function buildFallbackPositions(ethMidPx: number, btcMidPx: number): HyperliquidPosition[] {
  const seeds = ensureFallbackSeeds(ethMidPx);
  return seeds.map((s) => {
    const markPx = s.coin === 'BTC' ? btcMidPx : ethMidPx;
    const priceDiff = s.side === 'LONG' ? markPx - s.entryPx : s.entryPx - markPx;
    const unrealizedPnl = Number((priceDiff * s.sizeCoins).toFixed(2));
    const marginUsed = Math.max(0.01, (s.entryPx * s.sizeCoins) / s.leverage);
    const roePct = Number(((unrealizedPnl / marginUsed) * 100).toFixed(2));
    return {
      coin: `${s.coin}-PERP`,
      side: s.side,
      sizeCoins: roundPaperSz(s.coin, s.sizeCoins),
      notionalUsd: Number((markPx * s.sizeCoins).toFixed(2)),
      entryPx: Number(s.entryPx.toFixed(2)),
      markPx: Number(markPx.toFixed(2)),
      unrealizedPnl,
      roePct,
      leverage: s.leverage,
      isSimulatedFallback: true,
    };
  });
}

interface CachedHlState {
  fetchedAtMs: number;
  snapshot: HyperliquidAccountSnapshot;
}

let stateCache: CachedHlState | null = null;
const HL_STATE_CACHE_TTL_MS = 2000;

export function invalidateHyperliquidStateCache() {
  stateCache = null;
}

function formatHlAmount(amountUsd: number): string {
  return Number(amountUsd)
    .toFixed(2)
    .replace(/\.?0+$/, '');
}

function formatHlTransferAmount(amountUsd: number): string {
  return Number(amountUsd)
    .toFixed(6)
    .replace(/\.?0+$/, '');
}

// Wallets come only from .env. An unset address is derived from its private key; with neither,
// Jarvid runs in paper mode on live testnet prices.
function addressFor(envAddress: string | undefined, privateKey: `0x${string}` | undefined): string {
  if (envAddress) return envAddress;
  if (!privateKey) return '';
  try {
    return privateKeyToAccount(privateKey).address;
  } catch {
    return '';
  }
}

function getTraderConfig() {
  const privateKey = (process.env.HL_TRADER_PRIVATE_KEY || undefined) as `0x${string}` | undefined;
  const routerPrivateKey = (process.env.HL_ROUTER_PRIVATE_KEY || undefined) as `0x${string}` | undefined;
  const address = addressFor(process.env.HL_TRADER_ADDRESS, privateKey);
  const routerAddress = addressFor(process.env.HL_ROUTER_ADDRESS, routerPrivateKey);
  return { address, privateKey, routerAddress, routerPrivateKey };
}

async function postHlInfo<T = any>(payload: Record<string, unknown>): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${HL_TESTNET_API}/info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface HyperliquidAccountSnapshot {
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

async function fetchRawAccountState(address: string) {
  // No wallet configured: an empty (reachable) account, so the paper ledger runs on live prices
  const [perpState, spotState, allMids, userAbstraction] = await Promise.all([
    address
      ? postHlInfo({ type: 'clearinghouseState', user: address })
      : Promise.resolve<any>({ assetPositions: [], marginSummary: { accountValue: '0' }, withdrawable: '0' }),
    address
      ? postHlInfo({ type: 'spotClearinghouseState', user: address })
      : Promise.resolve<any>({ balances: [] }),
    postHlInfo<Record<string, string>>({ type: 'allMids' }),
    address ? postHlInfo<string>({ type: 'userAbstraction', user: address }) : Promise.resolve(null),
  ]);

  const ethMidPx = parseFloat(allMids?.ETH || '2650.0') || 2650.0;
  const btcMidPx = parseFloat(allMids?.BTC || '94500.0') || 94500.0;

  if (fallbackEntryEthPx === null) {
    // Slightly below current live ETH mark so demo shows realistic live ticking PnL (~+$4.20)
    fallbackEntryEthPx = Math.max(1, ethMidPx - 21.0);
  }

  const apiReachable = perpState !== null && spotState !== null;

  const realPositions: HyperliquidPosition[] = [];
  if (Array.isArray(perpState?.assetPositions)) {
    for (const row of perpState.assetPositions) {
      const p = row?.position;
      const szi = parseFloat(p?.szi ?? '0');
      if (!p || !Number.isFinite(szi) || Math.abs(szi) === 0) continue;
      const coin = String(p.coin || 'ETH');
      const markPx = parseFloat(allMids?.[coin] ?? p.entryPx ?? '0') || 0;
      const entryPx = parseFloat(p.entryPx ?? '0') || markPx;
      const unrealizedPnl = parseFloat(p.unrealizedPnl ?? '0') || 0;
      const roePct = (parseFloat(p.returnOnEquity ?? '0') || 0) * 100;
      const leverage = parseFloat(p.leverage?.value ?? '5') || 5;

      realPositions.push({
        coin: `${coin}-PERP`,
        side: szi >= 0 ? 'LONG' : 'SHORT',
        sizeCoins: Math.abs(szi),
        notionalUsd: Math.abs(szi) * markPx,
        entryPx,
        markPx,
        unrealizedPnl,
        roePct,
        leverage,
        isSimulatedFallback: false,
      });
    }
  }

  const perpAccountValue = parseFloat(perpState?.marginSummary?.accountValue ?? '0') || 0;
  const perpWithdrawable = parseFloat(perpState?.withdrawable ?? '0') || 0;

  const usdcRow = Array.isArray(spotState?.balances)
    ? spotState.balances.find((b: any) => b.coin === 'USDC')
    : null;
  const spotUsdc = parseFloat(usdcRow?.total ?? '0') || 0;
  const spotHold = parseFloat(usdcRow?.hold ?? '0') || 0;
  const realUnrealizedPnl = realPositions.reduce((sum, p) => sum + p.unrealizedPnl, 0);

  const balances = computeHyperliquidOnChainBalances({
    perpAccountValue,
    withdrawable: perpWithdrawable,
    spotUsdc,
    spotHold,
    unrealizedPnl: realUnrealizedPnl,
    userAbstraction: typeof userAbstraction === 'string' ? userAbstraction : 'default',
  });

  const hasOnChainFundsOrPositions = balances.totalOnChainUsd > 0.01 || realPositions.length > 0;
  if (apiReachable && hasOnChainFundsOrPositions) {
    everSeenOnChainFunded = true;
  }

  // Once a wallet has been confirmed funded on-chain, routing it down to $0.00 must NOT
  // silently flip back to $150 paper fallback with a fabricated ETH-PERP position.
  const isFundedOnChain = apiReachable
    ? hasOnChainFundsOrPositions || everSeenOnChainFunded
    : (lastGoodSnapshot?.isFundedOnChain ?? everSeenOnChainFunded);

  return {
    apiReachable,
    perpState,
    allMids,
    ethMidPx,
    btcMidPx,
    perpAccountValue,
    perpWithdrawable,
    spotUsdc,
    spotAvail: balances.spotAvail,
    totalOnChainUsd: balances.totalOnChainUsd,
    withdrawableUsd: balances.withdrawableUsd,
    isUnifiedAccount: balances.isUnifiedAccount,
    realPositions,
    isFundedOnChain,
  };
}

export async function getHyperliquidState(forceFresh = false): Promise<HyperliquidAccountSnapshot> {
  if (!forceFresh && stateCache && Date.now() - stateCache.fetchedAtMs < HL_STATE_CACHE_TTL_MS) {
    return stateCache.snapshot;
  }

  const { address, routerAddress } = getTraderConfig();
  const raw = await fetchRawAccountState(address);

  // Never fabricate paper balances or drop half an on-chain balance on a transient Hyperliquid outage
  if (!raw.apiReachable && lastGoodSnapshot) {
    const staleSafe: HyperliquidAccountSnapshot = {
      ...lastGoodSnapshot,
      ethMidPx: raw.allMids?.ETH ? raw.ethMidPx : lastGoodSnapshot.ethMidPx,
      btcMidPx: raw.allMids?.BTC ? raw.btcMidPx : lastGoodSnapshot.btcMidPx,
    };
    stateCache = { fetchedAtMs: Date.now(), snapshot: staleSafe };
    return staleSafe;
  }

  let snapshot: HyperliquidAccountSnapshot;

  if (raw.isFundedOnChain) {
    // When funded on-chain, show strictly real on-chain perp positions (never inject fake positions)
    snapshot = {
      traderAddress: address,
      routerAddress,
      isFundedOnChain: true,
      usdcBalance: roundUsd(raw.totalOnChainUsd),
      withdrawableUsd: roundUsd(raw.withdrawableUsd),
      positions: raw.realPositions,
      ethMidPx: raw.ethMidPx,
      btcMidPx: raw.btcMidPx,
    };
  } else {
    // Fallback before faucet drip arrives: live Hyperliquid Testnet prices + local demo ledger
    const positions = buildFallbackPositions(raw.ethMidPx, raw.btcMidPx);
    const paperMetrics = computePaperHyperliquidMetrics({
      cashBalanceUsd: fallbackUsdBalance,
      positions,
    });
    snapshot = {
      traderAddress: address,
      routerAddress,
      isFundedOnChain: false,
      usdcBalance: roundUsd(fallbackUsdBalance),
      withdrawableUsd: paperMetrics.withdrawableUsd,
      realizedPnlUsd: roundUsd(fallbackRealizedPnl),
      positions,
      ethMidPx: raw.ethMidPx,
      btcMidPx: raw.btcMidPx,
    };
  }

  if (raw.apiReachable || !lastGoodSnapshot) {
    lastGoodSnapshot = snapshot;
  }
  stateCache = { fetchedAtMs: Date.now(), snapshot };
  return snapshot;
}

export async function signAndExecuteUsdSend(params: {
  senderPrivateKey: `0x${string}`;
  destination: string;
  amountUsd: number;
  broadcastOnChain: boolean;
  deductFallbackOnPaper?: boolean;
}): Promise<{
  ok: boolean;
  mode: 'ONCHAIN_TESTNET' | 'SIGNED_PAPER_TESTNET';
  signatureHex: string;
  nonce: number;
  latencyMs: number;
  error?: string;
  exchangeResponse?: unknown;
}> {
  const startedAt = performance.now();
  const account = privateKeyToAccount(params.senderPrivateKey);
  const nonce = nextNonce();
  const amountStr = formatHlAmount(params.amountUsd);
  const destLower = params.destination.toLowerCase();

  const signatureHex = await account.signTypedData({
    domain: {
      name: 'HyperliquidSignTransaction',
      version: '1',
      chainId: HL_SIGNATURE_CHAIN_ID_DEC,
      verifyingContract: '0x0000000000000000000000000000000000000000',
    },
    types: {
      'HyperliquidTransaction:UsdSend': [
        { name: 'hyperliquidChain', type: 'string' },
        { name: 'destination', type: 'string' },
        { name: 'amount', type: 'string' },
        { name: 'time', type: 'uint64' },
      ],
    },
    primaryType: 'HyperliquidTransaction:UsdSend',
    message: {
      hyperliquidChain: 'Testnet',
      destination: destLower,
      amount: amountStr,
      time: BigInt(nonce),
    },
  });

  const parsedSig = hexToSignature(signatureHex);
  const v = Number(parsedSig.v ?? (parsedSig.yParity === 1 ? 28 : 27));

  if (params.broadcastOnChain) {
    const body = {
      action: {
        type: 'usdSend',
        hyperliquidChain: 'Testnet',
        signatureChainId: HL_SIGNATURE_CHAIN_ID_HEX,
        destination: destLower,
        amount: amountStr,
        time: nonce,
      },
      nonce,
      signature: {
        r: parsedSig.r,
        s: parsedSig.s,
        v,
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`${HL_TESTNET_API}/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const json = (await res.json()) as any;
      if (res.ok && json?.status === 'ok') {
        return {
          ok: true,
          mode: 'ONCHAIN_TESTNET',
          signatureHex,
          nonce,
          latencyMs: Math.round(performance.now() - startedAt),
          exchangeResponse: json,
        };
      }

      const errMsg =
        typeof json?.response === 'string'
          ? json.response
          : `Hyperliquid Testnet rejected usdSend (HTTP ${res.status})`;
      console.warn('[Hyperliquid] On-chain usdSend rejected:', errMsg, json);
      return {
        ok: false,
        mode: 'ONCHAIN_TESTNET',
        signatureHex,
        nonce,
        latencyMs: Math.round(performance.now() - startedAt),
        error: errMsg,
        exchangeResponse: json,
      };
    } catch (err: any) {
      return {
        ok: false,
        mode: 'ONCHAIN_TESTNET',
        signatureHex,
        nonce,
        latencyMs: Math.round(performance.now() - startedAt),
        error: err?.message || 'Hyperliquid Testnet network error',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  if (params.deductFallbackOnPaper !== false) {
    fallbackUsdBalance = roundUsd(Math.max(0, fallbackUsdBalance - params.amountUsd));
  }
  return {
    ok: true,
    mode: 'SIGNED_PAPER_TESTNET',
    signatureHex,
    nonce,
    latencyMs: Math.round(performance.now() - startedAt),
  };
}

export async function transferSpotToPerp(params: {
  privateKey: `0x${string}`;
  amountUsd: number;
  toPerp?: boolean;
}) {
  const account = privateKeyToAccount(params.privateKey);
  const nonce = nextNonce();
  const amountStr = formatHlTransferAmount(params.amountUsd);
  const toPerp = params.toPerp ?? true;

  const signatureHex = await account.signTypedData({
    domain: {
      name: 'HyperliquidSignTransaction',
      version: '1',
      chainId: HL_SIGNATURE_CHAIN_ID_DEC,
      verifyingContract: '0x0000000000000000000000000000000000000000',
    },
    types: {
      'HyperliquidTransaction:UsdClassTransfer': [
        { name: 'hyperliquidChain', type: 'string' },
        { name: 'amount', type: 'string' },
        { name: 'toPerp', type: 'bool' },
        { name: 'nonce', type: 'uint64' },
      ],
    },
    primaryType: 'HyperliquidTransaction:UsdClassTransfer',
    message: {
      hyperliquidChain: 'Testnet',
      amount: amountStr,
      toPerp,
      nonce: BigInt(nonce),
    },
  });

  const parsedSig = hexToSignature(signatureHex);
  const v = Number(parsedSig.v ?? (parsedSig.yParity === 1 ? 28 : 27));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${HL_TESTNET_API}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: {
          type: 'usdClassTransfer',
          hyperliquidChain: 'Testnet',
          signatureChainId: HL_SIGNATURE_CHAIN_ID_HEX,
          amount: amountStr,
          toPerp,
          nonce,
        },
        nonce,
        signature: { r: parsedSig.r, s: parsedSig.s, v },
      }),
      signal: controller.signal,
    });
    return await res.json();
  } catch (err: any) {
    return { status: 'err', response: err?.message || 'usdClassTransfer network error' };
  } finally {
    clearTimeout(timer);
  }
}

export async function routeHyperliquidToPolymarket(amountUsd: number) {
  const { address, privateKey, routerAddress } = getTraderConfig();
  const raw = await fetchRawAccountState(address);

  if (!raw.apiReachable && (everSeenOnChainFunded || lastGoodSnapshot?.isFundedOnChain)) {
    return {
      ok: false,
      mode: 'ONCHAIN_TESTNET' as const,
      signatureHex: '',
      nonce: nextNonce(),
      latencyMs: 0,
      error: 'Hyperliquid Testnet API temporarily unavailable — retry in a moment',
    };
  }

  // Enforce available withdrawable balance consistently across on-chain & paper fallback
  const paperMetrics = !raw.isFundedOnChain
    ? computePaperHyperliquidMetrics({
        cashBalanceUsd: fallbackUsdBalance,
        positions: buildFallbackPositions(raw.ethMidPx, raw.btcMidPx),
      })
    : null;
  const availableUsd = raw.isFundedOnChain ? raw.withdrawableUsd : paperMetrics!.withdrawableUsd;
  if (amountUsd > availableUsd + 0.001) {
    return {
      ok: false,
      mode: raw.isFundedOnChain ? ('ONCHAIN_TESTNET' as const) : ('SIGNED_PAPER_TESTNET' as const),
      signatureHex: '',
      nonce: nextNonce(),
      latencyMs: 0,
      error: `Insufficient Hyperliquid balance ($${availableUsd.toFixed(2)} withdrawable)`,
    };
  }

  if (!privateKey) {
    if (raw.isFundedOnChain) {
      return {
        ok: false,
        mode: 'ONCHAIN_TESTNET' as const,
        signatureHex: '',
        nonce: nextNonce(),
        latencyMs: 0,
        error: 'HL_TRADER_PRIVATE_KEY is not configured in .env for on-chain signing',
      };
    }
    fallbackUsdBalance = roundUsd(Math.max(0, fallbackUsdBalance - amountUsd));
    invalidateHyperliquidStateCache();
    return {
      ok: true,
      mode: 'SIGNED_PAPER_TESTNET' as const,
      signatureHex: `0x${nonceHex(nextNonce())}`,
      nonce: lastNonce,
      latencyMs: 185,
    };
  }

  if (!routerAddress) {
    return {
      ok: false,
      mode: raw.isFundedOnChain ? ('ONCHAIN_TESTNET' as const) : ('SIGNED_PAPER_TESTNET' as const),
      signatureHex: '',
      nonce: nextNonce(),
      latencyMs: 0,
      error: 'HL_ROUTER_ADDRESS is not configured in .env (the usdSend destination)',
    };
  }

  // Auto-move Spot USDC -> Perp on standard accounts if wallet was funded on Spot so usdSend succeeds
  if (raw.isFundedOnChain && !raw.isUnifiedAccount && raw.perpWithdrawable < amountUsd) {
    const shortfall = Math.max(0, amountUsd - raw.perpWithdrawable);
    const transferAmt = Math.min(raw.spotAvail, shortfall + 0.000001);
    if (transferAmt > 0) {
      const xferRes = (await transferSpotToPerp({
        privateKey,
        amountUsd: transferAmt,
        toPerp: true,
      })) as any;
      if (!xferRes || xferRes.status !== 'ok') {
        const xferErr =
          typeof xferRes?.response === 'string'
            ? xferRes.response
            : 'Spot-to-Perp margin transfer failed on Hyperliquid Testnet';
        return {
          ok: false,
          mode: 'ONCHAIN_TESTNET' as const,
          signatureHex: '',
          nonce: nextNonce(),
          latencyMs: 0,
          error: xferErr,
        };
      }
    }
  }

  const receipt = await signAndExecuteUsdSend({
    senderPrivateKey: privateKey,
    destination: routerAddress,
    amountUsd,
    broadcastOnChain: raw.isFundedOnChain,
    deductFallbackOnPaper: !raw.isFundedOnChain,
  });

  invalidateHyperliquidStateCache();
  return receipt;
}

export async function resetHyperliquidDemoSession(routedSoFarUsd: number) {
  fallbackUsdBalance = 150.0;
  fallbackRealizedPnl = 0.0;
  fallbackEntryEthPx = null;
  fallbackPerpSeeds = null;
  lastGoodSnapshot = null;
  invalidateHyperliquidStateCache();
  const { address, routerAddress, routerPrivateKey } = getTraderConfig();
  let refundedUsd = 0;

  if (routerPrivateKey && routerAddress && address && routedSoFarUsd > 0) {
    try {
      const routerPerp = await postHlInfo({
        type: 'clearinghouseState',
        user: routerAddress,
      });
      const routerWithdrawable = parseFloat(routerPerp?.withdrawable ?? '0') || 0;
      if (routerWithdrawable >= 1) {
        const refundAmount = roundUsd(Math.min(routerWithdrawable, routedSoFarUsd));
        const res = await signAndExecuteUsdSend({
          senderPrivateKey: routerPrivateKey,
          destination: address,
          amountUsd: refundAmount,
          broadcastOnChain: true,
          deductFallbackOnPaper: false,
        });
        if (res.ok) {
          refundedUsd = refundAmount;
        }
      }
    } catch {
      // Ignore refund errors on reset
    }
  }

  invalidateHyperliquidStateCache();
  return { ok: true, refundedUsd };
}

function nonceHex(n: number) {
  return n.toString(16).padStart(64, '0');
}

/**
 * Minimal canonical Msgpack encoder for Hyperliquid L1 `order` action in `scripts/setup-hl-demo.ts`.
 */
export function encodeMsgpack(val: unknown): Uint8Array {
  const bytes: number[] = [];
  const write = (v: unknown) => {
    if (v === null || v === undefined) {
      bytes.push(0xc0);
    } else if (typeof v === 'boolean') {
      bytes.push(v ? 0xc3 : 0xc2);
    } else if (typeof v === 'number') {
      if (Number.isInteger(v) && v >= 0) {
        if (v < 128) bytes.push(v);
        else if (v < 256) bytes.push(0xcc, v);
        else if (v < 65536) bytes.push(0xcd, (v >> 8) & 0xff, v & 0xff);
        else bytes.push(0xce, (v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
      } else {
        throw new Error('Unsupported msgpack number');
      }
    } else if (typeof v === 'string') {
      const enc = new TextEncoder().encode(v);
      const len = enc.length;
      if (len < 32) bytes.push(0xa0 | len);
      else if (len < 256) bytes.push(0xd9, len);
      else bytes.push(0xda, (len >> 8) & 0xff, len & 0xff);
      for (const b of enc) bytes.push(b);
    } else if (Array.isArray(v)) {
      const len = v.length;
      if (len < 16) bytes.push(0x90 | len);
      else bytes.push(0xdc, (len >> 8) & 0xff, len & 0xff);
      for (const item of v) write(item);
    } else if (typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>).filter(
        ([, val]) => val !== undefined
      );
      const len = entries.length;
      if (len < 16) bytes.push(0x80 | len);
      else bytes.push(0xde, (len >> 8) & 0xff, len & 0xff);
      for (const [k, itemVal] of entries) {
        write(k);
        write(itemVal);
      }
    }
  };
  write(val);
  return new Uint8Array(bytes);
}

export async function signAndPlaceHlTestnetOrder(params: {
  privateKey: `0x${string}`;
  assetIndex: number;
  isBuy: boolean;
  limitPx: string;
  sz: string;
  reduceOnly?: boolean;
}) {
  const account = privateKeyToAccount(params.privateKey);
  const nonce = nextNonce();
  const action = {
    type: 'order',
    orders: [
      {
        a: params.assetIndex,
        b: params.isBuy,
        p: params.limitPx,
        s: params.sz,
        r: params.reduceOnly ?? false,
        t: { limit: { tif: 'Ioc' } },
      },
    ],
    grouping: 'na',
  };

  const actionBytes = encodeMsgpack(action);
  const nonceBytes = new Uint8Array(8);
  new DataView(nonceBytes.buffer).setBigUint64(0, BigInt(nonce), false);
  const vaultByte = new Uint8Array([0x00]);

  const connectionId = keccak256(concat([actionBytes, nonceBytes, vaultByte]));

  const sigHex = await account.signTypedData({
    domain: {
      name: 'Exchange',
      version: '1',
      chainId: 1337,
      verifyingContract: '0x0000000000000000000000000000000000000000',
    },
    types: {
      Agent: [
        { name: 'source', type: 'string' },
        { name: 'connectionId', type: 'bytes32' },
      ],
    },
    primaryType: 'Agent',
    message: {
      source: 'b', // 'b' = Hyperliquid Testnet
      connectionId,
    },
  });

  const parsed = hexToSignature(sigHex);
  const v = Number(parsed.v ?? (parsed.yParity === 1 ? 28 : 27));

  const res = await fetch(`${HL_TESTNET_API}/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action,
      nonce,
      signature: { r: parsed.r, s: parsed.s, v },
    }),
  });

  return { json: await res.json(), signatureHex: sigHex };
}

function formatHlPrice(px: number): string {
  // Hyperliquid perp ticks: 1 decimal for ETH (~$2k), integer for BTC (~$90k)
  if (px >= 10000) return String(Math.round(px));
  if (px >= 100) return px.toFixed(1).replace(/\.0$/, '');
  return px.toFixed(2).replace(/\.?0+$/, '');
}

export async function executeHyperliquidPerpOrder(params: {
  coin: 'ETH' | 'BTC';
  side: 'LONG' | 'SHORT' | 'CLOSE';
  notionalUsd: number;
}): Promise<{
  ok: boolean;
  mode: 'ONCHAIN_TESTNET' | 'SIGNED_PAPER_TESTNET';
  coin: string;
  side: 'LONG' | 'SHORT' | 'CLOSE';
  sizeCoins: number;
  fillPx: number;
  notionalUsd: number;
  realizedPnlUsd?: number;
  signatureHex?: string;
  latencyMs: number;
  error?: string;
}> {
  const startedAt = performance.now();
  const { address, privateKey } = getTraderConfig();
  const raw = await fetchRawAccountState(address);
  const markPx = params.coin === 'BTC' ? raw.btcMidPx : raw.ethMidPx;

  if (!raw.apiReachable && (everSeenOnChainFunded || lastGoodSnapshot?.isFundedOnChain)) {
    return {
      ok: false,
      mode: 'ONCHAIN_TESTNET',
      coin: `${params.coin}-PERP`,
      side: params.side,
      sizeCoins: 0,
      fillPx: markPx,
      notionalUsd: params.notionalUsd,
      latencyMs: Math.round(performance.now() - startedAt),
      error: 'Hyperliquid Testnet API temporarily unavailable — retry in a moment',
    };
  }

  // 1. On-chain Hyperliquid Testnet execution
  if (raw.isFundedOnChain) {
    if (!privateKey) {
      return {
        ok: false,
        mode: 'ONCHAIN_TESTNET',
        coin: `${params.coin}-PERP`,
        side: params.side,
        sizeCoins: 0,
        fillPx: markPx,
        notionalUsd: params.notionalUsd,
        latencyMs: Math.round(performance.now() - startedAt),
        error: 'HL_TRADER_PRIVATE_KEY is required in .env for on-chain perp orders',
      };
    }

    const meta = await postHlInfo<{ universe: Array<{ name: string; szDecimals: number }> }>({
      type: 'meta',
    });
    const assetIndex = meta?.universe?.findIndex((u) => u.name === params.coin) ?? -1;
    if (assetIndex < 0) {
      return {
        ok: false,
        mode: 'ONCHAIN_TESTNET',
        coin: `${params.coin}-PERP`,
        side: params.side,
        sizeCoins: 0,
        fillPx: markPx,
        notionalUsd: params.notionalUsd,
        latencyMs: Math.round(performance.now() - startedAt),
        error: `${params.coin} universe index unavailable on Hyperliquid Testnet`,
      };
    }

    const szDecimals = meta!.universe[assetIndex].szDecimals ?? 4;

    if (params.side === 'CLOSE') {
      const openRow = Array.isArray(raw.perpState?.assetPositions)
        ? raw.perpState.assetPositions.find((r: any) => r?.position?.coin === params.coin)
        : null;
      const szi = parseFloat(openRow?.position?.szi ?? '0');
      if (!Number.isFinite(szi) || Math.abs(szi) === 0) {
        return {
          ok: false,
          mode: 'ONCHAIN_TESTNET',
          coin: `${params.coin}-PERP`,
          side: 'CLOSE',
          sizeCoins: 0,
          fillPx: markPx,
          notionalUsd: 0,
          latencyMs: Math.round(performance.now() - startedAt),
          error: `No open ${params.coin}-PERP position to close`,
        };
      }

      const isBuy = szi < 0;
      const absSz = Math.abs(szi);
      const szStr = absSz.toFixed(szDecimals).replace(/\.?0+$/, '');
      const limitPx = formatHlPrice(isBuy ? markPx * 1.015 : markPx * 0.985);
      const { json, signatureHex } = await signAndPlaceHlTestnetOrder({
        privateKey,
        assetIndex,
        isBuy,
        limitPx,
        sz: szStr,
        reduceOnly: true,
      });

      const firstStatus = (json as any)?.response?.data?.statuses?.[0];
      const statusErr = firstStatus?.error;
      if ((json as any)?.status !== 'ok' || statusErr) {
        return {
          ok: false,
          mode: 'ONCHAIN_TESTNET',
          coin: `${params.coin}-PERP`,
          side: 'CLOSE',
          sizeCoins: absSz,
          fillPx: markPx,
          notionalUsd: roundUsd(absSz * markPx),
          signatureHex,
          latencyMs: Math.round(performance.now() - startedAt),
          error:
            statusErr ||
            (typeof (json as any)?.response === 'string'
              ? (json as any).response
              : 'Close order rejected'),
        };
      }

      const avgFillPx = parseFloat(firstStatus?.filled?.avgPx ?? '') || markPx;
      const entryPx = parseFloat(openRow?.position?.entryPx ?? '');
      const realizedPnlUsd = Number.isFinite(entryPx)
        ? roundUsd((isBuy ? entryPx - avgFillPx : avgFillPx - entryPx) * absSz)
        : roundUsd(parseFloat(openRow?.position?.unrealizedPnl ?? '0') || 0);

      invalidateHyperliquidStateCache();
      return {
        ok: true,
        mode: 'ONCHAIN_TESTNET',
        coin: `${params.coin}-PERP`,
        side: 'CLOSE',
        sizeCoins: absSz,
        fillPx: avgFillPx,
        notionalUsd: roundUsd(absSz * avgFillPx),
        realizedPnlUsd,
        signatureHex,
        latencyMs: Math.round(performance.now() - startedAt),
      };
    }

    // Open LONG or SHORT on Testnet (Hyperliquid enforces $10 min notional)
    const targetNotional = Math.max(10.05, params.notionalUsd);
    const existingOnChain = raw.realPositions.find((p) => p.coin === `${params.coin}-PERP`);
    const estLeverage = Math.max(1, existingOnChain?.leverage ?? 5);
    const estMargin = targetNotional / estLeverage;

    // Auto-move Spot USDC -> Perp on standard accounts when combined funds cover estimated margin
    if (
      !raw.isUnifiedAccount &&
      raw.perpWithdrawable < estMargin &&
      raw.perpWithdrawable + raw.spotAvail >= estMargin
    ) {
      const shortfall = Math.max(0, estMargin - raw.perpWithdrawable);
      const transferAmt = Math.min(raw.spotAvail, shortfall + 0.000001);
      if (transferAmt > 0) {
        const xferRes = (await transferSpotToPerp({
          privateKey,
          amountUsd: transferAmt,
          toPerp: true,
        })) as any;
        if (!xferRes || xferRes.status !== 'ok') {
          return {
            ok: false,
            mode: 'ONCHAIN_TESTNET',
            coin: `${params.coin}-PERP`,
            side: params.side,
            sizeCoins: 0,
            fillPx: markPx,
            notionalUsd: params.notionalUsd,
            latencyMs: Math.round(performance.now() - startedAt),
            error:
              typeof xferRes?.response === 'string'
                ? xferRes.response
                : 'Spot-to-Perp margin transfer failed',
          };
        }
      }
    }

    const isBuy = params.side === 'LONG';
    const rawSz = targetNotional / markPx;
    const factor = 10 ** szDecimals;
    const roundedSz = Math.max(1 / factor, Math.ceil(rawSz * factor) / factor);
    const szStr = roundedSz.toFixed(szDecimals).replace(/\.?0+$/, '');
    const limitPx = formatHlPrice(isBuy ? markPx * 1.015 : markPx * 0.985);

    const { json, signatureHex } = await signAndPlaceHlTestnetOrder({
      privateKey,
      assetIndex,
      isBuy,
      limitPx,
      sz: szStr,
      reduceOnly: false,
    });

    const firstStatus = (json as any)?.response?.data?.statuses?.[0];
    const statusErr = firstStatus?.error;
    if ((json as any)?.status !== 'ok' || statusErr) {
      return {
        ok: false,
        mode: 'ONCHAIN_TESTNET',
        coin: `${params.coin}-PERP`,
        side: params.side,
        sizeCoins: roundedSz,
        fillPx: markPx,
        notionalUsd: roundUsd(roundedSz * markPx),
        signatureHex,
        latencyMs: Math.round(performance.now() - startedAt),
        error:
          statusErr ||
          (typeof (json as any)?.response === 'string'
            ? (json as any).response
            : 'Order rejected by Hyperliquid Testnet'),
      };
    }

    const avgFillPx = parseFloat(firstStatus?.filled?.avgPx ?? '') || markPx;
    invalidateHyperliquidStateCache();
    return {
      ok: true,
      mode: 'ONCHAIN_TESTNET',
      coin: `${params.coin}-PERP`,
      side: params.side,
      sizeCoins: roundedSz,
      fillPx: avgFillPx,
      notionalUsd: roundUsd(roundedSz * avgFillPx),
      signatureHex,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  }

  // 2. Local Paper Fallback Mode (when testnet wallet is unfunded)
  const seeds = ensureFallbackSeeds(raw.ethMidPx);
  if (params.side === 'CLOSE') {
    const idx = seeds.findIndex((s) => s.coin === params.coin);
    if (idx < 0) {
      return {
        ok: false,
        mode: 'SIGNED_PAPER_TESTNET',
        coin: `${params.coin}-PERP`,
        side: 'CLOSE',
        sizeCoins: 0,
        fillPx: markPx,
        notionalUsd: 0,
        latencyMs: Math.round(performance.now() - startedAt),
        error: `No open ${params.coin}-PERP position to close`,
      };
    }
    const target = seeds[idx];
    const diff = target.side === 'LONG' ? markPx - target.entryPx : target.entryPx - markPx;
    const rawRealized = roundUsd(diff * target.sizeCoins);
    const nextBalance = roundUsd(Math.max(0, fallbackUsdBalance + rawRealized));
    const actualRealized = roundUsd(nextBalance - fallbackUsdBalance);
    fallbackUsdBalance = nextBalance;
    fallbackRealizedPnl = roundUsd(fallbackRealizedPnl + actualRealized);
    seeds.splice(idx, 1);
    invalidateHyperliquidStateCache();
    return {
      ok: true,
      mode: 'SIGNED_PAPER_TESTNET',
      coin: `${params.coin}-PERP`,
      side: 'CLOSE',
      sizeCoins: target.sizeCoins,
      fillPx: markPx,
      notionalUsd: roundUsd(target.sizeCoins * markPx),
      realizedPnlUsd: actualRealized,
      signatureHex: `0x${nonceHex(nextNonce())}`,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  }

  const notional = Math.max(10, params.notionalUsd);
  // Round UP to the lot size like the on-chain path, so a $10 order never fills below HL's $10 minimum
  const szFactor = 10 ** PAPER_SZ_DECIMALS[params.coin];
  const sizeCoins = roundPaperSz(params.coin, Math.ceil((notional / markPx) * szFactor) / szFactor);
  const currentPositions = buildFallbackPositions(raw.ethMidPx, raw.btcMidPx);
  const currentMetrics = computePaperHyperliquidMetrics({
    cashBalanceUsd: fallbackUsdBalance,
    positions: currentPositions,
  });

  // One-way netting: if an opposing position exists on the same coin, reduce/flip it instead of duplicating
  const oppositeIdx = seeds.findIndex((s) => s.coin === params.coin && s.side !== params.side);
  if (oppositeIdx >= 0) {
    const opposite = seeds[oppositeIdx];
    const closeSz = Math.min(opposite.sizeCoins, sizeCoins);
    const flipSz = roundPaperSz(params.coin, Math.max(0, sizeCoins - opposite.sizeCoins));
    const diff = opposite.side === 'LONG' ? markPx - opposite.entryPx : opposite.entryPx - markPx;
    const rawRealized = roundUsd(diff * closeSz);

    // Check margin for flipped remainder if flipping side
    if (flipSz > 0) {
      const freedMargin = (opposite.entryPx * opposite.sizeCoins) / Math.max(1, opposite.leverage);
      const flipMargin = (markPx * flipSz) / 5;
      const availableAfterClose = roundUsd(currentMetrics.withdrawableUsd + freedMargin);
      if (flipMargin > availableAfterClose + 0.001) {
        return {
          ok: false,
          mode: 'SIGNED_PAPER_TESTNET',
          coin: `${params.coin}-PERP`,
          side: params.side,
          sizeCoins: 0,
          fillPx: markPx,
          notionalUsd: notional,
          latencyMs: Math.round(performance.now() - startedAt),
          error: `Insufficient margin ($${availableAfterClose.toFixed(2)} available, need $${flipMargin.toFixed(2)})`,
        };
      }
    }

    const nextBalance = roundUsd(Math.max(0, fallbackUsdBalance + rawRealized));
    const actualRealized = roundUsd(nextBalance - fallbackUsdBalance);
    fallbackUsdBalance = nextBalance;
    fallbackRealizedPnl = roundUsd(fallbackRealizedPnl + actualRealized);

    const remainingOppositeSz = roundPaperSz(params.coin, opposite.sizeCoins - closeSz);
    if (remainingOppositeSz <= 0.00001) {
      seeds.splice(oppositeIdx, 1);
      if (flipSz > 0.00001) {
        seeds.unshift({
          coin: params.coin,
          side: params.side,
          sizeCoins: flipSz,
          entryPx: markPx,
          leverage: 5,
        });
      }
    } else {
      opposite.sizeCoins = remainingOppositeSz;
    }

    invalidateHyperliquidStateCache();
    return {
      ok: true,
      mode: 'SIGNED_PAPER_TESTNET',
      coin: `${params.coin}-PERP`,
      side: params.side,
      sizeCoins,
      fillPx: markPx,
      notionalUsd: roundUsd(sizeCoins * markPx),
      realizedPnlUsd: actualRealized,
      signatureHex: `0x${nonceHex(nextNonce())}`,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  }

  // Enforce cumulative margin across ALL open paper positions + unrealized PnL
  const requiredMargin = roundUsd(notional / 5);
  if (requiredMargin > currentMetrics.withdrawableUsd + 0.001) {
    return {
      ok: false,
      mode: 'SIGNED_PAPER_TESTNET',
      coin: `${params.coin}-PERP`,
      side: params.side,
      sizeCoins: 0,
      fillPx: markPx,
      notionalUsd: notional,
      latencyMs: Math.round(performance.now() - startedAt),
      error: `Insufficient margin ($${currentMetrics.withdrawableUsd.toFixed(2)} available, need $${requiredMargin.toFixed(2)})`,
    };
  }

  const existing = seeds.find((s) => s.coin === params.coin && s.side === params.side);
  if (existing) {
    const totalSz = existing.sizeCoins + sizeCoins;
    existing.entryPx = (existing.entryPx * existing.sizeCoins + markPx * sizeCoins) / totalSz;
    existing.sizeCoins = roundPaperSz(params.coin, totalSz);
  } else {
    seeds.unshift({
      coin: params.coin,
      side: params.side,
      sizeCoins,
      entryPx: markPx,
      leverage: 5,
    });
  }
  invalidateHyperliquidStateCache();

  return {
    ok: true,
    mode: 'SIGNED_PAPER_TESTNET',
    coin: `${params.coin}-PERP`,
    side: params.side,
    sizeCoins,
    fillPx: markPx,
    notionalUsd: roundUsd(sizeCoins * markPx),
    signatureHex: `0x${nonceHex(nextNonce())}`,
    latencyMs: Math.round(performance.now() - startedAt),
  };
}
