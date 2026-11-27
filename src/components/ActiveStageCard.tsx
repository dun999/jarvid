import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { formatSignedPct, formatSignedUsd, roundUsd, shortAddress } from '../lib/balanceMath';
import {
  computePortfolioTotals,
  describeTradeCall,
  getUnreadTelegramAlert,
  useJarvidStore,
} from '../store/jarvidStore';

function formatTimer(closesAtSec?: number, nowSec?: number): string {
  if (!closesAtSec) return 'Live';
  const rem = Math.max(0, closesAtSec - (nowSec ?? Math.floor(Date.now() / 1000)));
  const m = Math.floor(rem / 60);
  const s = rem % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function isErrorBanner(text: string): boolean {
  return /\b(insufficient|exceeds|failed|error|unable|not enabled|not currently active|no mic|rejected|not configured|set telegram)\b/i.test(
    text
  );
}

/**
 * Cardless, lineless contextual stage floating directly on the #F7F6F2 paper canvas.
 * Zero horizontal divider lines; uses quiet spacing & soft hover tint only.
 */
export const ActiveStageCard: React.FC = () => {
  const state = useJarvidStore(
    useShallow((s) => ({
      hudScreen: s.hudScreen,
      statusBanner: s.statusBanner,
      listCursor: s.listCursor,
      positionIndex: s.positionIndex,
      selectedPositionVenue: s.selectedPositionVenue,
      pendingRouteUsd: s.pendingRouteUsd,
      isRoutingInFlight: s.isRoutingInFlight,
      routeSteps: s.routeSteps,
      pendingBet: s.pendingBet,
      pendingPerp: s.pendingPerp,
      isPerpInFlight: s.isPerpInFlight,
      markets: s.markets,
      isHlFundedOnChain: s.isHlFundedOnChain,
      hlRouterAddress: s.hlRouterAddress,
      hlBalanceUsd: s.hlBalanceUsd,
      hlWithdrawableUsd: s.hlWithdrawableUsd,
      realizedHlPnl: s.realizedHlPnl,
      hlPositions: s.hlPositions,
      ethMidPx: s.ethMidPx,
      btcMidPx: s.btcMidPx,
      polyBalanceUsd: s.polyBalanceUsd,
      realizedPolyPnl: s.realizedPolyPnl,
      polyPositions: s.polyPositions,
      backendConnected: s.backendConnected,
      bridgeModeLabel: s.bridgeModeLabel,
      telegramStatus: s.telegramStatus,
      dismissedTelegramAlertId: s.dismissedTelegramAlertId,
      logs: s.logs,
      initialUnifiedBaselineUsd: s.initialUnifiedBaselineUsd,
      setScreen: s.setScreen,
      selectPositionVenue: s.selectPositionVenue,
      stageBetOnMarket: s.stageBetOnMarket,
      stagePerpOrder: s.stagePerpOrder,
      settleExpiredPolymarketBets: s.settleExpiredPolymarketBets,
      confirmActiveAction: s.confirmActiveAction,
      cancelActiveAction: s.cancelActiveAction,
      dismissTelegramAlert: s.dismissTelegramAlert,
      runVoiceCommand: s.runVoiceCommand,
      sendTestTelegram: s.sendTestTelegram,
    }))
  );

  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [activityOpen, setActivityOpen] = useState(false);

  const needsCountdown =
    state.hudScreen === 'LIVE_ODDS' ||
    (state.hudScreen === 'POSITION_DETAIL' && state.selectedPositionVenue === 'polymarket');

  useEffect(() => {
    if (!needsCountdown) return;
    setNowSec(Math.floor(Date.now() / 1000));
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, [needsCountdown]);

  const totals = computePortfolioTotals(state);
  const signUsd = formatSignedUsd;

  const bannerNode = state.statusBanner ? (
    <p
      role="status"
      className={`text-center text-xs px-4 ${
        isErrorBanner(state.statusBanner) ? 'text-rose-700 font-medium' : 'text-[#66645C]'
      }`}
    >
      {state.statusBanner}
    </p>
  ) : null;

  let stageContent: React.ReactNode = null;

  // 1. CONFIRM ROUTE / ROUTING PROGRESS
  if (state.hudScreen === 'CONFIRM_ROUTE' || state.hudScreen === 'ROUTING') {
    const isConfirming = state.hudScreen === 'CONFIRM_ROUTE';
    const hasError = state.routeSteps.some((s) => s.status === 'error');
    const isDone =
      state.hudScreen === 'ROUTING' &&
      state.routeSteps.length > 0 &&
      state.routeSteps.every((s) => s.status === 'done');

    stageContent = (
      <div className="mx-auto max-w-xl px-4 py-2 space-y-4">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-[#141413]">
            {hasError
              ? `Route halted · $${state.pendingRouteUsd.toFixed(2)} USDC`
              : isDone
                ? `Routed $${state.pendingRouteUsd.toFixed(2)} USDC to Polymarket`
                : `Hyperliquid → Polymarket · $${state.pendingRouteUsd.toFixed(2)} USDC`}
          </span>
          <span className="font-mono-tabular text-[#7D7A70]">
            {isConfirming ? '1-Tap Confirm' : hasError ? 'Failed' : isDone ? 'Settled' : 'Routing…'}
          </span>
        </div>

        <div className="space-y-2.5">
          {state.routeSteps.map((step) => (
            <div key={step.step} className="flex items-center justify-between gap-4 text-xs">
              <div className="flex items-center gap-2.5 shrink-0">
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full font-mono-tabular text-[10px] ${
                    step.status === 'done'
                      ? 'bg-[#141413] text-white'
                      : step.status === 'error'
                        ? 'bg-rose-700 text-white'
                        : step.status === 'active'
                          ? 'bg-[#141413]/15 text-[#141413]'
                          : 'bg-[#EAE7DF] text-[#9A978E]'
                  }`}
                >
                  {step.status === 'done' ? (
                    <Check className="h-2.5 w-2.5" />
                  ) : step.status === 'error' ? (
                    <X className="h-2.5 w-2.5" />
                  ) : (
                    step.step
                  )}
                </span>
                <span className="text-[#141413]">{step.label}</span>
              </div>
              <span
                className={`font-mono-tabular text-right truncate ${
                  step.status === 'error' ? 'text-rose-700' : 'text-[#7D7A70]'
                }`}
              >
                {step.detail}
              </span>
            </div>
          ))}
        </div>

        {bannerNode}

        {isConfirming && (
          <div className="flex items-center justify-end gap-4 pt-1 text-xs">
            <button
              type="button"
              onClick={state.cancelActiveAction}
              className="text-[#66645C] hover:text-[#141413] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={state.isRoutingInFlight}
              onClick={() => void state.confirmActiveAction()}
              className="rounded-full bg-[#141413] px-4 py-1.5 font-medium text-white hover:bg-[#2B2B28] disabled:opacity-50 cursor-pointer"
            >
              Confirm
            </button>
          </div>
        )}

        {(hasError || isDone) && (
          <div className="flex items-center justify-end gap-4 pt-1 text-xs">
            <button
              type="button"
              onClick={state.cancelActiveAction}
              className="text-[#66645C] hover:text-[#141413] cursor-pointer"
            >
              Home
            </button>
            {isDone && (
              <button
                type="button"
                onClick={() => state.setScreen('LIVE_ODDS')}
                className="rounded-full bg-[#141413] px-4 py-1.5 font-medium text-white hover:bg-[#2B2B28] cursor-pointer"
              >
                Live Odds
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // 2. LIVE ODDS (Lineless clean list synced with G2 ListContainer)
  else if (state.hudScreen === 'LIVE_ODDS') {
    stageContent = (
      <div className="mx-auto max-w-xl px-4 space-y-2">
        {bannerNode}
        <div className="space-y-1">
          {state.markets.map((mkt, idx) => {
            const isSelected = idx === state.listCursor;
            return (
              <button
                key={mkt.id}
                type="button"
                onClick={() => state.stageBetOnMarket(mkt, 10)}
                className={`w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[#141413]/[0.05] text-[#141413] font-medium'
                    : 'text-[#66645C] hover:bg-[#141413]/[0.03] hover:text-[#141413]'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-sm truncate">{mkt.shortLabel}</span>
                  {!mkt.isLiveFeed && (
                    <span className="font-mono-tabular text-[10px] tracking-wider text-[#B4472F]">
                      SIM
                    </span>
                  )}
                  {mkt.closesAtSec && (
                    <span className="font-mono-tabular text-[11px] text-[#8E8B82]">
                      {formatTimer(mkt.closesAtSec, nowSec)}
                    </span>
                  )}
                </div>

                <span className="font-mono-tabular text-sm font-semibold text-[#141413]">
                  {mkt.priceCents}¢
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // 3. CONFIRM BET (Polymarket)
  else if (state.hudScreen === 'CONFIRM_BET' && state.pendingBet) {
    const { market, amountUsd, shares, estPayoutUsd } = state.pendingBet;
    stageContent = (
      <div className="mx-auto max-w-xl px-4 py-2 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium text-[#141413]">
            <span>
              Buy ${amountUsd.toFixed(2)} {market.shortLabel}
            </span>
            <ArrowRight className="h-3.5 w-3.5 text-[#8E8B82]" />
            <span className="font-mono-tabular text-emerald-700">
              ${estPayoutUsd.toFixed(2)} payout
            </span>
          </div>
          <span className="font-mono-tabular text-xs text-[#66645C]">
            {market.priceCents}¢ · {shares.toFixed(1)} sh
          </span>
        </div>

        {bannerNode}

        <div className="flex items-center justify-end gap-4 text-xs">
          <button
            type="button"
            onClick={state.cancelActiveAction}
            className="text-[#66645C] hover:text-[#141413] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void state.confirmActiveAction()}
            className="rounded-full bg-[#141413] px-4 py-1.5 font-medium text-white hover:bg-[#2B2B28] cursor-pointer"
          >
            Confirm
          </button>
        </div>
      </div>
    );
  }

  // 4. CONFIRM PERP (Hyperliquid Testnet Open / Close)
  else if (state.hudScreen === 'CONFIRM_PERP' && state.pendingPerp) {
    const { coin, side, notionalUsd, estPx } = state.pendingPerp;
    stageContent = (
      <div className="mx-auto max-w-xl px-4 py-2 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium text-[#141413]">
            <span>
              {side === 'CLOSE'
                ? `Close ${coin}-PERP`
                : `${side} $${notionalUsd.toFixed(2)} ${coin}-PERP`}
            </span>
            <ArrowRight className="h-3.5 w-3.5 text-[#8E8B82]" />
            <span className="font-mono-tabular text-[#66645C]">~${estPx.toFixed(2)} IOC</span>
          </div>
          <span className="font-mono-tabular text-xs text-[#7D7A70]">
            {state.isHlFundedOnChain ? 'HL Testnet' : 'Paper Sim'}
          </span>
        </div>

        {bannerNode}

        <div className="flex items-center justify-end gap-4 text-xs">
          <button
            type="button"
            onClick={state.cancelActiveAction}
            className="text-[#66645C] hover:text-[#141413] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={state.isPerpInFlight}
            onClick={() => void state.confirmActiveAction()}
            className="rounded-full bg-[#141413] px-4 py-1.5 font-medium text-white hover:bg-[#2B2B28] disabled:opacity-50 cursor-pointer"
          >
            {state.isPerpInFlight ? 'Signing…' : 'Execute'}
          </button>
        </div>
      </div>
    );
  }

  // 5. POSITION DISAMBIGUATION PICKER (Lineless)
  else if (state.hudScreen === 'POSITION_PICKER') {
    const hlPos = state.hlPositions[0];
    const polyPos = state.polyPositions[0];

    const options = [
      {
        label: `Hyperliquid${hlPos?.isSimulatedFallback ? ' (Sim)' : ''}`,
        right:
          state.hlPositions.length > 0 ? signUsd(totals.hlPnl) : `$${totals.hlEquity.toFixed(2)}`,
        onClick: () => state.selectPositionVenue('hyperliquid', true),
      },
      {
        label: 'Polymarket',
        right:
          state.polyPositions.length > 0
            ? signUsd(totals.polyPnl)
            : `$${totals.polyEquity.toFixed(2)}`,
        onClick: () => state.selectPositionVenue('polymarket', true),
      },
      {
        label: 'Unified Portfolio + ROI',
        right: formatSignedPct(totals.roiPct),
        onClick: () => state.setScreen('UNIFIED_ROI'),
      },
      {
        label: 'Cancel',
        right: '',
        onClick: state.cancelActiveAction,
      },
    ];

    stageContent = (
      <div className="mx-auto max-w-xl px-4 space-y-1">
        {options.map((opt, idx) => (
          <button
            key={opt.label}
            type="button"
            onClick={opt.onClick}
            className={`w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
              state.listCursor === idx
                ? 'bg-[#141413]/[0.05] text-[#141413] font-medium'
                : 'text-[#66645C] hover:bg-[#141413]/[0.03] hover:text-[#141413]'
            }`}
          >
            <span className="text-sm">{opt.label}</span>
            {opt.right && <span className="font-mono-tabular text-xs">{opt.right}</span>}
          </button>
        ))}
      </div>
    );
  }

  // 6. POSITION DETAIL (Multi-position quiet list + Close/Settle actions)
  else if (state.hudScreen === 'POSITION_DETAIL') {
    const isHl = state.selectedPositionVenue === 'hyperliquid';
    const hasExpiredPoly = state.polyPositions.some(
      (p) => p.closesAtSec && p.closesAtSec <= nowSec
    );

    stageContent = (
      <div className="mx-auto max-w-xl px-4 py-1 space-y-2.5">
        {bannerNode}
        {isHl ? (
          state.hlPositions.length > 0 ? (
            <div className="space-y-1">
              {state.hlPositions.map((p, idx) => {
                const coinBase = p.coin.startsWith('BTC') ? 'BTC' : 'ETH';
                return (
                  <div
                    key={`${p.coin}-${idx}`}
                    className={`flex items-center justify-between gap-3 rounded-xl px-3.5 py-2 text-xs ${
                      idx === state.positionIndex ? 'bg-[#141413]/[0.04]' : ''
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-medium text-[#141413]">
                        {p.coin} {p.side} {p.leverage}x
                      </span>
                      {p.isSimulatedFallback && (
                        <span className="rounded bg-[#EAE7DF] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#6E6C64]">
                          SIM
                        </span>
                      )}
                      <span className="font-mono-tabular text-[#8E8B82] truncate">
                        ${p.entryPx.toFixed(1)} → ${p.markPx.toFixed(1)}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        className={`font-mono-tabular font-medium ${
                          roundUsd(p.unrealizedPnl) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {signUsd(p.unrealizedPnl)} ({roundUsd(p.roePct) >= 0 ? '+' : ''}
                        {roundUsd(p.roePct).toFixed(1)}%)
                      </span>
                      <button
                        type="button"
                        onClick={() => state.stagePerpOrder(coinBase, 'CLOSE', 0)}
                        className="text-[11px] text-[#66645C] hover:text-[#141413] cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-center text-xs text-[#6E6C64]">
              No open Hyperliquid perps · ${state.hlWithdrawableUsd.toFixed(2)} withdrawable
            </p>
          )
        ) : state.polyPositions.length > 0 ? (
          <div className="space-y-1">
            {state.polyPositions.map((p, idx) => {
              const expired = Boolean(p.closesAtSec && p.closesAtSec <= nowSec);
              return (
                <div
                  key={p.id}
                  className={`flex items-center justify-between gap-3 rounded-xl px-3.5 py-2 text-xs ${
                    idx === state.positionIndex ? 'bg-[#141413]/[0.04]' : ''
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-[#141413] truncate">{p.label}</span>
                    <span className="font-mono-tabular text-[#8E8B82]">
                      {p.entryCents}¢→{p.currentCents}¢
                    </span>
                    {p.closesAtSec && (
                      <span className="font-mono-tabular text-[11px] text-[#8E8B82]">
                        {expired ? 'Closed' : formatTimer(p.closesAtSec, nowSec)}
                      </span>
                    )}
                  </div>
                  <span
                    className={`font-mono-tabular font-medium shrink-0 ${
                      p.unrealizedPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    ${p.currentValueUsd.toFixed(2)} ({signUsd(p.unrealizedPnl)})
                  </span>
                </div>
              );
            })}
            {hasExpiredPoly && (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => state.settleExpiredPolymarketBets(true)}
                  className="rounded-full bg-[#141413] px-3.5 py-1 text-xs font-medium text-white hover:bg-[#2B2B28] cursor-pointer"
                >
                  Settle Closed
                </button>
              </div>
            )}
          </div>
        ) : (
          <p className="text-center text-xs text-[#6E6C64]">
            No active Polymarket bets · ${state.polyBalanceUsd.toFixed(2)} available
          </p>
        )}
      </div>
    );
  }

  // 7. UNIFIED ROI (Quiet lineless summary breakdown)
  else if (state.hudScreen === 'UNIFIED_ROI') {
    stageContent = (
      <div className="mx-auto max-w-xl px-4 py-1 space-y-1.5 text-xs">
        {bannerNode}
        <div className="flex items-center justify-between px-3 py-1.5">
          <span className="text-[#66645C]">Hyperliquid Testnet</span>
          <span className="font-mono-tabular text-[#141413]">
            ${totals.hlEquity.toFixed(2)}{' '}
            <span className={totals.hlPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
              ({signUsd(totals.hlPnl)})
            </span>
          </span>
        </div>
        <div className="flex items-center justify-between px-3 py-1.5">
          <span className="text-[#66645C]">Polymarket Paper</span>
          <span className="font-mono-tabular text-[#141413]">
            ${totals.polyEquity.toFixed(2)}{' '}
            <span className={totals.polyPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
              ({signUsd(totals.polyPnl)})
            </span>
          </span>
        </div>
        <div className="flex items-center justify-between rounded-xl bg-[#141413]/[0.04] px-3 py-2 font-medium">
          <span className="text-[#141413]">Unified Equity & Live ROI</span>
          <span className="font-mono-tabular text-[#141413]">
            ${totals.unifiedUsd.toFixed(2)}{' '}
            <span className={totals.roiPct >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
              ({formatSignedPct(totals.roiPct)})
            </span>
          </span>
        </div>
      </div>
    );
  }

  // 8. TELEGRAM ALERTS (Read & 1-Tap Execute inbound Telegram signals)
  else if (state.hudScreen === 'TELEGRAM_ALERTS') {
    const alerts = state.telegramStatus?.recentAlerts ?? [];
    stageContent = (
      <div className="mx-auto max-w-xl px-4 py-1 space-y-2.5">
        {bannerNode}
        {alerts.length > 0 ? (
          <div className="space-y-1">
            {alerts.map((a, idx) => (
              <button
                key={a.id}
                type="button"
                onClick={() => void state.runVoiceCommand(a.text, 'telegram')}
                className={`w-full flex items-center justify-between gap-3 rounded-xl px-3.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                  idx === state.listCursor
                    ? 'bg-[#141413]/[0.05] text-[#141413] font-medium'
                    : 'text-[#66645C] hover:bg-[#141413]/[0.03] hover:text-[#141413]'
                }`}
              >
                <span className="truncate">
                  <strong className="font-medium text-[#141413]">{a.from}:</strong> {a.text}
                </span>
                <span className="shrink-0 font-mono-tabular text-[11px] text-[#8E8B82]">Run</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center justify-between px-3 py-1 text-xs text-[#66645C]">
            <span>
              {state.telegramStatus?.configured
                ? `Telegram ${state.telegramStatus.botUsername || 'Bot'} connected (${state.telegramStatus.sentCount} receipts sent)`
                : state.telegramStatus?.botTokenSet
                  ? `Bot ${state.telegramStatus.botUsername || ''} ready — send /start in Telegram to auto-link your chat`
                  : 'Set TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID in .env to link Telegram'}
            </span>
            <button
              type="button"
              onClick={() => void state.sendTestTelegram()}
              className="shrink-0 font-medium text-[#141413] hover:underline cursor-pointer"
            >
              Test Ping
            </button>
          </div>
        )}
      </div>
    );
  } else if (state.hudScreen === 'HOME') {
    const unreadTg = getUnreadTelegramAlert(state);
    if (unreadTg) {
      stageContent = (
        <div className="mx-auto max-w-xl px-4 space-y-2">
          {bannerNode}
          <div className="flex items-center justify-between gap-3 rounded-xl bg-[#141413]/[0.04] px-3.5 py-2 text-xs">
            <span className="truncate text-[#4E4C46]">
              <strong className="font-medium text-[#141413]">
                {describeTradeCall(unreadTg.text)}
              </strong>{' '}
              · Telegram {unreadTg.from}: &ldquo;{unreadTg.text}&rdquo;
            </span>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => state.dismissTelegramAlert(unreadTg.id)}
                className="text-[#66645C] hover:text-[#141413] cursor-pointer"
              >
                Skip
              </button>
              <button
                type="button"
                onClick={() => {
                  state.dismissTelegramAlert(unreadTg.id);
                  void state.runVoiceCommand(unreadTg.text, 'telegram');
                }}
                className="rounded-full bg-[#141413] px-3 py-1 font-medium text-white hover:bg-[#2B2B28] cursor-pointer"
              >
                Review
              </button>
            </div>
          </div>
        </div>
      );
    } else if (bannerNode) {
      stageContent = <div className="mx-auto max-w-xl">{bannerNode}</div>;
    }
  } else if (bannerNode) {
    stageContent = <div className="mx-auto max-w-xl">{bannerNode}</div>;
  }

  return (
    <div className="space-y-3">
      {stageContent}

      {/* Quiet, Collapsed-by-Default Telemetry Whisper (Preserves Exact Serene Canvas) */}
      <div className="mx-auto max-w-xl px-4 text-center">
        <button
          type="button"
          onClick={() => setActivityOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-[#9A978E] transition-colors hover:text-[#141413] cursor-pointer"
        >
          <span>
            ETH ${state.ethMidPx.toFixed(0)} · BTC ${state.btcMidPx.toFixed(0)} ·{' '}
            {state.isHlFundedOnChain ? 'On-Chain Testnet' : 'Paper Sim'}
            {state.telegramStatus?.configured ? ' · TG Live' : ''} · Activity ({state.logs.length})
          </span>
          {activityOpen ? (
            <ChevronUp className="h-3 w-3" />
          ) : (
            <ChevronDown className="h-3 w-3" />
          )}
        </button>

        {activityOpen && (
          <div className="mt-3 rounded-2xl bg-[#EFECE4]/70 px-4 py-3 text-left text-[11px] font-mono-tabular text-[#5E5C55] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[#6E6C64]">
              <span>
                {state.bridgeModeLabel} · {state.backendConnected ? 'API :5174' : 'Direct Read-Only'}
              </span>
              <span>
                Router {shortAddress(state.hlRouterAddress)}
              </span>
              <button
                type="button"
                onClick={() => state.setScreen('TELEGRAM_ALERTS')}
                className="text-[#141413] hover:underline cursor-pointer"
              >
                Telegram {state.telegramStatus?.configured ? 'Connected' : 'Setup'}
              </button>
            </div>

            {state.logs.length > 0 ? (
              <div className="max-h-36 overflow-y-auto space-y-1 text-[11px]">
                {state.logs.slice(0, 12).map((entry) => (
                  <div key={entry.id} className="flex gap-2">
                    <span className="text-[#9A978E] shrink-0">{entry.ts}</span>
                    <span className="text-[#141413] font-medium shrink-0">{entry.source}</span>
                    <span className="truncate">{entry.message}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[#8E8B82]">No bridge activity logged yet.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
