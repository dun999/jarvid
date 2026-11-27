import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { buildSdkPageContainerConfig, G2_CONTEXT_MENU_ITEMS } from '../lib/evenBridge';
import { buildHudPayload, useJarvidStore } from '../store/jarvidStore';

/**
 * In-Browser Even G2 Glasses Display Simulator (mirrors `evenhub-simulator` 576x288).
 * Floating, draggable window rendering the exact SDK container payload (`buildSdkPageContainerConfig`)
 * with native Up / Down / Click / Double Click / Long Press / Menu / Screenshot hardware controls.
 */
export const EvenG2SimulatorModal: React.FC = () => {
  const hudState = useJarvidStore(
    useShallow((s) => ({
      simulatorOpen: s.simulatorOpen,
      hudScreen: s.hudScreen,
      isListening: s.isListening,
      isTranscribing: s.isTranscribing,
      micLevel: s.micLevel,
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
      initialUnifiedBaselineUsd: s.initialUnifiedBaselineUsd,
      handleGesture: s.handleGesture,
      handleMenuAction: s.handleMenuAction,
      setSimulatorOpen: s.setSimulatorOpen,
    }))
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuCursor, setMenuCursor] = useState(0);
  const [isHoldingLongPress, setIsHoldingLongPress] = useState(false);
  const [snapFlash, setSnapFlash] = useState(false);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragOriginRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );

  const hud = buildHudPayload(hudState as any);
  const sdkCfg = buildSdkPageContainerConfig(hud);
  const isNativeList = Boolean(sdkCfg.listObject && sdkCfg.listObject.length > 0);
  const listItems = isNativeList ? sdkCfg.listObject![0].itemContainer?.itemName ?? [] : [];
  const bodyLines = sdkCfg.bodyContent ? sdkCfg.bodyContent.split('\n') : [];

  const handleUp = useCallback(() => {
    if (menuOpen) {
      setMenuCursor((c) => Math.max(0, c - 1));
      return;
    }
    void hudState.handleGesture('SWIPE_UP');
  }, [menuOpen, hudState.handleGesture]);

  const handleDown = useCallback(() => {
    if (menuOpen) {
      setMenuCursor((c) => Math.min(G2_CONTEXT_MENU_ITEMS.length - 1, c + 1));
      return;
    }
    void hudState.handleGesture('SWIPE_DOWN');
  }, [menuOpen, hudState.handleGesture]);

  const handleClick = useCallback(() => {
    if (menuOpen) {
      const chosen = G2_CONTEXT_MENU_ITEMS[menuCursor];
      setMenuOpen(false);
      if (chosen) {
        void hudState.handleMenuAction(chosen.itemID);
      }
      return;
    }
    void hudState.handleGesture('SINGLE_TAP');
  }, [menuOpen, menuCursor, hudState.handleMenuAction, hudState.handleGesture]);

  const handleDoubleClick = useCallback(() => {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    void hudState.handleGesture('DOUBLE_TAP');
  }, [menuOpen, hudState.handleGesture]);

  const handleToggleMenu = useCallback(() => {
    setMenuOpen((open) => {
      if (!open) setMenuCursor(0);
      return !open;
    });
  }, []);

  const handleLongPressDown = () => {
    if (menuOpen) setMenuOpen(false);
    setIsHoldingLongPress(true);
    void hudState.handleGesture('LONG_PRESS_START');
  };

  const handleLongPressUp = () => {
    if (!isHoldingLongPress) return;
    setIsHoldingLongPress(false);
    void hudState.handleGesture('LONG_PRESS_END');
  };

  // Dragging by the simulator title bar
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!dragOriginRef.current) return;
      const dx = e.clientX - dragOriginRef.current.startX;
      const dy = e.clientY - dragOriginRef.current.startY;
      setOffset({
        x: dragOriginRef.current.origX + dx,
        y: dragOriginRef.current.origY + dy,
      });
    };
    const onUp = () => {
      dragOriginRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  // Keyboard controls while simulator window is open (ignore when typing in inputs)
  useEffect(() => {
    if (!hudState.simulatorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable) return;
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleUp();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleDown();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleClick();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleDoubleClick();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        handleToggleMenu();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hudState.simulatorOpen, handleUp, handleDown, handleClick, handleDoubleClick, handleToggleMenu]);

  // Export authentic 576x288 PNG framebuffer snapshot (just like `evenhub-simulator`)
  const handleCapturePng = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 576;
    canvas.height = 288;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, 576, 288);

    ctx.textBaseline = 'top';
    if (menuOpen) {
      ctx.font = '300 20px "IBM Plex Sans", monospace';
      ctx.fillStyle = '#2DFF6A';
      ctx.fillText('MENU', 14, 14);
      G2_CONTEXT_MENU_ITEMS.forEach((item, idx) => {
        const y = 64 + idx * 40;
        const selected = idx === menuCursor;
        if (selected) {
          ctx.strokeStyle = '#2DFF6A';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.roundRect(10, y - 6, 280, 34, 8);
          ctx.stroke();
        }
        ctx.fillStyle = selected ? '#47FF7D' : '#1E8E40';
        ctx.fillText(item.itemName, 20, y);
      });
    } else {
      ctx.font = '300 21px "IBM Plex Sans", monospace';
      ctx.fillStyle = '#2DFF6A';
      ctx.fillText(sdkCfg.headerContent, 12, 12);

      if (isNativeList) {
        listItems.forEach((item, idx) => {
          const y = 78 + idx * 44;
          const selected = idx === hudState.listCursor;
          if (selected) {
            ctx.strokeStyle = '#2DFF6A';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(10, y - 8, Math.min(548, Math.max(120, item.length * 12 + 34)), 38, 10);
            ctx.stroke();
          }
          ctx.fillStyle = selected ? '#47FF7D' : '#1F9644';
          ctx.fillText(item, 22, y);
        });
      } else {
        ctx.font = '300 20px "IBM Plex Sans", monospace';
        ctx.fillStyle = '#28D95C';
        bodyLines.forEach((line, idx) => {
          ctx.fillText(line, 12, 66 + idx * 36);
        });
      }
    }

    const link = document.createElement('a');
    link.download = `jarvid-g2-${Date.now()}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();

    setSnapFlash(true);
    setTimeout(() => setSnapFlash(false), 180);
  };

  if (!hudState.simulatorOpen) return null;

  return (
    <div className="fixed bottom-3 left-1/2 -translate-x-1/2 sm:left-auto sm:translate-x-0 sm:bottom-5 sm:right-5 z-50 w-[calc(100vw-16px)] max-w-[600px] select-none">
      <div
        className="overflow-hidden rounded-xl border border-black/25 bg-[#1C1D1E] shadow-[0_28px_70px_-15px_rgba(0,0,0,0.62)]"
        style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
      >
        {/* Native-Style Simulator Window Title Bar (draggable) */}
        <div
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            dragOriginRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: offset.x,
              origY: offset.y,
            };
          }}
          className="flex items-center justify-between bg-[#E6E5E2] px-3 py-1.5 sm:px-3.5 sm:py-2 text-[#1D1D1C] cursor-grab active:cursor-grabbing touch-none"
        >
          <span className="font-mono-tabular text-[10px] sm:text-[11px] text-[#6A6862]">576×288</span>
          <span className="text-[12px] sm:text-[13px] font-semibold tracking-tight">
            Glasses Display
          </span>
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              hudState.setSimulatorOpen(false);
            }}
            aria-label="Close Glasses Display simulator"
            className="rounded p-0.5 text-[#3B3A37] hover:bg-black/10 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* True 2:1 (576x288) Monochrome Green Even G2 Optical Framebuffer */}
        <div
          className={`relative w-full aspect-[2/1] bg-black px-3 py-2 sm:px-4 sm:py-3.5 font-mono-tabular overflow-hidden transition-opacity ${
            snapFlash ? 'opacity-65' : 'opacity-100'
          }`}
        >
          {menuOpen ? (
            <div className="flex h-full flex-col">
              <div className="pb-1 sm:pb-2.5 text-[12px] sm:text-[18px] font-light tracking-wide text-[#2DFF6A]">
                CONTEXT MENU
              </div>
              <div className="flex flex-col items-start space-y-0.5 sm:space-y-1.5">
                {G2_CONTEXT_MENU_ITEMS.map((item, idx) => {
                  const isSelected = idx === menuCursor;
                  return (
                    <div
                      key={item.itemID}
                      onClick={() => {
                        setMenuCursor(idx);
                        setMenuOpen(false);
                        void hudState.handleMenuAction(item.itemID);
                      }}
                      className={`inline-flex w-fit max-w-full cursor-pointer items-center rounded-md sm:rounded-lg px-2 sm:px-2.5 py-0.5 text-[11px] sm:text-[17px] font-light leading-tight ${
                        isSelected
                          ? 'border border-[#2DFF6A] text-[#45FF7B]'
                          : 'border border-transparent text-[#1E9643]'
                      }`}
                    >
                      {item.itemName}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex h-full flex-col">
              {/* Top Header Container (containerID: 2, textColor: 4) */}
              <div className="min-h-[20px] sm:min-h-[34px] text-[12px] sm:text-[18px] font-light tracking-wide text-[#2DFF6A] truncate">
                {sdkCfg.headerContent}
              </div>

              {/* Body Container: Either Native ListContainerProperty or TextContainerProperty */}
              {isNativeList ? (
                <div className="mt-1.5 sm:mt-4 flex flex-col items-start space-y-1 sm:space-y-2">
                  {listItems.map((item, idx) => {
                    const isSelected = idx === hudState.listCursor;
                    return (
                      <div
                        key={idx}
                        className={`rounded-md sm:rounded-lg px-2 sm:px-2.5 py-0.5 sm:py-1 text-[11px] sm:text-[17px] font-light leading-tight ${
                          isSelected
                            ? 'border border-[#2DFF6A] text-[#45FF7B]'
                            : 'border border-transparent text-[#1E9643]'
                        }`}
                      >
                        {item}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mt-1.5 sm:mt-4 space-y-0.5 sm:space-y-1.5 text-[11px] sm:text-[17px] font-light leading-snug text-[#27D85C]">
                  {bodyLines.map((line, idx) => (
                    <div key={idx} className="whitespace-pre truncate">
                      {line}
                    </div>
                  ))}
                </div>
              )}

              {hudState.isListening && (
                <div className="pointer-events-none absolute right-3 top-2 sm:right-3.5 sm:top-3 flex items-center gap-1.5 text-[9px] sm:text-[10px] text-[#45FF7B]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#45FF7B] animate-pulse-subtle" />
                  <span>MIC</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Exact EvenHub Simulator Hardware Controls Bar */}
        <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-1.5 border-t border-white/10 bg-[#1B1C1D] px-2 py-2 sm:px-3 sm:py-2.5 text-[11px] sm:text-[12px]">
          <button
            type="button"
            onClick={handleUp}
            className="rounded border border-white/15 bg-[#2A2B2D] px-2.5 sm:px-3 py-1 text-[#E6E6E6] hover:bg-[#383A3D] active:bg-[#44464A] cursor-pointer"
          >
            Up
          </button>
          <button
            type="button"
            onClick={handleDown}
            className="rounded border border-white/15 bg-[#2A2B2D] px-2.5 sm:px-3 py-1 text-[#E6E6E6] hover:bg-[#383A3D] active:bg-[#44464A] cursor-pointer"
          >
            Down
          </button>
          <button
            type="button"
            onClick={handleClick}
            className="rounded border border-white/15 bg-[#2A2B2D] px-2.5 sm:px-3 py-1 text-[#E6E6E6] hover:bg-[#383A3D] active:bg-[#44464A] cursor-pointer"
          >
            Click
          </button>
          <button
            type="button"
            onClick={handleDoubleClick}
            className="rounded border border-white/15 bg-[#2A2B2D] px-2.5 sm:px-3 py-1 text-[#E6E6E6] hover:bg-[#383A3D] active:bg-[#44464A] cursor-pointer"
          >
            Double Click
          </button>
          <button
            type="button"
            onPointerDown={handleLongPressDown}
            onPointerUp={handleLongPressUp}
            onPointerLeave={handleLongPressUp}
            onPointerCancel={handleLongPressUp}
            onContextMenu={(e) => e.preventDefault()}
            className={`rounded border px-2.5 sm:px-3 py-1 cursor-pointer touch-none ${
              isHoldingLongPress
                ? 'border-[#2DFF6A]/60 bg-[#2DFF6A]/20 text-[#72FF9D]'
                : 'border-white/15 bg-[#2A2B2D] text-[#E6E6E6] hover:bg-[#383A3D]'
            }`}
          >
            Long Press
          </button>
          <button
            type="button"
            onClick={handleToggleMenu}
            className={`rounded border px-2.5 sm:px-3 py-1 cursor-pointer ${
              menuOpen
                ? 'border-[#2DFF6A]/60 bg-[#2DFF6A]/20 text-[#72FF9D]'
                : 'border-white/15 bg-[#2A2B2D] text-[#E6E6E6] hover:bg-[#383A3D]'
            }`}
          >
            Menu
          </button>
          <button
            type="button"
            onClick={handleCapturePng}
            title="Save 576×288 glasses PNG screenshot"
            aria-label="Save 576x288 screenshot"
            className="rounded border border-white/15 bg-[#2A2B2D] p-1.5 text-[#E6E6E6] hover:bg-[#383A3D] active:bg-[#44464A] cursor-pointer"
          >
            <Camera className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
