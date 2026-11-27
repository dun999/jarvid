import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Layers } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { formatSignedPct, formatSignedUsd, shortAddress } from '../lib/balanceMath';
import { computePortfolioTotals, useJarvidStore } from '../store/jarvidStore';

/**
 * Official Polymarket Vector Mark (from polymarket.com/icons/safari-pinned-tab.svg)
 */
const PolymarketLogo: React.FC<{ className?: string }> = ({ className = 'h-6 w-6' }) => (
  <svg
    viewBox="0 0 2184 2184"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <g transform="translate(0,2184) scale(0.1,-0.1)">
      <path d="M10445 15709 c-2667 -764 -4860 -1391 -4872 -1394 l-23 -5 0 -3345 0 -3344 23 -7 c79 -25 9722 -2782 9724 -2780 2 1 2 2761 1 6133 l-3 6129 -4850 -1387z m3915 -1910 c0 -1939 -1 -2041 -17 -2037 -160 43 -7100 2032 -7105 2037 -7 6 7068 2037 7105 2040 16 1 17 -102 17 -2040z m-4263 -1806 c1976 -565 3591 -1028 3590 -1029 -4 -4 -7141 -2045 -7169 -2051 l-28 -5 0 2056 c0 1131 3 2056 8 2056 4 0 1623 -462 3599 -1027z m4263 -3864 l0 -2041 -27 5 c-16 3 -1617 460 -3560 1016 -1942 556 -3535 1011 -3539 1011 -4 0 -4 3 0 7 5 6 7095 2040 7119 2042 4 1 7 -918 7 -2040z" />
    </g>
  </svg>
);

type CarouselSlideId = 'hyperliquid' | 'polymarket' | 'odds' | 'unified';

function formatTimer(closesAtSec?: number, nowSec?: number): string {
  if (!closesAtSec) return 'Live';
  const rem = Math.max(0, closesAtSec - (nowSec ?? Math.floor(Date.now() / 1000)));
  const m = Math.floor(rem / 60);
  const s = rem % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function mod4(n: number): number {
  return ((n % 4) + 4) % 4;
}

/**
 * Uniform-Height Infinite PS5-Style Sliding Carousel.
 * Every card shares identical proportions (368×200 on desktop), zero internal divider lines,
 * and zero mismatched square/rectangle jumps. Monotonic slot keys guarantee silky 60fps
 * infinite sliding via click, ←/→ keyboard, horizontal trackpad flick, or Even G2 gestures.
 */
export const PS5VenueCarousel: React.FC = () => {
  const state = useJarvidStore(
    useShallow((s) => ({
      hudScreen: s.hudScreen,
      selectedPositionVenue: s.selectedPositionVenue,
      hlTraderAddress: s.hlTraderAddress,
      isHlFundedOnChain: s.isHlFundedOnChain,
      hlBalanceUsd: s.hlBalanceUsd,
      realizedHlPnl: s.realizedHlPnl,
      hlPositions: s.hlPositions,
      polyBalanceUsd: s.polyBalanceUsd,
      realizedPolyPnl: s.realizedPolyPnl,
      markets: s.markets,
      polyPositions: s.polyPositions,
      initialUnifiedBaselineUsd: s.initialUnifiedBaselineUsd,
      setScreen: s.setScreen,
      selectPositionVenue: s.selectPositionVenue,
    }))
  );
  const totals = computePortfolioTotals(state);

  // Monotonic integer cursor so wrapping never teleports DOM nodes
  const [cursor, setCursor] = useState<number>(0);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [isMobile, setIsMobile] = useState(false);
  const wheelLockRef = useRef<number>(0);
  const touchStartXRef = useRef<number | null>(null);
  const cursorRef = useRef<number>(0);
  cursorRef.current = cursor;

  useEffect(() => {
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const slideToTarget = (targetIdx: number) => {
    setCursor((prev) => {
      const cur = mod4(prev);
      let diff = targetIdx - cur;
      if (diff > 2) diff -= 4;
      if (diff < -2) diff += 4;
      return prev + diff;
    });
  };

  // Sync carousel smoothly when Even G2 voice or temple gestures switch screens
  useEffect(() => {
    if (state.hudScreen === 'LIVE_ODDS' || state.hudScreen === 'CONFIRM_BET') {
      slideToTarget(2);
    } else if (state.hudScreen === 'CONFIRM_ROUTE' || state.hudScreen === 'ROUTING') {
      slideToTarget(1);
    } else if (state.hudScreen === 'CONFIRM_PERP') {
      slideToTarget(0);
    } else if (state.hudScreen === 'UNIFIED_ROI') {
      slideToTarget(3);
    } else if (state.hudScreen === 'POSITION_DETAIL' || state.hudScreen === 'HOME') {
      slideToTarget(state.selectedPositionVenue === 'polymarket' ? 1 : 0);
    }
  }, [state.hudScreen, state.selectedPositionVenue]);

  const SLIDE_IDS: CarouselSlideId[] = ['hyperliquid', 'polymarket', 'odds', 'unified'];

  const handleSelectSlot = useCallback(
    (slot: number) => {
      setCursor(slot);
      const chosen = SLIDE_IDS[mod4(slot)];
      const curScreen = useJarvidStore.getState().hudScreen;
      if (chosen === 'odds') {
        state.setScreen('LIVE_ODDS');
      } else if (chosen === 'unified') {
        state.setScreen('UNIFIED_ROI');
      } else if (chosen === 'hyperliquid' || chosen === 'polymarket') {
        if (curScreen === 'LIVE_ODDS' || curScreen === 'UNIFIED_ROI') {
          state.selectPositionVenue(chosen, false);
          state.setScreen('HOME');
        } else {
          state.selectPositionVenue(chosen, false);
        }
      }
    },
    [state.setScreen, state.selectPositionVenue]
  );

  // Keyboard ← / → sliding (synced with G2 HUD & ActiveStageCard)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl?.tagName === 'INPUT' ||
        activeEl?.tagName === 'TEXTAREA' ||
        activeEl?.isContentEditable
      ) {
        return;
      }
      if (e.key === 'ArrowRight') {
        handleSelectSlot(cursorRef.current + 1);
      } else if (e.key === 'ArrowLeft') {
        handleSelectSlot(cursorRef.current - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSelectSlot]);

  const hlPos = state.hlPositions[0];
  const polyPos = state.polyPositions[0];
  const btcUp = state.markets[0];
  const formatSigned = formatSignedUsd;

  const slides: Array<{
    id: CarouselSlideId;
    name: string;
    tag: string;
    metric: string;
    subLeft: string;
    subRight: string;
    subPositive: boolean;
    gradient: string;
    icon: React.ReactNode;
    ambientDetail: string;
  }> = [
    {
      id: 'hyperliquid',
      name: 'Hyperliquid',
      tag: state.isHlFundedOnChain ? 'TESTNET' : 'PAPER SIM',
      metric: `$${totals.hlEquity.toFixed(2)}`,
      subLeft:
        state.hlPositions.length > 1
          ? `${state.hlPositions.length} open perps`
          : hlPos
            ? `${hlPos.coin} ${hlPos.side}${hlPos.isSimulatedFallback ? ' · SIM' : ''}`
            : 'No open perp',
      subRight:
        state.hlPositions.length > 0 || state.realizedHlPnl !== 0
          ? formatSigned(totals.hlPnl)
          : 'Ready',
      subPositive: totals.hlPnl >= 0,
      gradient:
        'radial-gradient(115% 95% at 96% 4%, rgba(151, 252, 228, 0.16) 0%, transparent 56%), linear-gradient(145deg, #0C231E 0%, #12312A 58%, #081915 100%)',
      icon: (
        <img
          src="./logos/hyperliquid.png"
          alt="Hyperliquid"
          className="h-6 w-6 object-contain shrink-0"
        />
      ),
      ambientDetail: hlPos
        ? `${hlPos.coin} ${hlPos.side} ${hlPos.leverage}x${hlPos.isSimulatedFallback ? ' [SIM]' : ''} · Entry $${hlPos.entryPx.toFixed(2)} · Mark $${hlPos.markPx.toFixed(2)} · ${formatSigned(totals.hlPnl)}`
        : `Hyperliquid Testnet · ${shortAddress(state.hlTraderAddress)} · Zero-fee usdSend & perps ready`,
    },
    {
      id: 'polymarket',
      name: 'Polymarket',
      tag: 'PAPER',
      metric: `$${totals.polyEquity.toFixed(2)}`,
      subLeft:
        state.polyPositions.length > 1
          ? `${state.polyPositions.length} active bets`
          : polyPos
            ? polyPos.label
            : 'No active bet',
      subRight:
        state.polyPositions.length > 0 || state.realizedPolyPnl !== 0
          ? formatSigned(totals.polyPnl)
          : 'Ready',
      subPositive: totals.polyPnl >= 0,
      gradient:
        'radial-gradient(115% 95% at 96% 4%, rgba(147, 197, 253, 0.22) 0%, transparent 56%), linear-gradient(145deg, #132148 0%, #1C326B 58%, #0E1938 100%)',
      icon: <PolymarketLogo className="h-6 w-6 text-white shrink-0" />,
      ambientDetail: polyPos
        ? `Cash $${state.polyBalanceUsd.toFixed(2)} · Open $${totals.polyValue.toFixed(2)} · ${polyPos.label} (${polyPos.entryCents}¢ → ${polyPos.currentCents}¢) · ${formatSigned(totals.polyPnl)}`
        : 'Polymarket CLOB connected · Speak to route funds or check live odds',
    },
    {
      id: 'odds',
      name: 'Live Odds',
      tag: '5-MIN CLOB',
      metric: btcUp ? `${btcUp.priceCents}¢` : '--',
      subLeft: btcUp ? btcUp.shortLabel : 'BTC 5m Up',
      subRight: btcUp?.closesAtSec ? formatTimer(btcUp.closesAtSec, nowSec) : 'Live',
      subPositive: true,
      gradient:
        'radial-gradient(115% 95% at 96% 4%, rgba(110, 231, 183, 0.14) 0%, transparent 56%), linear-gradient(145deg, #17181A 0%, #232528 58%, #111214 100%)',
      icon: <Activity className="h-5 w-5 text-emerald-400 shrink-0" />,
      ambientDetail: btcUp
        ? `${btcUp.title} · Up ${btcUp.priceCents}¢ / Down ${100 - btcUp.priceCents}¢ · Closes in ${formatTimer(btcUp.closesAtSec, nowSec)}`
        : 'Streaming real-time Polymarket 5-minute crypto midpoints',
    },
    {
      id: 'unified',
      name: 'Unified',
      tag: 'PORTFOLIO',
      metric: `$${totals.unifiedUsd.toFixed(2)}`,
      subLeft: `${state.hlPositions.length + state.polyPositions.length} active position${state.hlPositions.length + state.polyPositions.length === 1 ? '' : 's'}`,
      subRight: formatSignedPct(totals.roiPct),
      subPositive: totals.roiPct >= 0,
      gradient:
        'radial-gradient(115% 95% at 96% 4%, rgba(254, 243, 199, 0.14) 0%, transparent 56%), linear-gradient(145deg, #1C1B18 0%, #2B2924 58%, #141311 100%)',
      icon: <Layers className="h-5 w-5 text-[#F5EFE0] shrink-0" />,
      ambientDetail: `Combined net equity · Hyperliquid $${totals.hlEquity.toFixed(2)} + Polymarket $${totals.polyEquity.toFixed(2)} · Live ROI ${formatSigned(totals.totalLivePnl)}`,
    },
  ];

  const activeSlide = slides[mod4(cursor)];
  const cardW = isMobile ? 276 : 368;
  const cardH = isMobile ? 172 : 200;
  const stride = isMobile ? 290 : 382;
  const edgeFade = isMobile ? '4%' : '11%';
  const visibleSlots = [cursor - 2, cursor - 1, cursor, cursor + 1, cursor + 2];

  return (
    <div className="space-y-4">
      {/* Shared Single SVG Fractal Grain Filter (Zero duplicate filter IDs across slides) */}
      <svg className="sr-only" aria-hidden="true">
        <filter id="jarvid-tile-grain">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.82"
            numOctaves="4"
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
      </svg>

      {/* Uniform-Height Horizontal Sliding Stage with Soft Edge Fade into #F7F6F2 */}
      <div
        className="relative w-full overflow-hidden select-none"
        style={{
          height: cardH + 64,
          WebkitMaskImage: `linear-gradient(to right, transparent 0%, black ${edgeFade}, black calc(100% - ${edgeFade}), transparent 100%)`,
          maskImage: `linear-gradient(to right, transparent 0%, black ${edgeFade}, black calc(100% - ${edgeFade}), transparent 100%)`,
        }}
        onWheel={(e) => {
          if (Math.abs(e.deltaX) > 22) {
            const now = Date.now();
            if (now - wheelLockRef.current < 260) return;
            wheelLockRef.current = now;
            const nextSlot = e.deltaX > 0 ? cursor + 1 : cursor - 1;
            handleSelectSlot(nextSlot);
          }
        }}
        onTouchStart={(e) => {
          touchStartXRef.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          const startX = touchStartXRef.current;
          const endX = e.changedTouches[0]?.clientX ?? null;
          touchStartXRef.current = null;
          if (startX === null || endX === null) return;
          const dx = startX - endX;
          if (Math.abs(dx) > 36) {
            handleSelectSlot(dx > 0 ? cursor + 1 : cursor - 1);
          }
        }}
      >
        {visibleSlots.map((slot) => {
          const item = slides[mod4(slot)];
          const delta = slot - cursor;
          const absDelta = Math.abs(delta);
          const isActive = delta === 0;

          const translateX = delta * stride;
          const scale = isActive ? 1 : absDelta === 1 ? 0.94 : 0.88;
          const opacity = isActive ? 1 : absDelta === 1 ? 0.64 : 0;
          const zIndex = isActive ? 30 : absDelta === 1 ? 20 : 10;

          return (
            <div
              key={slot}
              role="button"
              tabIndex={isActive ? 0 : -1}
              onClick={() => handleSelectSlot(slot)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleSelectSlot(slot);
                }
              }}
              style={{
                width: cardW,
                height: cardH,
                left: '50%',
                top: '50%',
                marginLeft: -cardW / 2,
                marginTop: -cardH / 2,
                backgroundImage: item.gradient,
                transform: `translate3d(${translateX}px, 0, 0) scale(${scale})`,
                opacity,
                zIndex,
                pointerEvents: absDelta <= 1 ? 'auto' : 'none',
                transition:
                  'transform 460ms cubic-bezier(0.22, 1, 0.36, 1), opacity 380ms ease, box-shadow 380ms ease',
              }}
              className={`absolute overflow-hidden rounded-2xl p-6 text-white cursor-pointer focus:outline-none ${
                isActive
                  ? 'shadow-[0_26px_54px_-18px_rgba(14,18,16,0.44)] ring-1 ring-inset ring-white/15'
                  : 'shadow-[0_14px_30px_-16px_rgba(14,18,16,0.28)] hover:opacity-80 ring-1 ring-inset ring-white/10'
              }`}
            >
              {/* Tactile Matte Anodized Grain (only rasterize on visible slides) */}
              {absDelta <= 1 && (
                <svg
                  className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.14] mix-blend-overlay"
                  aria-hidden="true"
                >
                  <rect width="100%" height="100%" filter="url(#jarvid-tile-grain)" />
                </svg>
              )}

              {/* Card Body — Zero Internal Divider Lines */}
              <div className="relative z-10 flex h-full flex-col justify-between">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    {item.icon}
                    <span className="text-[15px] font-semibold tracking-tight text-white">
                      {item.name}
                    </span>
                  </div>
                  <span className="font-mono-tabular text-[10px] tracking-widest text-white/55">
                    {item.tag}
                  </span>
                </div>

                <div className="font-mono-tabular text-[34px] sm:text-[38px] font-semibold tracking-tight leading-none text-white">
                  {item.metric}
                </div>

                <div className="flex items-center justify-between text-xs text-white/70">
                  <span className="truncate">{item.subLeft}</span>
                  <span
                    className={`font-mono-tabular font-medium ${
                      item.subPositive ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {item.subRight}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Single Quiet Cardless Detail Whisper */}
      <p className="text-center font-mono-tabular text-xs text-[#6E6C64] px-4">
        {activeSlide.ambientDetail}
      </p>
    </div>
  );
};
