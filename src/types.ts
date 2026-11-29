export type HudScreen =
  | 'HOME'
  | 'LISTENING'
  | 'CONFIRM_ROUTE'
  | 'ROUTING'
  | 'LIVE_ODDS'
  | 'CONFIRM_BET'
  | 'CONFIRM_PERP'
  | 'POSITION_PICKER'
  | 'POSITION_DETAIL'
  | 'UNIFIED_ROI'
  | 'TELEGRAM_ALERTS';

export type GestureType =
  | 'SINGLE_TAP'
  | 'DOUBLE_TAP'
  | 'SWIPE_UP'
  | 'SWIPE_DOWN'
  | 'LONG_PRESS_START'
  | 'LONG_PRESS_END';

export interface TelegramAlert {
  id: number;
  from: string;
  text: string;
  ts: number;
}

export interface TelegramStatusSnapshot {
  configured: boolean;
  botTokenSet: boolean;
  chatIdSet: boolean;
  botUsername: string | null;
  sentCount: number;
  recentAlerts: TelegramAlert[];
}

export interface PolymarketMarket {
  id: string;
  slug: string;
  title: string;
  shortLabel: string;
  category: 'CRYPTO_5M' | 'CRYPTO_15M' | 'SPORTS' | 'MACRO';
  outcome: string;
  priceCents: number; // 1 - 99
  tokenId?: string;
  closesAtSec?: number;
  volumeUsd?: number;
  isLiveFeed: boolean;
}

export interface HyperliquidPosition {
  coin: string;
  side: 'LONG' | 'SHORT';
  sizeCoins: number;
  notionalUsd: number;
  entryPx: number;
  markPx: number;
  unrealizedPnl: number;
  roePct: number;
  leverage: number;
}

export interface PolymarketPosition {
  id: string;
  marketId: string;
  slug?: string;
  label: string;
  outcome: string;
  stakeUsd: number;
  shares: number;
  entryCents: number;
  currentCents: number;
  currentValueUsd: number;
  unrealizedPnl: number;
  roiPct: number;
  openedAtMs: number;
  closesAtSec?: number;
}

export interface RouteStepStatus {
  step: 1 | 2 | 3;
  label: string;
  detail: string;
  status: 'pending' | 'active' | 'done' | 'error';
  txReceipt?: string;
  latencyMs?: number;
}

export type VoiceIntent =
  | {
      type: 'ROUTE_FUNDS';
      amountUsd: number;
      from: 'hyperliquid' | 'polymarket';
      to: 'hyperliquid' | 'polymarket';
    }
  | { type: 'SHOW_ODDS' }
  | {
      type: 'PLACE_BET';
      amountUsd: number;
      // 'selected' = no asset recognised: the highlighted Live Odds row, or ask which market
      // 'eth' is recognised only so Jarvid can say bets are Bitcoin only
      marketQuery: 'btc' | 'eth' | 'selected';
      direction: 'UP' | 'DOWN';
      // Whether up/down was actually said (Live Odds follow-ups then switch to that side)
      directionSaid?: boolean;
    }
  | {
      type: 'PLACE_PERP';
      coin: 'ETH' | 'BTC';
      side: 'LONG' | 'SHORT';
      notionalUsd: number;
    }
  | {
      type: 'CLOSE_PERP';
      coin: 'ETH' | 'BTC';
    }
  | { type: 'SHOW_POSITIONS' }
  | { type: 'SHOW_UNIFIED' }
  | { type: 'SHOW_TELEGRAM' }
  | { type: 'SETTLE_BETS' }
  | { type: 'CHECK_PRICE'; asset: 'BTC' | 'ETH' | 'ALL' }
  | { type: 'UPDATE_AMOUNT'; amountUsd: number }
  | { type: 'SELECT_VENUE'; target: 'hyperliquid' | 'polymarket' | 'unified' | 'cancel' }
  | { type: 'CONVERSE'; mood: 'greet' | 'good' | 'tired' | 'status' | 'thanks' }
  | { type: 'CONFIRM' }
  | { type: 'CANCEL' }
  | { type: 'UNKNOWN'; raw: string };

export interface BridgeLogEntry {
  id: string;
  ts: string;
  source: 'G2_BRIDGE' | 'VOICE' | 'HYPERLIQUID' | 'POLYMARKET' | 'TELEGRAM';
  message: string;
}
