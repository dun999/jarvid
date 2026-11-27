import React, { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { buildHudPayload, useJarvidStore } from '../store/jarvidStore';
import type { HudScreen } from '../types';

const SCREEN_LABELS: Record<HudScreen, string> = {
  HOME: 'Standby',
  LISTENING: 'Listening',
  CONFIRM_ROUTE: 'Confirm',
  ROUTING: 'Settling',
  LIVE_ODDS: 'Odds',
  CONFIRM_BET: 'Order',
  CONFIRM_PERP: 'Perp',
  POSITION_PICKER: 'Positions',
  POSITION_DETAIL: 'Position',
  UNIFIED_ROI: 'Summary',
  TELEGRAM_ALERTS: 'Telegram',
};

/**
 * Slim standalone Even G2 576x288 Optical Display Dock.
 * Zero internal divider lines; fixed-height optical lens prevents vertical layout bounce
 * while responding interactively via voice/text or the 4 G2 temple inputs.
 */
export const G2WaveguidePanel: React.FC = () => {
  const hudState = useJarvidStore(
    useShallow((s) => ({
      hudScreen: s.hudScreen,
      isListening: s.isListening,
      isTranscribing: s.isTranscribing,
      jarvidGreeting: s.jarvidGreeting,
      lastTranscript: s.lastTranscript,
      statusBanner: s.statusBanner,
      listCursor: s.listCursor,
      positionIndex: s.positionIndex,
      selectedPositionVenue: s.selectedPositionVenue,
      isHlFundedOnChain: s.isHlFundedOnChain,
      hlBalanceUsd: s.hlBalanceUsd,
      hlWithdrawableUsd: s.hlWithdrawableUsd,
      realizedHlPnl: s.realizedHlPnl,
      hlPositions: s.hlPositions,
      polyBalanceUsd: s.polyBalanceUsd,
      realizedPolyPnl: s.realizedPolyPnl,
      markets: s.markets,
      polyPositions: s.polyPositions,
      pendingRouteUsd: s.pendingRouteUsd,
      routeSteps: s.routeSteps,
      pendingBet: s.pendingBet,
      pendingPerp: s.pendingPerp,
      telegramStatus: s.telegramStatus,
      dismissedTelegramAlertId: s.dismissedTelegramAlertId,
      simulatorOpen: s.simulatorOpen,
      initialUnifiedBaselineUsd: s.initialUnifiedBaselineUsd,
      handleGesture: s.handleGesture,
      setSimulatorOpen: s.setSimulatorOpen,
      cycleGreeting: s.cycleGreeting,
    }))
  );
  const { handleGesture, setSimulatorOpen, cycleGreeting } = hudState;
  const hud = buildHudPayload(hudState as any);
  const [isHoldingPtt, setIsHoldingPtt] = useState(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);
  const suppressNextClickRef = useRef(false);

  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(() => clearHoldTimer, []);

  const handleTapPointerDown = () => {
    clearHoldTimer();
    longPressFiredRef.current = false;
    holdTimerRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      setIsHoldingPtt(true);
      void handleGesture('LONG_PRESS_START');
    }, 320);
  };

  const handleTapPointerRelease = () => {
    clearHoldTimer();
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      suppressNextClickRef.current = true;
      setIsHoldingPtt(false);
      void handleGesture('LONG_PRESS_END');
    }
  };

  // Subtle living ambient greeting rotation while idle on HOME
  useEffect(() => {
    const timer = setInterval(() => {
      cycleGreeting(false);
    }, 11000);
    return () => clearInterval(timer);
  }, [cycleGreeting]);

  return (
    <div className="mx-auto max-w-xl px-4">
      <div className="rounded-2xl bg-[#0B100E] px-4 sm:px-5 py-4 text-[#E4EBE6] shadow-[0_22px_48px_-20px_rgba(11,16,14,0.45)]">
        <div className="flex items-center justify-between gap-2 pb-3">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#6BFF95] animate-pulse-subtle" />
            <span className="text-xs font-medium text-[#C7D4CC] shrink-0">Even G2</span>
            <span className="font-mono-tabular text-[11px] text-[#5B6E62] truncate">
              · {hudState.isTranscribing ? 'Thinking' : SCREEN_LABELS[hudState.hudScreen]}
            </span>
          </div>

          <div className="inline-flex shrink-0 items-center gap-0.5 sm:gap-1 rounded-lg bg-white/[0.05] p-0.5 font-mono-tabular text-[11px]">
            <button
              type="button"
              title="Click: 1-Tap · Hold: Push-to-Talk"
              onPointerDown={handleTapPointerDown}
              onPointerUp={handleTapPointerRelease}
              onPointerLeave={handleTapPointerRelease}
              onPointerCancel={handleTapPointerRelease}
              onContextMenu={(e) => e.preventDefault()}
              onClick={() => {
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  return;
                }
                void handleGesture('SINGLE_TAP');
              }}
              className={`rounded-md px-2 sm:px-2.5 py-1 transition-colors cursor-pointer select-none touch-none ${
                isHoldingPtt
                  ? 'bg-[#6BFF95]/20 text-[#9BFFB8]'
                  : 'text-white hover:bg-white/10'
              }`}
            >
              {isHoldingPtt ? 'Hold' : 'Tap'}
            </button>
            <button
              type="button"
              onClick={() => void handleGesture('DOUBLE_TAP')}
              className="rounded-md px-2 sm:px-2.5 py-1 text-[#A7B9AE] transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
            >
              2×
            </button>
            <button
              type="button"
              onClick={() => void handleGesture('SWIPE_UP')}
              className="rounded-md px-1.5 sm:px-2 py-1 text-[#A7B9AE] transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
            >
              ↑
            </button>
            <button
              type="button"
              onClick={() => void handleGesture('SWIPE_DOWN')}
              className="rounded-md px-1.5 sm:px-2 py-1 text-[#A7B9AE] transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
            >
              ↓
            </button>
            <button
              type="button"
              onClick={() => setSimulatorOpen(!hudState.simulatorOpen)}
              title="Open floating 576×288 Glasses Display simulator"
              className={`rounded-md px-1.5 sm:px-2 py-1 transition-colors cursor-pointer ${
                hudState.simulatorOpen
                  ? 'bg-[#6BFF95]/18 text-[#9BFFB8]'
                  : 'text-[#A7B9AE] hover:bg-white/10 hover:text-white'
              }`}
            >
              Sim
            </button>
          </div>
        </div>

        {/* 576x288 Monochrome Waveguide Lens (fixed height prevents vertical bounce) */}
        <div className="h-[172px] flex flex-col justify-center overflow-hidden rounded-xl bg-[#060908] px-4 py-3 font-mono-tabular text-xs leading-relaxed text-[#72FF9D]">
          {hud.mode === 'TEXT' ? (
            <div className="space-y-1">
              {hud.lines.map((line, idx) => {
                const isInteractiveGreeting = hudState.hudScreen === 'HOME' && idx === 1;
                return (
                  <div
                    key={idx}
                    onClick={isInteractiveGreeting ? () => cycleGreeting(true) : undefined}
                    title={isInteractiveGreeting ? 'Cycle greeting' : undefined}
                    className={`min-h-[1.1rem] whitespace-pre-wrap ${
                      idx === 0
                        ? 'font-semibold text-[#9BFFB8]'
                        : isInteractiveGreeting
                          ? 'text-[#B5FFCA] cursor-pointer hover:text-white'
                          : idx === 3
                            ? 'text-[11px] text-[#72FF9D]/55 pt-1.5'
                            : 'text-[#72FF9D]/82'
                    }`}
                  >
                    {line}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-1">
              {hud.headerText && (
                <div className="px-2 pb-1 text-[11px] font-semibold text-[#9BFFB8]">
                  {hud.headerText}
                </div>
              )}
              {hud.items.map((item, idx) => (
                <div
                  key={idx}
                  className={`px-2 py-0.5 rounded text-[11px] ${
                    idx === hud.selectedIndex
                      ? 'bg-[#72FF9D]/14 text-[#A7FFC0]'
                      : 'text-[#72FF9D]/65'
                  }`}
                >
                  {idx === hud.selectedIndex ? `> ${item}` : `  ${item}`}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
