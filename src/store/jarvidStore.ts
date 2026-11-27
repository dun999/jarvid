import { create } from 'zustand';
import type {
  BridgeLogEntry,
  GestureType,
  HudScreen,
  HyperliquidPosition,
  PolymarketMarket,
  PolymarketPosition,
  RouteStepStatus,
  TelegramStatusSnapshot,
} from '../types';
import {
  apiUrl,
  fetchHyperliquidStateWithFallback,
  fetchPolymarketMarketsWithFallback,
  fetchServerPortfolioStateSafe,
  fetchTelegramStatusSafe,
  notifyTelegramSafe,
  resolvePolymarketOutcomeSafe,
  syncPortfolioSnapshotSafe,
} from '../lib/apiClient';
import {
  formatSignedNumber,
  resolvePaperPolymarketWin,
  roundUsd,
} from '../lib/balanceMath';
import { parseVoiceIntent } from '../lib/intentParser';
import { evenBridge, type HudRenderPayload } from '../lib/evenBridge';

export interface PendingBet {
  market: PolymarketMarket;
  amountUsd: number;
  shares: number;
  estPayoutUsd: number;
}

export interface PendingPerpOrder {
  coin: 'ETH' | 'BTC';
  side: 'LONG' | 'SHORT' | 'CLOSE';
  notionalUsd: number;
  estPx: number;
}

interface JarvidState {
  // Connection & Voice
  hudScreen: HudScreen;
  // Screen the user was on when push-to-talk started (voice follow-ups like "make it fifty",
  // "close it" or "yes" are parsed against it, and a failed capture returns to it)
  screenBeforeListening: HudScreen;
  g2Connected: boolean;
  backendConnected: boolean;
  bridgeModeLabel: string;
  isListening: boolean;
  isTranscribing: boolean;
  micLevel: number;
  lastTranscript: string;
  statusBanner: string | null;
  jarvidGreeting: string;
  greetingIndex: number;
  greetingPinnedUntilMs: number;

  // Navigation cursors for G2 ListContainerProperty & multi-position cycling
  listCursor: number;
  positionIndex: number;
  selectedPositionVenue: 'hyperliquid' | 'polymarket';

  // Hyperliquid Testnet state
  hlTraderAddress: string;
  hlRouterAddress: string;
  isHlFundedOnChain: boolean;
  hasLoadedHlState: boolean;
  hlBalanceUsd: number;
  hlWithdrawableUsd: number;
  realizedHlPnl: number;
  hlPositions: HyperliquidPosition[];
  ethMidPx: number;
  btcMidPx: number;

  // Polymarket Live + Paper state
  polyBalanceUsd: number;
  realizedPolyPnl: number;
  ledgerUpdatedAtMs: number;
  markets: PolymarketMarket[];
  polyPositions: PolymarketPosition[];

  // Staged actions
  pendingRouteUsd: number;
  isRoutingInFlight: boolean;
  routeSteps: RouteStepStatus[];
  pendingBet: PendingBet | null;
  pendingPerp: PendingPerpOrder | null;
  isPerpInFlight: boolean;

  // Telegram Bot integration
  telegramStatus: TelegramStatusSnapshot | null;
  dismissedTelegramAlertId: number;

  // Interactive web simulator drawer
  simulatorOpen: boolean;

  // Baseline for session ROI & Telemetry
  initialUnifiedBaselineUsd: number | null;
  logs: BridgeLogEntry[];

  // Actions
  initApp: () => Promise<void>;
  refreshLiveFeeds: () => Promise<void>;
  toggleListening: () => Promise<void>;
  runVoiceCommand: (transcript: string, sourceLabel?: string) => Promise<void>;
  handleGesture: (
    gesture: GestureType,
    reportedListIndex?: number,
    isHardwareListEvent?: boolean
  ) => Promise<void>;
  handleMenuAction: (itemId: number) => Promise<void>;
  setScreen: (screen: HudScreen) => void;
  selectPositionVenue: (venue: 'hyperliquid' | 'polymarket', openDetail?: boolean) => void;
  stageRouteTransfer: (amountUsd: number) => void;
  stageBetOnMarket: (market: PolymarketMarket, amountUsd?: number) => void;
  stagePerpOrder: (coin: 'ETH' | 'BTC', side: 'LONG' | 'SHORT' | 'CLOSE', notionalUsd?: number) => void;
  settleExpiredPolymarketBets: (manual?: boolean) => void;
  confirmActiveAction: () => Promise<void>;
  cancelActiveAction: () => void;
  dismissTelegramAlert: (alertId?: number) => void;
  simulateTelegramAlert: () => void;
  setSimulatorOpen: (open: boolean) => void;
  cycleGreeting: (manual?: boolean) => void;
  sendTestTelegram: () => Promise<void>;
  resetDemo: () => Promise<void>;
  addLog: (source: BridgeLogEntry['source'], message: string) => void;
}

const INITIAL_POLY_BALANCE = 2.0;
const PAPER_LEDGER_KEY = 'jarvid:paper-ledger:v1';

interface PersistedPaperLedger {
  polyBalanceUsd: number;
  realizedPolyPnl: number;
  realizedHlPnl: number;
  updatedAtMs: number;
  polyPositions: PolymarketPosition[];
  dismissedTelegramAlertId: number;
}

function loadPersistedPaperLedger(): PersistedPaperLedger {
  const defaults: PersistedPaperLedger = {
    polyBalanceUsd: INITIAL_POLY_BALANCE,
    realizedPolyPnl: 0,
    realizedHlPnl: 0,
    updatedAtMs: 0,
    polyPositions: [],
    dismissedTelegramAlertId: 0,
  };
  if (typeof window === 'undefined' || !window.localStorage) return defaults;
  try {
    const raw = window.localStorage.getItem(PAPER_LEDGER_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedPaperLedger>;
    return {
      polyBalanceUsd:
        typeof parsed.polyBalanceUsd === 'number' && Number.isFinite(parsed.polyBalanceUsd)
          ? Math.max(0, roundUsd(parsed.polyBalanceUsd))
          : INITIAL_POLY_BALANCE,
      realizedPolyPnl:
        typeof parsed.realizedPolyPnl === 'number' && Number.isFinite(parsed.realizedPolyPnl)
          ? roundUsd(parsed.realizedPolyPnl)
          : 0,
      realizedHlPnl:
        typeof parsed.realizedHlPnl === 'number' && Number.isFinite(parsed.realizedHlPnl)
          ? roundUsd(parsed.realizedHlPnl)
          : 0,
      updatedAtMs:
        typeof parsed.updatedAtMs === 'number' && Number.isFinite(parsed.updatedAtMs)
          ? parsed.updatedAtMs
          : 0,
      polyPositions: Array.isArray(parsed.polyPositions) ? parsed.polyPositions.slice(0, 12) : [],
      dismissedTelegramAlertId:
        typeof parsed.dismissedTelegramAlertId === 'number' &&
        Number.isFinite(parsed.dismissedTelegramAlertId)
          ? parsed.dismissedTelegramAlertId
          : 0,
    };
  } catch {
    return defaults;
  }
}

function savePersistedPaperLedger(ledger: PersistedPaperLedger) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PAPER_LEDGER_KEY, JSON.stringify(ledger));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function clearPersistedPaperLedger() {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(PAPER_LEDGER_KEY);
  } catch {
    // Ignore
  }
}

// A Telegram trade call only interrupts the lens while it is fresh; older calls stay in the inbox.
const TRADE_CALL_FRESH_MS = 10 * 60 * 1000;

function formatUsdShort(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

/**
 * Turns a Telegram message into the one-line ticket shown on the G2 lens — exactly what a 1-Tap
 * will stage for confirmation. Returns null for chatter that is not a trade call.
 */
export function describeTradeCall(text: string): string | null {
  const intent = parseVoiceIntent(text);
  switch (intent.type) {
    case 'PLACE_PERP':
      return `${intent.side} ${formatUsdShort(intent.notionalUsd)} ${intent.coin}-PERP | HL`;
    case 'CLOSE_PERP':
      return `CLOSE ${intent.coin}-PERP | HL`;
    case 'PLACE_BET': {
      const market =
        intent.marketQuery === 'btc'
          ? 'BTC 5m'
          : intent.marketQuery === 'eth'
            ? 'ETH 15m'
            : intent.marketQuery === 'psg'
              ? 'PSG'
              : 'top market';
      return `BET ${formatUsdShort(intent.amountUsd)} ${market} ${intent.direction} | PM`;
    }
    case 'ROUTE_FUNDS':
      // Reverse routing is not enabled, so it is not presented as an actionable call
      return intent.from === 'hyperliquid'
        ? `MOVE ${formatUsdShort(intent.amountUsd)} HL -> Polymarket`
        : null;
    default:
      return null;
  }
}

/** Newest unread, fresh, actionable Telegram trade call (chatter never interrupts the lens). */
export function getUnreadTelegramAlert(state: {
  telegramStatus: TelegramStatusSnapshot | null;
  dismissedTelegramAlertId: number;
}) {
  const nowMs = Date.now();
  const alerts = state.telegramStatus?.recentAlerts ?? [];
  return (
    alerts.find(
      (a) =>
        a.id > (state.dismissedTelegramAlertId ?? 0) &&
        nowMs - a.ts <= TRADE_CALL_FRESH_MS &&
        describeTradeCall(a.text) !== null
    ) ?? null
  );
}

function buildRouteSteps(amountUsd: number): RouteStepStatus[] {
  return [
    {
      step: 1,
      label: 'Sign EIP-712 usdSend',
      detail: `Hyperliquid Testnet (0x66eee) · $${amountUsd.toFixed(2)} USDC`,
      status: 'pending',
    },
    {
      step: 2,
      label: 'Intent Router Settlement',
      detail: 'Instant zero-fee L1 transfer (~300ms)',
      status: 'pending',
    },
    {
      step: 3,
      label: 'Credit Polymarket Balance',
      detail: `+$${amountUsd.toFixed(2)} USDC available for live markets`,
      status: 'pending',
    },
  ];
}

function getTimeAwareGreetings(): string[] {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) {
    return [
      "Welcome back! How's your morning, sir?",
      'Good morning, sir. Markets are steady.',
      'BTC 5m odds are live — want to check?',
      'All venues synced, sir. Just say the word.',
    ];
  }
  if (hr >= 12 && hr < 18) {
    return [
      "Welcome back! How's your day, sir?",
      'Good afternoon, sir. Desks are live.',
      'BTC 5m odds are ticking — want a look?',
      'Hyperliquid & Polymarket synced, sir.',
    ];
  }
  if (hr >= 18 && hr < 23) {
    return [
      "Welcome back! How's your evening, sir?",
      "Good evening, sir. How's your day?",
      'BTC 5m odds are live — ready for a move?',
      'Standing by on Even G2, sir.',
    ];
  }
  return [
    'Welcome back, sir. Late session tonight?',
    'Markets never sleep — standing by, sir.',
    'BTC 5m odds are live — want to check?',
    "How's your night going, sir?",
  ];
}

function formatCountdown(closesAtSec?: number): string {
  if (!closesAtSec) return 'Live';
  const diff = Math.max(0, closesAtSec - Math.floor(Date.now() / 1000));
  const mins = Math.floor(diff / 60);
  const secs = diff % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function computePortfolioTotals(state: {
  hlBalanceUsd: number;
  hlPositions: HyperliquidPosition[];
  realizedHlPnl?: number;
  polyBalanceUsd: number;
  polyPositions: PolymarketPosition[];
  realizedPolyPnl?: number;
  initialUnifiedBaselineUsd: number | null;
}) {
  const openHlPnl = roundUsd(state.hlPositions.reduce((sum, p) => sum + p.unrealizedPnl, 0));
  const realizedHlPnl = roundUsd(state.realizedHlPnl ?? 0);
  const hlPnl = roundUsd(openHlPnl + realizedHlPnl);
  // Real Hyperliquid on-chain positions already have their unrealizedPnl reflected inside
  // marginSummary.accountValue (hlBalanceUsd). Only simulated fallback positions sit outside it.
  const simHlPnl = roundUsd(
    state.hlPositions
      .filter((p) => p.isSimulatedFallback)
      .reduce((sum, p) => sum + p.unrealizedPnl, 0)
  );
  const hlEquity = roundUsd(Math.max(0, state.hlBalanceUsd + simHlPnl));

  const polyValue = roundUsd(state.polyPositions.reduce((sum, p) => sum + p.currentValueUsd, 0));
  const openPolyPnl = roundUsd(state.polyPositions.reduce((sum, p) => sum + p.unrealizedPnl, 0));
  const polyPnl = roundUsd(openPolyPnl + roundUsd(state.realizedPolyPnl ?? 0));
  const polyEquity = roundUsd(state.polyBalanceUsd + polyValue);

  const unifiedUsd = roundUsd(hlEquity + polyEquity);
  const totalLivePnl = roundUsd(hlPnl + polyPnl);
  const costBasis = Math.max(1, roundUsd(unifiedUsd - totalLivePnl));
  const base = state.initialUnifiedBaselineUsd ?? costBasis;
  const roiPct = roundUsd((totalLivePnl / Math.max(1, base)) * 100);

  return {
    unifiedUsd,
    hlEquity,
    hlPnl,
    openHlPnl,
    polyEquity,
    polyValue,
    polyPnl,
    openPolyPnl,
    totalLivePnl,
    roiPct,
  };
}

export function buildHudPayload(state: JarvidState): HudRenderPayload {
  const totals = computePortfolioTotals(state);
  const sign = formatSignedNumber;
  const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 3)}...`);

  switch (state.hudScreen) {
    case 'HOME': {
      const totalPos = state.hlPositions.length + state.polyPositions.length;
      const unreadTg = getUnreadTelegramAlert(state);
      if (unreadTg) {
        // Read: the ticket Jarvid understood + the original words. Write: 1-Tap review, 2-Tap skip.
        return {
          mode: 'TEXT',
          lines: [
            clip(`TG CALL | ${unreadTg.from}`, 34),
            clip(describeTradeCall(unreadTg.text) ?? unreadTg.text, 38),
            clip(`"${unreadTg.text}"`, 38),
            `[1-Tap] Review  [2-Tap] Skip`,
          ],
        };
      }
      return {
        mode: 'TEXT',
        lines: [
          `JARVID | $${totals.unifiedUsd.toFixed(2)} (${sign(totals.roiPct)}%)`,
          clip(state.jarvidGreeting, 38),
          `HL $${totals.hlEquity.toFixed(2)} | PM $${totals.polyEquity.toFixed(2)} | ${totalPos} pos`,
          `[1-Tap/Hold] Speak  [Swipe] Browse`,
        ],
      };
    }

    case 'LISTENING':
      if (state.isTranscribing) {
        return {
          mode: 'TEXT',
          lines: [
            `JARVID | Thinking...`,
            `Transcribing your command...`,
            `Local Whisper 16kHz PCM`,
            `[2-Tap] Cancel`,
          ],
        };
      }
      return {
        mode: 'TEXT',
        lines: [
          `JARVID | Listening...`,
          state.lastTranscript
            ? `"${clip(state.lastTranscript, 34)}"`
            : `Listening, sir - what's the move?`,
          `Route, perps, odds, price, or TG`,
          `[1-Tap/Rel] Done  [2-Tap] Cancel`,
        ],
      };

    case 'CONFIRM_ROUTE':
      return {
        mode: 'TEXT',
        lines: [
          `ROUTE | $${state.pendingRouteUsd.toFixed(2)} -> Polymarket`,
          `Hyperliquid Testnet -> Polymarket`,
          clip(state.statusBanner || `EIP-712 usdSend ($0 fee, ~0.3s)`, 38),
          `[1-Tap] Confirm  [2-Tap] Cancel`,
        ],
      };

    case 'ROUTING': {
      const errorStep = state.routeSteps.find((s) => s.status === 'error');
      const activeStep =
        errorStep ||
        state.routeSteps.find((s) => s.status === 'active') ||
        state.routeSteps[state.routeSteps.length - 1];
      const allDone =
        state.routeSteps.length > 0 && state.routeSteps.every((s) => s.status === 'done');
      return {
        mode: 'TEXT',
        lines: [
          errorStep
            ? `ROUTE HALTED | Check Balance`
            : allDone
              ? `SETTLED | +$${state.pendingRouteUsd.toFixed(2)} Polymarket`
              : `ROUTING | $${state.pendingRouteUsd.toFixed(2)} -> PM...`,
          activeStep ? clip(`[${activeStep.step}/3] ${activeStep.label}`, 38) : 'Processing...',
          errorStep
            ? clip(errorStep.detail, 38)
            : `HL $${totals.hlEquity.toFixed(2)} | PM $${totals.polyEquity.toFixed(2)}`,
          errorStep
            ? `[2-Tap] Back to Home`
            : allDone
              ? `[1-Tap] Live Odds  [2-Tap] Home`
              : `Settling intent...`,
        ],
      };
    }

    case 'LIVE_ODDS': {
      // 2-container layout: compact <=34-char header updates flicker-free via textContainerUpgrade;
      // list rows hold market labels + cents so scrolling cursor is never reset on timer ticks.
      const btcMkt = state.markets.find((m) => m.category === 'CRYPTO_5M');
      const ethMkt = state.markets.find((m) => m.category === 'CRYPTO_15M');
      const headerParts = ['ODDS'];
      if (btcMkt?.closesAtSec) headerParts.push(`BTC ${formatCountdown(btcMkt.closesAtSec)}`);
      if (ethMkt?.closesAtSec) headerParts.push(`ETH ${formatCountdown(ethMkt.closesAtSec)}`);
      // Fallback (non-live) odds are flagged SIM so simulated prices are never mistaken for the CLOB
      const items = state.markets.map(
        (m) => `${m.shortLabel}  ${m.priceCents}c${m.isLiveFeed ? '' : ' SIM'}`
      );

      return {
        mode: 'LIST',
        headerText: headerParts.join(' | '),
        items: items.length > 0 ? items : ['Loading live Polymarket odds...'],
        selectedIndex: state.listCursor,
        interactiveTextScroll: true,
      };
    }

    case 'CONFIRM_BET': {
      const bet = state.pendingBet;
      if (!bet) {
        return { mode: 'TEXT', lines: ['BET | None Staged', '[2-Tap] Back'] };
      }
      return {
        mode: 'TEXT',
        lines: [
          `BET | ${clip(bet.market.shortLabel, 24)}`,
          `$${bet.amountUsd.toFixed(2)} @ ${bet.market.priceCents}c -> $${bet.estPayoutUsd.toFixed(2)} max`,
          clip(
            state.statusBanner ||
              `${bet.shares.toFixed(1)} shares | ${bet.market.isLiveFeed ? 'Live CLOB' : 'SIM odds'}`,
            38
          ),
          `[1-Tap] Place Bet  [2-Tap] Cancel`,
        ],
      };
    }

    case 'CONFIRM_PERP': {
      const perp = state.pendingPerp;
      if (!perp) {
        return { mode: 'TEXT', lines: ['HL PERP | None Staged', '[2-Tap] Back'] };
      }
      const actionLine =
        perp.side === 'CLOSE'
          ? `Close @ ~$${perp.estPx.toFixed(2)} (reduce-only)`
          : `$${perp.notionalUsd.toFixed(2)} @ ~$${perp.estPx.toFixed(2)} IOC`;
      return {
        mode: 'TEXT',
        lines: [
          `HL PERP | ${perp.side} ${perp.coin}-PERP`,
          actionLine,
          clip(
            state.statusBanner ||
              (state.isHlFundedOnChain
                ? `EIP-712 order on HL Testnet`
                : `Signed Testnet paper perp`),
            38
          ),
          `[1-Tap] Execute  [2-Tap] Cancel`,
        ],
      };
    }

    case 'POSITION_PICKER': {
      const hlPos = state.hlPositions[0];
      const polyPos = state.polyPositions[0];
      const hlSummaryLabel =
        state.hlPositions.length > 1
          ? `${state.hlPositions.length} perps`
          : hlPos?.coin;
      const polySummaryLabel =
        state.polyPositions.length > 1
          ? `${state.polyPositions.length} bets`
          : polyPos?.label;
      const items = [
        hlPos
          ? `Hyperliquid (${hlSummaryLabel} ${sign(totals.hlPnl)} USD${hlPos.isSimulatedFallback ? ' SIM' : ''})`
          : `Hyperliquid ($${totals.hlEquity.toFixed(2)})`,
        polyPos
          ? `Polymarket (${polySummaryLabel} ${sign(totals.polyPnl)} USD)`
          : `Polymarket ($${totals.polyEquity.toFixed(2)})`,
        `Unified Balances + ROI (${sign(totals.roiPct)}%)`,
        `Cancel`,
      ];
      return {
        mode: 'LIST',
        headerText: 'POSITIONS | PICK VENUE',
        items,
        selectedIndex: state.listCursor,
      };
    }

    case 'POSITION_DETAIL': {
      if (state.selectedPositionVenue === 'hyperliquid') {
        const list = state.hlPositions;
        const idx = list.length > 0 ? Math.min(state.positionIndex, list.length - 1) : 0;
        const p = list[idx];
        const simTag = p?.isSimulatedFallback ? ' SIM' : '';
        const paging = list.length > 1 ? ` ${idx + 1}/${list.length}` : '';
        return {
          mode: 'TEXT',
          lines: p
            ? [
                clip(`HL | ${p.coin} ${p.side} ${p.leverage}x${simTag}${paging}`, 34),
                `Entry $${p.entryPx.toFixed(1)} | Mark $${p.markPx.toFixed(1)}`,
                `PnL ${sign(p.unrealizedPnl)} USD (${sign(p.roePct)}%)`,
                list.length > 1
                  ? `[Swipe] Next [1-Tap] Close [2-Tap] Home`
                  : `[Swipe] Card [1-Tap] Close [2-Tap] Home`,
              ]
            : [
                `HL | TESTNET ACCOUNT`,
                `Withdrawable: $${state.hlWithdrawableUsd.toFixed(2)} USDC`,
                `No open perpetual positions`,
                `[Swipe] Card [1-Tap] Long [2-Tap] Home`,
              ],
        };
      } else {
        const list = state.polyPositions;
        const idx = list.length > 0 ? Math.min(state.positionIndex, list.length - 1) : 0;
        const p = list[idx];
        const paging = list.length > 1 ? ` ${idx + 1}/${list.length}` : '';
        const isExpired = Boolean(p?.closesAtSec && p.closesAtSec <= Math.floor(Date.now() / 1000));
        const expiredTag = isExpired ? ' CLOSED' : '';
        return {
          mode: 'TEXT',
          lines: p
            ? [
                clip(`PM | ${p.label.toUpperCase()}${expiredTag}${paging}`, 34),
                `Entry ${p.entryCents}c | Live ${p.currentCents}c (${p.shares.toFixed(1)} sh)`,
                `Value $${p.currentValueUsd.toFixed(2)} (${sign(p.unrealizedPnl)} / ${sign(p.roiPct)}%)`,
                isExpired
                  ? `[Swipe] Card [1-Tap] Settle [2-Tap] Home`
                  : list.length > 1
                    ? `[Swipe] Next [1-Tap] Odds [2-Tap] Home`
                    : `[Swipe] Card [1-Tap] Odds [2-Tap] Home`,
              ]
            : [
                `PM | PAPER ACCOUNT`,
                `Available: $${state.polyBalanceUsd.toFixed(2)} USDC`,
                `No active prediction bets`,
                state.polyBalanceUsd < 10
                  ? `[Swipe] Card [1-Tap] Route [2-Tap] Home`
                  : `[Swipe] Card [1-Tap] Odds [2-Tap] Home`,
              ],
        };
      }
    }

    case 'UNIFIED_ROI':
      return {
        mode: 'TEXT',
        lines: [
          `PORTFOLIO | $${totals.unifiedUsd.toFixed(2)} (${sign(totals.roiPct)}%)`,
          `HL: $${totals.hlEquity.toFixed(2)} (${sign(totals.hlPnl)} USD)`,
          `PM: $${totals.polyEquity.toFixed(2)} (${sign(totals.polyPnl)} USD)`,
          `[Swipe] Card [1-Tap] Mic [2-Tap] Home`,
        ],
      };

    case 'TELEGRAM_ALERTS': {
      const alerts = state.telegramStatus?.recentAlerts ?? [];
      if (alerts.length > 0) {
        return {
          mode: 'LIST',
          headerText: `TELEGRAM (${alerts.length}) | 1-TAP REVIEW`,
          items: alerts.map((a) => `${a.from}: ${a.text}`),
          selectedIndex: state.listCursor,
        };
      }
      const tg = state.telegramStatus;
      return {
        mode: 'TEXT',
        lines: [
          clip(
            `TELEGRAM | ${tg?.configured ? tg.botUsername || 'LINKED' : tg?.botTokenSet ? 'SEND /START' : 'OFF'}`,
            34
          ),
          tg?.configured
            ? `Linked | ${tg.sentCount} receipt${tg.sentCount === 1 ? '' : 's'} pushed`
            : tg?.botTokenSet
              ? `Send /start to ${tg.botUsername || 'bot'} to link`
              : `Set TELEGRAM_BOT_TOKEN in .env`,
          tg?.configured
            ? `Send any intent in TG to stage here`
            : `Pushes receipts & relays chat signals`,
          `[1-Tap] Speak  [2-Tap] Home`,
        ],
      };
    }
  }
}

let isRefreshingFeeds = false;
let stateEpoch = 0;

function bumpStateEpoch(): number {
  stateEpoch += 1;
  return stateEpoch;
}

function syncHud(get: () => JarvidState) {
  const payload = buildHudPayload(get());
  void evenBridge.render(payload);
}

function persistAndSyncPaperLedger(
  get: () => JarvidState,
  set?: (partial: Partial<JarvidState>) => void,
  touchTimestamp = true
) {
  const s = get();
  const updatedAtMs = touchTimestamp ? Math.max(Date.now(), s.ledgerUpdatedAtMs + 1) : s.ledgerUpdatedAtMs;
  if (touchTimestamp && set && updatedAtMs !== s.ledgerUpdatedAtMs) {
    set({ ledgerUpdatedAtMs: updatedAtMs });
  }
  savePersistedPaperLedger({
    polyBalanceUsd: s.polyBalanceUsd,
    realizedPolyPnl: s.realizedPolyPnl,
    realizedHlPnl: s.realizedHlPnl,
    updatedAtMs,
    polyPositions: s.polyPositions,
    dismissedTelegramAlertId: s.dismissedTelegramAlertId,
  });
  void syncPortfolioSnapshotSafe({
    balanceUsd: s.polyBalanceUsd,
    realizedPnl: s.realizedPolyPnl,
    realizedHlPnl: s.realizedHlPnl,
    updatedAtMs,
    positions: s.polyPositions,
  });
}

const initialLedger = loadPersistedPaperLedger();

function screenToReturnTo(state: { screenBeforeListening: HudScreen }): HudScreen {
  return state.screenBeforeListening === 'LISTENING' ? 'HOME' : state.screenBeforeListening;
}

export const useJarvidStore = create<JarvidState>((set, get) => ({
  hudScreen: 'HOME',
  screenBeforeListening: 'HOME',
  g2Connected: false,
  backendConnected: true,
  bridgeModeLabel: 'Connecting...',
  isListening: false,
  isTranscribing: false,
  micLevel: 0,
  lastTranscript: '',
  statusBanner: null,
  jarvidGreeting: getTimeAwareGreetings()[0],
  greetingIndex: 0,
  greetingPinnedUntilMs: 0,

  listCursor: 0,
  positionIndex: 0,
  selectedPositionVenue: 'hyperliquid',

  // Replaced by the backend's configured wallets on first sync. VITE_HL_* only matter for a
  // standalone .ehpk that reads Hyperliquid directly without the backend.
  hlTraderAddress: String((import.meta as any).env?.VITE_HL_TRADER_ADDRESS || ''),
  hlRouterAddress: String((import.meta as any).env?.VITE_HL_ROUTER_ADDRESS || ''),
  isHlFundedOnChain: false,
  hasLoadedHlState: false,
  hlBalanceUsd: 150.0,
  hlWithdrawableUsd: 150.0,
  realizedHlPnl: initialLedger.realizedHlPnl,
  hlPositions: [],
  ethMidPx: 2650,
  btcMidPx: 94500,

  polyBalanceUsd: initialLedger.polyBalanceUsd,
  realizedPolyPnl: initialLedger.realizedPolyPnl,
  ledgerUpdatedAtMs: initialLedger.updatedAtMs,
  markets: [],
  polyPositions: initialLedger.polyPositions,

  pendingRouteUsd: 10,
  isRoutingInFlight: false,
  routeSteps: [],
  pendingBet: null,
  pendingPerp: null,
  isPerpInFlight: false,

  telegramStatus: null,
  dismissedTelegramAlertId: initialLedger.dismissedTelegramAlertId,
  simulatorOpen: false,

  initialUnifiedBaselineUsd: null,
  logs: [],

  addLog: (source, message) => {
    const ts = new Date().toLocaleTimeString('en-GB', { hour12: false });
    set((s) => ({
      logs: [{ id: `${Date.now()}-${Math.random()}`, ts, source, message }, ...s.logs].slice(0, 25),
    }));
  },

  initApp: async () => {
    // Reconcile against canonical server session ledger BEFORE syncing so fresh tabs / simulator
    // WebViews adopt routed Polymarket funds instead of clobbering server state with default $2.00
    const serverPortfolio = await fetchServerPortfolioStateSafe();
    const cur = get();
    if (serverPortfolio && serverPortfolio.updatedAtMs > cur.ledgerUpdatedAtMs) {
      set({
        polyBalanceUsd: serverPortfolio.balanceUsd,
        realizedPolyPnl: serverPortfolio.realizedPnl,
        realizedHlPnl: serverPortfolio.realizedHlPnl,
        polyPositions: serverPortfolio.positions,
        ledgerUpdatedAtMs: serverPortfolio.updatedAtMs,
      });
      savePersistedPaperLedger({
        polyBalanceUsd: serverPortfolio.balanceUsd,
        realizedPolyPnl: serverPortfolio.realizedPnl,
        realizedHlPnl: serverPortfolio.realizedHlPnl,
        updatedAtMs: serverPortfolio.updatedAtMs,
        polyPositions: serverPortfolio.positions,
        dismissedTelegramAlertId: cur.dismissedTelegramAlertId,
      });
    } else if (cur.ledgerUpdatedAtMs > 0 || !serverPortfolio || serverPortfolio.updatedAtMs === 0) {
      persistAndSyncPaperLedger(get, set, false);
    }
    await get().refreshLiveFeeds();
    const initialPayload = buildHudPayload(get());
    await evenBridge.init(
      {
        onStatusChange: (connected, modeLabel) => {
          set({ g2Connected: connected, bridgeModeLabel: modeLabel });
        },
        onGesture: (gesture, listIdx, isHardwareListEvent) => {
          void get().handleGesture(gesture, listIdx, isHardwareListEvent);
        },
        onMenuAction: (itemId) => {
          void get().handleMenuAction(itemId);
        },
        onListIndexChange: (index) => {
          set({ listCursor: index });
        },
        onMicLevel: (rms) => {
          set({ micLevel: rms });
        },
        onTranscribing: () => {
          set({ isListening: false, isTranscribing: true });
          syncHud(get);
        },
        onTranscript: (text, provider) => {
          void get().runVoiceCommand(text, provider);
        },
        onNoSpeech: (reason) => {
          const back = screenToReturnTo(get());
          if (back !== 'HOME') {
            // Keep the staged ticket / position on screen; surface the reason as a banner
            set({ isListening: false, isTranscribing: false, hudScreen: back, statusBanner: reason });
          } else {
            set({
              isListening: false,
              isTranscribing: false,
              hudScreen: 'HOME',
              jarvidGreeting: reason,
              greetingPinnedUntilMs: Date.now() + 9000,
            });
          }
          syncHud(get);
        },
        onCaptureEnd: () => {
          const cur = get();
          if (cur.isListening || (cur.hudScreen === 'LISTENING' && !cur.isTranscribing)) {
            set({
              isListening: false,
              isTranscribing: false,
              hudScreen: cur.hudScreen === 'LISTENING' ? screenToReturnTo(cur) : cur.hudScreen,
            });
            syncHud(get);
          }
        },
        onLog: (source, message) => {
          get().addLog(source, message);
        },
      },
      initialPayload
    );
  },

  refreshLiveFeeds: async () => {
    if (isRefreshingFeeds) return;
    isRefreshingFeeds = true;
    const startedEpoch = stateEpoch;

    try {
      const curState = get();
      const nowSecPre = Math.floor(Date.now() / 1000);
      const expirableWithSlug = curState.polyPositions.filter(
        (p) => p.closesAtSec && nowSecPre >= p.closesAtSec + 10 && p.slug
      );

      const [hlOutcome, polyOutcome, tgOutcome, resolutionEntries] = await Promise.all([
        fetchHyperliquidStateWithFallback(curState.hlTraderAddress, curState.hlRouterAddress).catch(
          () => null
        ),
        fetchPolymarketMarketsWithFallback().catch(() => null),
        fetchTelegramStatusSafe().catch(() => null),
        Promise.all(
          expirableWithSlug.map(async (p) => {
            const res = await resolvePolymarketOutcomeSafe(p.slug!, p.outcome);
            return [p.id, res] as const;
          })
        ),
      ]);

      const hlPayload = hlOutcome;
      const nextMarketsFromApi = polyOutcome;
      const tgStatus = tgOutcome;
      const gammaResolutions = new Map(resolutionEntries);

      if (!hlPayload && !nextMarketsFromApi && !tgStatus) return;

      const nowSec = Math.floor(Date.now() / 1000);
      const settledNotices: string[] = [];
      let polyPositionsMutated = false;

      set((s) => {
        const nextMarkets: PolymarketMarket[] = nextMarketsFromApi ?? s.markets;
        const allowHlOverwrite = startedEpoch === stateEpoch;
        // Do not let a transient backend timeout (direct browser fallback with unfunded hardcoded $150)
        // overwrite an already-active backend paper ledger
        const ignoreTransientDirectPaperFallback = Boolean(
          hlPayload &&
            !hlPayload.viaBackend &&
            !hlPayload.state.isFundedOnChain &&
            s.backendConnected &&
            s.hasLoadedHlState &&
            !s.isHlFundedOnChain
        );
        const hlState =
          allowHlOverwrite && !ignoreTransientDirectPaperFallback ? (hlPayload?.state ?? null) : null;

        let nextPolyBalance = s.polyBalanceUsd;
        let nextRealizedPolyPnl = s.realizedPolyPnl;
        const remainingPolyPositions: PolymarketPosition[] = [];

        // Mark-to-market open Polymarket bets & auto-settle expired 5m/15m windows (10s grace)
        for (const pos of s.polyPositions) {
          const liveMkt = nextMarkets.find((m) => m.id === pos.marketId);
          const liveCents = liveMkt ? liveMkt.priceCents : pos.currentCents;

          if (pos.closesAtSec && nowSec >= pos.closesAtSec + 10) {
            const gamma = gammaResolutions.get(pos.id);
            const won =
              gamma?.resolved && typeof gamma.won === 'boolean'
                ? gamma.won
                : resolvePaperPolymarketWin(pos.outcome, liveCents);
            const payout = won ? roundUsd(pos.shares) : 0;
            const realized = roundUsd(payout - pos.stakeUsd);
            nextPolyBalance = roundUsd(nextPolyBalance + payout);
            nextRealizedPolyPnl = roundUsd(nextRealizedPolyPnl + realized);
            settledNotices.push(
              `Settled ${pos.label}: ${won ? `WON +$${payout.toFixed(2)}` : 'EXPIRED $0.00'} (${realized >= 0 ? '+' : ''}$${realized.toFixed(2)})`
            );
            continue;
          }

          const currentValueUsd = roundUsd((pos.shares * liveCents) / 100);
          const unrealizedPnl = roundUsd(currentValueUsd - pos.stakeUsd);
          const roiPct = roundUsd((unrealizedPnl / pos.stakeUsd) * 100);
          if (liveCents !== pos.currentCents || currentValueUsd !== pos.currentValueUsd) {
            polyPositionsMutated = true;
          }
          remainingPolyPositions.push({
            ...pos,
            currentCents: liveCents,
            currentValueUsd,
            unrealizedPnl,
            roiPct,
            // Never push an existing closesAtSec forward on window rollover
            closesAtSec: pos.closesAtSec ?? liveMkt?.closesAtSec,
          });
        }

        const nextHlBalance = hlState ? hlState.usdcBalance : s.hlBalanceUsd;
        const nextHlWithdrawable = hlState
          ? (hlState.withdrawableUsd ?? hlState.usdcBalance)
          : s.hlWithdrawableUsd;
        const nextHlPositions: HyperliquidPosition[] = hlState ? hlState.positions : s.hlPositions;
        const nextIsHlFunded = hlState ? hlState.isFundedOnChain : s.isHlFundedOnChain;
        const nextRealizedHlPnl =
          hlState && !hlState.isFundedOnChain && typeof hlState.realizedPnlUsd === 'number'
            ? roundUsd(hlState.realizedPnlUsd)
            : s.realizedHlPnl;
        const nextHasLoadedHl = Boolean(hlState) || s.hasLoadedHlState;

        const computed = computePortfolioTotals({
          hlBalanceUsd: nextHlBalance,
          hlPositions: nextHlPositions,
          realizedHlPnl: nextRealizedHlPnl,
          polyBalanceUsd: nextPolyBalance,
          polyPositions: remainingPolyPositions,
          realizedPolyPnl: nextRealizedPolyPnl,
          initialUnifiedBaselineUsd: null,
        });

        // Never latch initialUnifiedBaselineUsd before a real Hyperliquid fetch has succeeded,
        // and re-baseline cleanly if the account transitions between paper sim & on-chain funded mode.
        const switchedFundingMode = Boolean(
          hlState && s.hasLoadedHlState && s.isHlFundedOnChain !== hlState.isFundedOnChain
        );
        const baseline = !nextHasLoadedHl
          ? null
          : switchedFundingMode || s.initialUnifiedBaselineUsd === null
            ? Math.max(1, roundUsd(computed.unifiedUsd - computed.totalLivePnl))
            : s.initialUnifiedBaselineUsd;

        return {
          backendConnected: hlPayload ? hlPayload.viaBackend : s.backendConnected,
          markets: nextMarkets,
          hlTraderAddress: hlState?.traderAddress ?? s.hlTraderAddress,
          hlRouterAddress: hlState?.routerAddress ?? s.hlRouterAddress,
          isHlFundedOnChain: nextIsHlFunded,
          hasLoadedHlState: nextHasLoadedHl,
          hlBalanceUsd: nextHlBalance,
          hlWithdrawableUsd: nextHlWithdrawable,
          realizedHlPnl: nextRealizedHlPnl,
          hlPositions: nextHlPositions,
          ethMidPx: hlState?.ethMidPx ?? s.ethMidPx,
          btcMidPx: hlState?.btcMidPx ?? s.btcMidPx,
          polyBalanceUsd: nextPolyBalance,
          realizedPolyPnl: nextRealizedPolyPnl,
          polyPositions: remainingPolyPositions,
          telegramStatus: tgStatus
            ? {
                ...tgStatus,
                recentAlerts:
                  tgStatus.recentAlerts.length > 0
                    ? tgStatus.recentAlerts
                    : (s.telegramStatus?.recentAlerts ?? []),
              }
            : s.telegramStatus,
          initialUnifiedBaselineUsd: baseline,
          statusBanner: settledNotices[0] ?? s.statusBanner,
        };
      });

      if (settledNotices.length > 0 || polyPositionsMutated) {
        persistAndSyncPaperLedger(get, set, true);
      }
      for (const notice of settledNotices) {
        get().addLog('POLYMARKET', notice);
        void notifyTelegramSafe('5m Bet Settled', [notice]);
      }

      // Sync active G2 screens — including LIVE_ODDS (2-container upgrade keeps scroll cursor intact!)
      const screen = get().hudScreen;
      if (
        screen === 'HOME' ||
        screen === 'LIVE_ODDS' ||
        screen === 'POSITION_DETAIL' ||
        screen === 'UNIFIED_ROI' ||
        screen === 'TELEGRAM_ALERTS'
      ) {
        syncHud(get);
      }
    } catch {
      // Keep UI smooth on transient network hiccup
    } finally {
      isRefreshingFeeds = false;
    }
  },

  toggleListening: async () => {
    const { isListening } = get();
    if (!isListening) {
      set((s) => ({
        isListening: true,
        isTranscribing: false,
        statusBanner: null,
        screenBeforeListening: s.hudScreen === 'LISTENING' ? s.screenBeforeListening : s.hudScreen,
        hudScreen: 'LISTENING',
      }));
      syncHud(get);
      const started = await evenBridge.startVoiceCapture();
      if (!started && get().hudScreen === 'LISTENING') {
        set({
          isListening: false,
          isTranscribing: false,
          statusBanner: 'No mic detected — type a voice command below.',
        });
      }
    } else {
      set({ isListening: false });
      await evenBridge.stopVoiceCaptureAndTranscribe();
      set({ isTranscribing: false });
      if (get().hudScreen === 'LISTENING') {
        set({ hudScreen: screenToReturnTo(get()) });
        syncHud(get);
      }
    }
  },

  setScreen: (screen) => {
    set({ hudScreen: screen, listCursor: 0, positionIndex: 0, statusBanner: null });
    syncHud(get);
  },

  selectPositionVenue: (venue, openDetail = false) => {
    set((s) => ({
      selectedPositionVenue: venue,
      positionIndex: 0,
      hudScreen: openDetail ? 'POSITION_DETAIL' : s.hudScreen,
      statusBanner: null,
    }));
    syncHud(get);
  },

  stageRouteTransfer: (amountUsd) => {
    const state = get();
    const clampedUsd = Math.max(1, Number(amountUsd.toFixed(2)));
    const warningBanner =
      clampedUsd > state.hlWithdrawableUsd
        ? `Exceeds withdrawable HL balance ($${state.hlWithdrawableUsd.toFixed(2)} available)`
        : null;
    set({
      pendingRouteUsd: clampedUsd,
      hudScreen: 'CONFIRM_ROUTE',
      statusBanner: warningBanner,
      routeSteps: buildRouteSteps(clampedUsd),
    });
    syncHud(get);
  },

  stageBetOnMarket: (market, amountUsd = 10) => {
    const clampedAmount = Math.max(1, Number(amountUsd.toFixed(2)));
    const shares = clampedAmount / (market.priceCents / 100);
    const estPayoutUsd = shares * 1.0;
    set({
      pendingBet: {
        market,
        amountUsd: clampedAmount,
        shares: Number(shares.toFixed(2)),
        estPayoutUsd: Number(estPayoutUsd.toFixed(2)),
      },
      pendingPerp: null,
      hudScreen: 'CONFIRM_BET',
      statusBanner: null,
    });
    syncHud(get);
  },

  stagePerpOrder: (coin, side, notionalUsd = 20) => {
    const state = get();
    const estPx = coin === 'BTC' ? state.btcMidPx : state.ethMidPx;
    const clampedNotional = side === 'CLOSE' ? 0 : Math.max(10, Number(notionalUsd.toFixed(2)));
    set({
      pendingPerp: {
        coin,
        side,
        notionalUsd: clampedNotional,
        estPx,
      },
      pendingBet: null,
      hudScreen: 'CONFIRM_PERP',
      statusBanner: null,
    });
    syncHud(get);
  },

  settleExpiredPolymarketBets: (manual = true) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const state = get();
    const expired = state.polyPositions.filter((p) => p.closesAtSec && p.closesAtSec <= nowSec);
    if (expired.length === 0) {
      if (manual) {
        set({ statusBanner: 'No expired Polymarket windows ready to settle yet.' });
        syncHud(get);
      }
      return;
    }

    let nextPolyBalance = state.polyBalanceUsd;
    let nextRealized = state.realizedPolyPnl;
    const settledLines: string[] = [];

    for (const pos of expired) {
      const won = resolvePaperPolymarketWin(pos.outcome, pos.currentCents);
      const payout = won ? roundUsd(pos.shares) : 0;
      const realized = roundUsd(payout - pos.stakeUsd);
      nextPolyBalance = roundUsd(nextPolyBalance + payout);
      nextRealized = roundUsd(nextRealized + realized);
      settledLines.push(
        `Settled ${pos.label}: ${won ? `WON +$${payout.toFixed(2)}` : 'EXPIRED $0.00'}`
      );
    }

    bumpStateEpoch();
    const remaining = state.polyPositions.filter((p) => !p.closesAtSec || p.closesAtSec > nowSec);
    set({
      polyBalanceUsd: nextPolyBalance,
      realizedPolyPnl: nextRealized,
      polyPositions: remaining,
      positionIndex: 0,
      statusBanner: settledLines.join(' · '),
    });
    for (const line of settledLines) {
      get().addLog('POLYMARKET', line);
    }
    persistAndSyncPaperLedger(get, set, true);
    void notifyTelegramSafe('Polymarket Settlement', settledLines);
    syncHud(get);
  },

  handleMenuAction: async (itemId) => {
    if (itemId === 1) {
      get().setScreen('LIVE_ODDS');
    } else if (itemId === 2) {
      get().setScreen('POSITION_PICKER');
    } else if (itemId === 3) {
      get().setScreen('UNIFIED_ROI');
    } else if (itemId === 4) {
      if (!get().isListening) {
        await get().toggleListening();
      }
    } else if (itemId === 5) {
      get().setScreen('TELEGRAM_ALERTS');
    }
  },

  runVoiceCommand: async (transcript, sourceLabel = 'voice') => {
    const trimmed = transcript.trim();
    if (!trimmed) return;

    const prevState = get();
    const activeHl = prevState.hlPositions[Math.min(prevState.positionIndex, Math.max(0, prevState.hlPositions.length - 1))];
    const activePerpCoin: 'ETH' | 'BTC' = activeHl?.coin.startsWith('BTC') ? 'BTC' : 'ETH';
    const hasInsufficientPoly = Boolean(
      prevState.pendingBet && prevState.polyBalanceUsd < prevState.pendingBet.amountUsd
    );
    // Push-to-talk flips the HUD to LISTENING; parse against (and return to) the screen the user
    // was actually looking at, so "make it fifty" / "yes" / "close it" act on that ticket or position.
    const wasListening = prevState.hudScreen === 'LISTENING';
    const contextScreen = wasListening ? screenToReturnTo(prevState) : prevState.hudScreen;

    set({
      isListening: false,
      isTranscribing: false,
      lastTranscript: trimmed,
      statusBanner: null,
      ...(wasListening ? { hudScreen: contextScreen } : {}),
    });
    get().addLog('VOICE', `[${sourceLabel}] "${trimmed}"`);

    const intent = parseVoiceIntent(trimmed, {
      hudScreen: contextScreen,
      selectedPositionVenue: prevState.selectedPositionVenue,
      activePerpCoin,
      hasInsufficientPoly,
    });
    const state = get();

    switch (intent.type) {
      case 'ROUTE_FUNDS': {
        if (intent.from === 'polymarket' && intent.to === 'hyperliquid') {
          set({
            hudScreen: 'HOME',
            jarvidGreeting: 'Only HL -> Polymarket routing is live.',
            greetingPinnedUntilMs: Date.now() + 14000,
            statusBanner:
              'Reverse routing (Polymarket → Hyperliquid) is not enabled in this testnet demo.',
          });
          syncHud(get);
          return;
        }

        // Smart default: if triggered right after an insufficient Polymarket warning without a specific amount,
        // route the exact shortfall needed for the staged bet (at least $10)
        const smartUsd =
          hasInsufficientPoly && prevState.pendingBet && !/\d/.test(trimmed)
            ? Math.max(10, Math.ceil(prevState.pendingBet.amountUsd - state.polyBalanceUsd))
            : intent.amountUsd;
        get().stageRouteTransfer(smartUsd);
        return;
      }

      case 'CHECK_PRICE': {
        const btcUp = state.markets.find((m) => m.shortLabel.toLowerCase().includes('btc 5m up'));
        const ethUp = state.markets.find((m) => m.shortLabel.toLowerCase().includes('eth 15m up'));
        let reply: string;
        if (intent.asset === 'BTC') {
          reply = btcUp
            ? `BTC $${Math.round(state.btcMidPx).toLocaleString()} | 5m Up ${btcUp.priceCents}c`
            : `BTC $${Math.round(state.btcMidPx).toLocaleString()} on HL Testnet`;
        } else if (intent.asset === 'ETH') {
          reply = ethUp
            ? `ETH $${state.ethMidPx.toFixed(0)} | 15m Up ${ethUp.priceCents}c`
            : `ETH $${state.ethMidPx.toFixed(0)} on HL Testnet`;
        } else {
          reply = `BTC $${Math.round(state.btcMidPx).toLocaleString()} | ETH $${state.ethMidPx.toFixed(0)}`;
        }
        set({
          hudScreen: 'HOME',
          jarvidGreeting: reply,
          greetingPinnedUntilMs: Date.now() + 20000,
          statusBanner: null,
        });
        syncHud(get);
        return;
      }

      case 'UPDATE_AMOUNT': {
        if (state.hudScreen === 'CONFIRM_BET' && state.pendingBet) {
          get().stageBetOnMarket(state.pendingBet.market, intent.amountUsd);
          return;
        }
        if (state.hudScreen === 'CONFIRM_PERP' && state.pendingPerp && state.pendingPerp.side !== 'CLOSE') {
          get().stagePerpOrder(state.pendingPerp.coin, state.pendingPerp.side, intent.amountUsd);
          return;
        }
        if (state.hudScreen === 'CONFIRM_ROUTE') {
          const clampedUsd = Math.max(1, Number(intent.amountUsd.toFixed(2)));
          const warningBanner =
            clampedUsd > state.hlWithdrawableUsd
              ? `Exceeds withdrawable HL balance ($${state.hlWithdrawableUsd.toFixed(2)} available)`
              : null;
          set({
            pendingRouteUsd: clampedUsd,
            statusBanner: warningBanner,
            routeSteps: [
              {
                step: 1,
                label: 'Sign EIP-712 usdSend',
                detail: `Hyperliquid Testnet (0x66eee) · $${clampedUsd.toFixed(2)} USDC`,
                status: 'pending',
              },
              {
                step: 2,
                label: 'Intent Router Settlement',
                detail: 'Instant zero-fee L1 transfer (~300ms)',
                status: 'pending',
              },
              {
                step: 3,
                label: 'Credit Polymarket Balance',
                detail: `+$${clampedUsd.toFixed(2)} USDC available for live markets`,
                status: 'pending',
              },
            ],
          });
          syncHud(get);
          return;
        }
        return;
      }

      case 'PLACE_PERP': {
        get().stagePerpOrder(intent.coin, intent.side, intent.notionalUsd);
        return;
      }

      case 'CLOSE_PERP': {
        get().stagePerpOrder(intent.coin, 'CLOSE', 0);
        return;
      }

      case 'SHOW_TELEGRAM': {
        set({ hudScreen: 'TELEGRAM_ALERTS', listCursor: 0 });
        syncHud(get);
        return;
      }

      case 'SETTLE_BETS': {
        get().settleExpiredPolymarketBets(true);
        return;
      }

      case 'SHOW_ODDS': {
        set({ hudScreen: 'LIVE_ODDS', listCursor: 0 });
        syncHud(get);
        return;
      }

      case 'PLACE_BET': {
        const { markets } = state;
        let targetMarket: PolymarketMarket | undefined;
        const wantDown = intent.direction === 'DOWN';

        if (intent.marketQuery === 'btc') {
          targetMarket = markets.find(
            (m) =>
              m.shortLabel.toLowerCase().includes('btc') &&
              (wantDown
                ? m.shortLabel.toLowerCase().includes('down')
                : m.shortLabel.toLowerCase().includes('up'))
          );
        } else if (intent.marketQuery === 'eth') {
          targetMarket = markets.find(
            (m) =>
              m.shortLabel.toLowerCase().includes('eth') &&
              (wantDown
                ? m.shortLabel.toLowerCase().includes('down')
                : m.shortLabel.toLowerCase().includes('up'))
          );
        } else if (intent.marketQuery === 'psg') {
          targetMarket = markets.find(
            (m) =>
              m.shortLabel.toLowerCase().includes('psg') ||
              m.title.toLowerCase().includes('psg')
          );
          if (!targetMarket) {
            set({
              hudScreen: 'LIVE_ODDS',
              listCursor: 0,
              statusBanner:
                'PSG vs Roma is not currently active in live Polymarket markets — pick a live market below.',
            });
            syncHud(get);
            return;
          }
        } else if (state.hudScreen === 'LIVE_ODDS' && markets[state.listCursor]) {
          targetMarket = markets[state.listCursor];
        } else {
          targetMarket = wantDown
            ? markets.find((m) => m.shortLabel.toLowerCase().includes('down')) || markets[0]
            : markets[0];
        }

        if (targetMarket) {
          get().stageBetOnMarket(targetMarket, intent.amountUsd);
        } else {
          set({
            statusBanner: 'Markets are still loading — try again in a moment.',
          });
        }
        return;
      }

      case 'SHOW_POSITIONS': {
        const hasHl = state.hlPositions.length > 0;
        const hasPoly = state.polyPositions.length > 0;
        if (hasHl && hasPoly) {
          set({ hudScreen: 'POSITION_PICKER', listCursor: 0, positionIndex: 0 });
        } else if (hasPoly) {
          set({ hudScreen: 'POSITION_DETAIL', selectedPositionVenue: 'polymarket', positionIndex: 0 });
        } else {
          set({ hudScreen: 'POSITION_PICKER', listCursor: 0, positionIndex: 0 });
        }
        syncHud(get);
        return;
      }

      case 'SHOW_UNIFIED': {
        set({ hudScreen: 'UNIFIED_ROI' });
        syncHud(get);
        return;
      }

      case 'SELECT_VENUE': {
        if (intent.target === 'cancel') {
          get().cancelActiveAction();
        } else if (intent.target === 'unified') {
          set({ hudScreen: 'UNIFIED_ROI' });
          syncHud(get);
        } else {
          set({
            selectedPositionVenue: intent.target,
            positionIndex: 0,
            hudScreen: 'POSITION_DETAIL',
          });
          syncHud(get);
        }
        return;
      }

      case 'CONVERSE': {
        const btc = state.markets[0];
        const replies: Record<'greet' | 'good' | 'tired' | 'status' | 'thanks', string> = {
          greet: "Welcome back, sir! How's your day?",
          good: 'Glad to hear it, sir. Ready to check odds?',
          tired: 'Keep it light today, sir. One tap whenever.',
          status: btc
            ? `All feeds crisp, sir. BTC 5m is at ${btc.priceCents}c.`
            : 'All feeds crisp, sir. Standing by on G2.',
          thanks: 'Anytime, sir. Always on your lens.',
        };
        set({
          hudScreen: 'HOME',
          jarvidGreeting: replies[intent.mood],
          greetingPinnedUntilMs: Date.now() + 25000,
          statusBanner: null,
        });
        syncHud(get);
        return;
      }

      case 'CONFIRM': {
        await get().confirmActiveAction();
        return;
      }

      case 'CANCEL': {
        get().cancelActiveAction();
        return;
      }

      case 'UNKNOWN': {
        set({
          hudScreen: 'HOME',
          jarvidGreeting: "Didn't quite catch that, sir — try odds or route.",
          greetingPinnedUntilMs: Date.now() + 14000,
          statusBanner: null,
        });
        syncHud(get);
      }
    }
  },

  confirmActiveAction: async () => {
    const state = get();

    // 1. Execute Cross-Venue Route (Hyperliquid Testnet -> Polymarket)
    if (state.hudScreen === 'CONFIRM_ROUTE') {
      if (state.isRoutingInFlight) return;
      const amount = state.pendingRouteUsd;

      if (amount > state.hlWithdrawableUsd + 0.001) {
        set({
          statusBanner: `Insufficient Hyperliquid balance ($${state.hlWithdrawableUsd.toFixed(2)} withdrawable).`,
        });
        syncHud(get);
        return;
      }

      set((s) => ({
        isRoutingInFlight: true,
        hudScreen: 'ROUTING',
        statusBanner: null,
        routeSteps: s.routeSteps.map((st) =>
          st.step === 1 ? { ...st, status: 'active' } : { ...st, status: 'pending' }
        ),
      }));
      syncHud(get);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);

      try {
        const res = await fetch(apiUrl('/api/hyperliquid/route'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ amountUsd: amount }),
          signal: controller.signal,
        });
        const json = (await res.json().catch(() => null)) as any;

        if (!res.ok || !json?.ok || !json?.receipt?.ok) {
          const errMsg =
            json?.error || json?.receipt?.error || `Routing failed (HTTP ${res.status})`;
          set((s) => ({
            isRoutingInFlight: false,
            hlBalanceUsd: json?.state?.usdcBalance ?? s.hlBalanceUsd,
            hlWithdrawableUsd:
              json?.state?.withdrawableUsd ?? json?.state?.usdcBalance ?? s.hlWithdrawableUsd,
            routeSteps: s.routeSteps.map((st) =>
              st.step === 1 ? { ...st, status: 'error', detail: errMsg } : st
            ),
            statusBanner: errMsg,
          }));
          get().addLog('HYPERLIQUID', `usdSend failed: ${errMsg}`);
          syncHud(get);
          return;
        }

        const receipt = json.receipt;
        const sigShort = receipt?.signatureHex
          ? `${receipt.signatureHex.slice(0, 10)}…${receipt.signatureHex.slice(-6)}`
          : 'signed';

        bumpStateEpoch();
        set((s) => {
          const nextPoly = roundUsd(s.polyBalanceUsd + amount);
          return {
            isRoutingInFlight: false,
            isHlFundedOnChain: json?.state?.isFundedOnChain ?? s.isHlFundedOnChain,
            hasLoadedHlState: json?.state ? true : s.hasLoadedHlState,
            hlBalanceUsd:
              json?.state?.usdcBalance ?? roundUsd(Math.max(0, s.hlBalanceUsd - amount)),
            hlWithdrawableUsd:
              json?.state?.withdrawableUsd ??
              json?.state?.usdcBalance ??
              roundUsd(Math.max(0, s.hlWithdrawableUsd - amount)),
            hlPositions: json?.state?.positions ?? s.hlPositions,
            realizedHlPnl:
              json?.state &&
              !json.state.isFundedOnChain &&
              typeof json.state.realizedPnlUsd === 'number'
                ? roundUsd(json.state.realizedPnlUsd)
                : s.realizedHlPnl,
            polyBalanceUsd: nextPoly,
            routeSteps: [
              {
                step: 1,
                label: 'Signed EIP-712 usdSend',
                detail: `Sig ${sigShort}`,
                status: 'done',
              },
              {
                step: 2,
                label:
                  receipt?.mode === 'ONCHAIN_TESTNET'
                    ? 'Confirmed on Hyperliquid Testnet'
                    : 'Verified EIP-712 Testnet Intent',
                detail: `${receipt?.latencyMs ?? 240}ms · $0.00 fee`,
                status: 'done',
                txReceipt: sigShort,
                latencyMs: receipt?.latencyMs,
              },
              {
                step: 3,
                label: `Credited +$${amount.toFixed(2)} to Polymarket`,
                detail: `New Polymarket balance: $${nextPoly.toFixed(2)}`,
                status: 'done',
              },
            ],
            statusBanner: `Routed $${amount.toFixed(2)} from Hyperliquid Testnet to Polymarket`,
          };
        });

        get().addLog(
          'HYPERLIQUID',
          `usdSend $${amount.toFixed(2)} (${sigShort}, ${receipt?.latencyMs ?? 240}ms)`
        );
        get().addLog('POLYMARKET', `Credited +$${amount.toFixed(2)} USDC`);
        persistAndSyncPaperLedger(get, set, true);
        syncHud(get);
      } catch (err: any) {
        const errMsg = err?.message || 'Unable to reach Jarvid API (:5174)';
        set((s) => ({
          isRoutingInFlight: false,
          routeSteps: s.routeSteps.map((st) =>
            st.step === 1 ? { ...st, status: 'error', detail: errMsg } : st
          ),
          statusBanner: errMsg,
        }));
        get().addLog('HYPERLIQUID', `usdSend error: ${errMsg}`);
        syncHud(get);
      } finally {
        clearTimeout(timer);
      }
      return;
    }

    // 2. Execute Hyperliquid Testnet Perp Order (LONG / SHORT / CLOSE)
    if (state.hudScreen === 'CONFIRM_PERP' && state.pendingPerp) {
      if (state.isPerpInFlight) return;
      const perp = state.pendingPerp;
      set({ isPerpInFlight: true, statusBanner: 'Signing Hyperliquid Testnet IOC order…' });
      syncHud(get);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const res = await fetch(apiUrl('/api/hyperliquid/order'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            coin: perp.coin,
            side: perp.side,
            notionalUsd: perp.notionalUsd,
          }),
          signal: controller.signal,
        });
        const json = (await res.json().catch(() => null)) as any;

        if (!res.ok || !json?.ok || !json?.receipt?.ok) {
          const errMsg = json?.error || json?.receipt?.error || `Order failed (HTTP ${res.status})`;
          set({ isPerpInFlight: false, statusBanner: errMsg });
          get().addLog('HYPERLIQUID', `Perp order failed: ${errMsg}`);
          syncHud(get);
          return;
        }

        const r = json.receipt;
        bumpStateEpoch();
        set((s) => {
          const nextIsFunded = json?.state?.isFundedOnChain ?? s.isHlFundedOnChain;
          const nextRealizedHlPnl =
            !nextIsFunded && typeof json?.state?.realizedPnlUsd === 'number'
              ? roundUsd(json.state.realizedPnlUsd)
              : typeof r?.realizedPnlUsd === 'number' && Number.isFinite(r.realizedPnlUsd)
                ? roundUsd(s.realizedHlPnl + r.realizedPnlUsd)
                : s.realizedHlPnl;
          return {
            isPerpInFlight: false,
            pendingPerp: null,
            isHlFundedOnChain: nextIsFunded,
            hasLoadedHlState: json?.state ? true : s.hasLoadedHlState,
            hlBalanceUsd: json?.state?.usdcBalance ?? s.hlBalanceUsd,
            hlWithdrawableUsd: json?.state?.withdrawableUsd ?? s.hlWithdrawableUsd,
            realizedHlPnl: nextRealizedHlPnl,
            hlPositions: json?.state?.positions ?? s.hlPositions,
            selectedPositionVenue: 'hyperliquid',
            positionIndex: 0,
            hudScreen: 'POSITION_DETAIL',
            statusBanner:
              r.side === 'CLOSE'
                ? `Closed ${r.coin} @ $${Number(r.fillPx).toFixed(2)}`
                : `Filled ${r.side} ${r.coin} ($${Number(r.notionalUsd).toFixed(2)} @ $${Number(r.fillPx).toFixed(2)})`,
          };
        });
        persistAndSyncPaperLedger(get, set, true);
        get().addLog(
          'HYPERLIQUID',
          `${r.side} ${r.coin} ${r.sizeCoins} @ $${Number(r.fillPx).toFixed(2)} (${r.mode}, ${r.latencyMs}ms)`
        );
        syncHud(get);
      } catch (err: any) {
        const errMsg = err?.message || 'Unable to reach Jarvid API (:5174)';
        set({ isPerpInFlight: false, statusBanner: errMsg });
        get().addLog('HYPERLIQUID', `Perp order error: ${errMsg}`);
        syncHud(get);
      } finally {
        clearTimeout(timer);
      }
      return;
    }

    // 3. Execute Polymarket Paper Bet at Live Odds
    if (state.hudScreen === 'CONFIRM_BET' && state.pendingBet) {
      const { market, amountUsd } = state.pendingBet;
      if (amountUsd > state.polyBalanceUsd + 0.001) {
        set({
          statusBanner: `Insufficient Polymarket balance ($${state.polyBalanceUsd.toFixed(2)}). Route funds from Hyperliquid first.`,
        });
        syncHud(get);
        return;
      }

      // Refresh against latest live market quote & reject already-expired windows
      const liveMarket = state.markets.find((m) => m.id === market.id) ?? market;
      const nowSec = Math.floor(Date.now() / 1000);
      if (liveMarket.closesAtSec && liveMarket.closesAtSec <= nowSec) {
        set({
          pendingBet: null,
          hudScreen: 'LIVE_ODDS',
          statusBanner: `${liveMarket.shortLabel} window closed — pick the next live market.`,
        });
        syncHud(get);
        return;
      }

      // Honest entry mark: begins at actual live CLOB entry price ($0.00 PnL until live odds tick)
      const liveMarkCents = liveMarket.priceCents;
      const shares = Number((amountUsd / (liveMarkCents / 100)).toFixed(2));
      const currentValueUsd = roundUsd((shares * liveMarkCents) / 100);
      const unrealizedPnl = roundUsd(currentValueUsd - amountUsd);
      const roiPct = roundUsd((unrealizedPnl / amountUsd) * 100);

      const newPosition: PolymarketPosition = {
        id: `poly-${Date.now()}`,
        marketId: liveMarket.id,
        slug: liveMarket.slug,
        label: liveMarket.shortLabel,
        outcome: liveMarket.outcome,
        stakeUsd: amountUsd,
        shares,
        entryCents: liveMarkCents,
        currentCents: liveMarkCents,
        currentValueUsd,
        unrealizedPnl,
        roiPct,
        openedAtMs: Date.now(),
        closesAtSec: liveMarket.closesAtSec,
      };

      bumpStateEpoch();
      set((s) => ({
        polyBalanceUsd: roundUsd(Math.max(0, s.polyBalanceUsd - amountUsd)),
        polyPositions: [newPosition, ...s.polyPositions],
        pendingBet: null,
        selectedPositionVenue: 'polymarket',
        positionIndex: 0,
        hudScreen: 'POSITION_DETAIL',
        statusBanner: `Placed $${amountUsd.toFixed(2)} on ${liveMarket.shortLabel} @ ${liveMarkCents}¢`,
      }));

      get().addLog(
        'POLYMARKET',
        `Filled $${amountUsd.toFixed(2)} ${liveMarket.shortLabel} @ ${liveMarkCents}¢ (${shares.toFixed(2)} shares)`
      );
      persistAndSyncPaperLedger(get, set, true);
      void notifyTelegramSafe('Polymarket Bet Filled', [
        `Market: ${liveMarket.shortLabel} @ ${liveMarkCents}c`,
        `Stake: $${amountUsd.toFixed(2)} (${shares.toFixed(2)} sh, max $${shares.toFixed(2)})`,
      ]);
      syncHud(get);
    }
  },

  cancelActiveAction: () => {
    if (get().isListening) {
      void evenBridge.cancelVoiceCapture();
    }
    set({
      hudScreen: 'HOME',
      isListening: false,
      isTranscribing: false,
      pendingBet: null,
      pendingPerp: null,
      statusBanner: null,
    });
    syncHud(get);
  },

  dismissTelegramAlert: (alertId) => {
    const state = get();
    const targetId = alertId ?? state.telegramStatus?.recentAlerts?.[0]?.id ?? 0;
    if (targetId > state.dismissedTelegramAlertId) {
      set({ dismissedTelegramAlertId: targetId });
      persistAndSyncPaperLedger(get, set, false);
      syncHud(get);
    }
  },

  simulateTelegramAlert: () => {
    const state = get();
    const existing = state.telegramStatus?.recentAlerts ?? [];
    const nextId = Math.max(Date.now(), (existing[0]?.id ?? 0) + 1);
    const samples = [
      { from: '@alpha_desk', text: 'Long $25 ETH on HL' },
      { from: '@macro_desk', text: 'Route $10 from HL to Polymarket' },
      { from: '@odds_bot', text: 'Bet $10 on BTC 5m up' },
    ];
    const pick = samples[existing.length % samples.length];
    const alert = { id: nextId, from: pick.from, text: pick.text, ts: Date.now() };
    set({
      hudScreen: 'HOME',
      telegramStatus: {
        configured: state.telegramStatus?.configured ?? false,
        botTokenSet: state.telegramStatus?.botTokenSet ?? false,
        chatIdSet: state.telegramStatus?.chatIdSet ?? false,
        botUsername: state.telegramStatus?.botUsername ?? '@jarvid_sim_bot',
        sentCount: state.telegramStatus?.sentCount ?? 0,
        recentAlerts: [alert, ...existing].slice(0, 6),
      },
      statusBanner: null,
    });
    get().addLog('TELEGRAM', `Simulated signal from ${pick.from}: "${pick.text}"`);
    syncHud(get);
  },

  setSimulatorOpen: (open) => {
    set({ simulatorOpen: open });
  },

  cycleGreeting: (manual = false) => {
    const state = get();
    if (!manual && Date.now() < state.greetingPinnedUntilMs) return;
    if (!manual && state.hudScreen !== 'HOME') return;

    const greetings = getTimeAwareGreetings();
    const nextIdx = (state.greetingIndex + 1) % greetings.length;
    set({
      greetingIndex: nextIdx,
      jarvidGreeting: greetings[nextIdx],
      greetingPinnedUntilMs: manual ? Date.now() + 18000 : state.greetingPinnedUntilMs,
    });
    if (get().hudScreen === 'HOME') {
      syncHud(get);
    }
  },

  sendTestTelegram: async () => {
    try {
      const res = await fetch(apiUrl('/api/telegram/test'), { method: 'POST' });
      const json = (await res.json().catch(() => null)) as any;
      if (res.ok && json?.ok) {
        get().addLog('TELEGRAM', 'Test alert delivered to Telegram chat');
        set({ statusBanner: 'Telegram test alert sent.' });
      } else {
        const msg = json?.error || 'Set TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID in .env';
        get().addLog('TELEGRAM', msg);
        set({ statusBanner: msg });
      }
      await get().refreshLiveFeeds();
    } catch (err: any) {
      set({ statusBanner: err?.message || 'Unable to reach Telegram endpoint' });
    }
  },

  handleGesture: async (gesture, reportedListIndex, isHardwareListEvent = false) => {
    const state = get();
    const { hudScreen } = state;

    // Push-to-Talk via Long Press on Even G2 temple or Even R1 Ring
    if (gesture === 'LONG_PRESS_START') {
      if (!state.isListening) {
        await get().toggleListening();
      }
      return;
    }

    if (gesture === 'LONG_PRESS_END') {
      if (state.isListening) {
        await get().toggleListening();
      }
      return;
    }

    if (gesture === 'DOUBLE_TAP') {
      if (state.isListening) {
        await evenBridge.cancelVoiceCapture();
      }
      if (hudScreen === 'HOME') {
        const unreadTg = getUnreadTelegramAlert(state);
        if (unreadTg) {
          get().dismissTelegramAlert(unreadTg.id);
          return;
        }
      }
      get().cancelActiveAction();
      return;
    }

    if (gesture === 'SWIPE_UP' || gesture === 'SWIPE_DOWN') {
      const delta = gesture === 'SWIPE_DOWN' ? 1 : -1;

      if (hudScreen === 'HOME') {
        if (state.selectedPositionVenue === 'polymarket') {
          if (delta > 0) {
            set({ hudScreen: 'LIVE_ODDS', listCursor: 0, statusBanner: null });
          } else {
            set({
              hudScreen: 'POSITION_DETAIL',
              selectedPositionVenue: 'hyperliquid',
              positionIndex: 0,
              statusBanner: null,
            });
          }
        } else {
          if (delta > 0) {
            set({
              hudScreen: 'POSITION_DETAIL',
              selectedPositionVenue: 'polymarket',
              positionIndex: 0,
              statusBanner: null,
            });
          } else {
            set({ hudScreen: 'UNIFIED_ROI', statusBanner: null });
          }
        }
        syncHud(get);
        return;
      }

      if (hudScreen === 'LIVE_ODDS') {
        const len = state.markets.length;
        const max = Math.max(0, len - 1);
        // Native G2 ListContainerProperty handles intra-list scrolling in firmware and only
        // emits SCROLL_TOP_EVENT (1) / SCROLL_BOTTOM_EVENT (2) when hitting the list edge.
        const atTopEdge =
          delta < 0 &&
          (isHardwareListEvent
            ? reportedListIndex === undefined || reportedListIndex === 0
            : state.listCursor === 0 &&
              (reportedListIndex === undefined || reportedListIndex === 0));
        const atBottomEdge =
          delta > 0 &&
          (isHardwareListEvent
            ? reportedListIndex === undefined || reportedListIndex >= max
            : state.listCursor >= max &&
              (reportedListIndex === undefined || reportedListIndex >= max));

        if (atTopEdge) {
          set({
            hudScreen: 'POSITION_DETAIL',
            selectedPositionVenue: 'polymarket',
            positionIndex: 0,
            statusBanner: null,
          });
          syncHud(get);
          return;
        }

        if (atBottomEdge) {
          set({ hudScreen: 'UNIFIED_ROI', statusBanner: null });
          syncHud(get);
          return;
        }

        const nextIdx =
          typeof reportedListIndex === 'number'
            ? Math.min(max, Math.max(0, reportedListIndex))
            : Math.min(max, Math.max(0, state.listCursor + delta));
        set({ listCursor: nextIdx });
        syncHud(get);
        return;
      }

      if (hudScreen === 'UNIFIED_ROI') {
        if (delta > 0) {
          set({
            hudScreen: 'POSITION_DETAIL',
            selectedPositionVenue: 'hyperliquid',
            positionIndex: 0,
            statusBanner: null,
          });
        } else {
          set({ hudScreen: 'LIVE_ODDS', listCursor: 0, statusBanner: null });
        }
        syncHud(get);
        return;
      }

      if (hudScreen === 'POSITION_PICKER') {
        const nextIdx =
          typeof reportedListIndex === 'number'
            ? reportedListIndex
            : Math.min(3, Math.max(0, state.listCursor + delta));
        set({ listCursor: nextIdx });
        return;
      }

      if (hudScreen === 'POSITION_DETAIL') {
        const list =
          state.selectedPositionVenue === 'hyperliquid' ? state.hlPositions : state.polyPositions;
        const nextPosIdx = state.positionIndex + delta;

        // Scroll through multiple open positions on this venue before sliding to the adjacent card
        if (list.length > 1 && nextPosIdx >= 0 && nextPosIdx < list.length) {
          set({ positionIndex: nextPosIdx });
          syncHud(get);
          return;
        }

        if (state.selectedPositionVenue === 'hyperliquid') {
          if (delta > 0) {
            set({
              hudScreen: 'POSITION_DETAIL',
              selectedPositionVenue: 'polymarket',
              positionIndex: 0,
              statusBanner: null,
            });
          } else {
            set({ hudScreen: 'UNIFIED_ROI', statusBanner: null });
          }
        } else {
          if (delta > 0) {
            set({ hudScreen: 'LIVE_ODDS', listCursor: 0, statusBanner: null });
          } else {
            set({
              hudScreen: 'POSITION_DETAIL',
              selectedPositionVenue: 'hyperliquid',
              positionIndex: 0,
              statusBanner: null,
            });
          }
        }
        syncHud(get);
        return;
      }

      if (hudScreen === 'TELEGRAM_ALERTS') {
        const alerts = state.telegramStatus?.recentAlerts ?? [];
        const max = Math.max(0, alerts.length - 1);
        const nextIdx =
          typeof reportedListIndex === 'number'
            ? reportedListIndex
            : Math.min(max, Math.max(0, state.listCursor + delta));
        set({ listCursor: nextIdx });
        return;
      }
      return;
    }

    // SINGLE_TAP handling per screen
    if (gesture === 'SINGLE_TAP') {
      if (hudScreen === 'HOME') {
        const unreadTg = getUnreadTelegramAlert(state);
        if (unreadTg) {
          get().dismissTelegramAlert(unreadTg.id);
          await get().runVoiceCommand(unreadTg.text, 'telegram');
          return;
        }
        await get().toggleListening();
        return;
      }

      if (hudScreen === 'LISTENING') {
        await get().toggleListening();
        return;
      }

      if (
        hudScreen === 'CONFIRM_ROUTE' ||
        hudScreen === 'CONFIRM_BET' ||
        hudScreen === 'CONFIRM_PERP'
      ) {
        await get().confirmActiveAction();
        return;
      }

      if (hudScreen === 'ROUTING') {
        const allDone =
          state.routeSteps.length > 0 && state.routeSteps.every((s) => s.status === 'done');
        if (allDone) {
          set({ hudScreen: 'LIVE_ODDS', listCursor: 0 });
          syncHud(get);
        }
        return;
      }

      if (hudScreen === 'LIVE_ODDS') {
        const idx = typeof reportedListIndex === 'number' ? reportedListIndex : state.listCursor;
        const chosen = state.markets[idx] || state.markets[0];
        if (chosen) {
          get().stageBetOnMarket(chosen, 10);
        }
        return;
      }

      if (hudScreen === 'POSITION_PICKER') {
        const idx = typeof reportedListIndex === 'number' ? reportedListIndex : state.listCursor;
        if (idx === 0) {
          set({
            selectedPositionVenue: 'hyperliquid',
            positionIndex: 0,
            hudScreen: 'POSITION_DETAIL',
          });
        } else if (idx === 1) {
          set({
            selectedPositionVenue: 'polymarket',
            positionIndex: 0,
            hudScreen: 'POSITION_DETAIL',
          });
        } else if (idx === 2) {
          set({ hudScreen: 'UNIFIED_ROI' });
        } else {
          set({ hudScreen: 'HOME' });
        }
        syncHud(get);
        return;
      }

      if (hudScreen === 'POSITION_DETAIL') {
        if (state.selectedPositionVenue === 'hyperliquid') {
          const idx = Math.min(state.positionIndex, Math.max(0, state.hlPositions.length - 1));
          const pos = state.hlPositions[idx];
          if (pos) {
            const coinBase: 'ETH' | 'BTC' = pos.coin.startsWith('BTC') ? 'BTC' : 'ETH';
            get().stagePerpOrder(coinBase, 'CLOSE', 0);
          } else {
            get().stagePerpOrder('ETH', 'LONG', 20);
          }
          return;
        }

        const idx = Math.min(state.positionIndex, Math.max(0, state.polyPositions.length - 1));
        const pos = state.polyPositions[idx];
        const nowSec = Math.floor(Date.now() / 1000);
        if (pos?.closesAtSec && pos.closesAtSec <= nowSec) {
          get().settleExpiredPolymarketBets(true);
          return;
        }
        if (!pos && state.polyBalanceUsd < 10) {
          get().stageRouteTransfer(10);
          return;
        }
        set({ hudScreen: 'LIVE_ODDS', listCursor: 0, statusBanner: null });
        syncHud(get);
        return;
      }

      if (hudScreen === 'TELEGRAM_ALERTS') {
        const alerts = state.telegramStatus?.recentAlerts ?? [];
        const idx = typeof reportedListIndex === 'number' ? reportedListIndex : state.listCursor;
        const alert = alerts[idx];
        if (alert) {
          get().dismissTelegramAlert(alert.id);
          await get().runVoiceCommand(alert.text, 'telegram');
        } else {
          await get().toggleListening();
        }
        return;
      }

      if (hudScreen === 'UNIFIED_ROI') {
        await get().toggleListening();
      }
    }
  },

  resetDemo: async () => {
    if (get().isListening) {
      await evenBridge.cancelVoiceCapture();
    }
    bumpStateEpoch();
    const resetRes = await fetch(apiUrl('/api/hyperliquid/reset'), { method: 'POST' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const resetHlState = resetRes?.state ?? null;

    clearPersistedPaperLedger();
    bumpStateEpoch();

    const nextHlBalance = resetHlState ? resetHlState.usdcBalance : 150.0;
    const nextHlWithdrawable = resetHlState
      ? (resetHlState.withdrawableUsd ?? resetHlState.usdcBalance)
      : 150.0;
    const nextHlPositions: HyperliquidPosition[] = resetHlState ? resetHlState.positions : [];
    const nextIsFunded = resetHlState ? Boolean(resetHlState.isFundedOnChain) : false;

    const resetTotals = resetHlState
      ? computePortfolioTotals({
          hlBalanceUsd: nextHlBalance,
          hlPositions: nextHlPositions,
          realizedHlPnl: 0,
          polyBalanceUsd: INITIAL_POLY_BALANCE,
          polyPositions: [],
          realizedPolyPnl: 0,
          initialUnifiedBaselineUsd: null,
        })
      : null;

    set({
      hudScreen: 'HOME',
      isListening: false,
      isRoutingInFlight: false,
      isPerpInFlight: false,
      positionIndex: 0,
      isHlFundedOnChain: nextIsFunded,
      hasLoadedHlState: Boolean(resetHlState),
      hlBalanceUsd: nextHlBalance,
      hlWithdrawableUsd: nextHlWithdrawable,
      realizedHlPnl: 0,
      hlPositions: nextHlPositions,
      ethMidPx: resetHlState?.ethMidPx ?? get().ethMidPx,
      btcMidPx: resetHlState?.btcMidPx ?? get().btcMidPx,
      polyBalanceUsd: INITIAL_POLY_BALANCE,
      realizedPolyPnl: 0,
      polyPositions: [],
      dismissedTelegramAlertId: 0,
      routeSteps: [],
      pendingBet: null,
      pendingPerp: null,
      lastTranscript: '',
      statusBanner: 'Demo reset to initial balances',
      initialUnifiedBaselineUsd: resetTotals
        ? Math.max(1, roundUsd(resetTotals.unifiedUsd - resetTotals.totalLivePnl))
        : null,
    });
    persistAndSyncPaperLedger(get, set, true);
    if (!resetHlState) {
      await get().refreshLiveFeeds();
    }
    syncHud(get);
  },
}));
