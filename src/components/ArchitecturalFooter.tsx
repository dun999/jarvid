import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useJarvidStore } from '../store/jarvidStore';
import { shortAddress } from '../lib/balanceMath';
import { JarvidLogo } from './JarvidLogo';

interface ArchitecturalFooterProps {
  onNavigate: (page: 'studio' | 'docs') => void;
}

/**
 * Seamless Minimalist Footer — clean sparse typography floating directly in open sky
 * above the full-bleed copperplate alpine viaduct with zero dividing lines.
 */
export const ArchitecturalFooter: React.FC<ArchitecturalFooterProps> = ({ onNavigate }) => {
  const traderAddress = useJarvidStore((s) => s.hlTraderAddress);
  const setScreen = useJarvidStore((s) => s.setScreen);
  const resetDemo = useJarvidStore((s) => s.resetDemo);

  const [copied, setCopied] = useState(false);
  const shortAddr = shortAddress(traderAddress);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(traderAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const scrollTo = (id: string) => {
    onNavigate('studio');
    setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
    }, 30);
  };

  return (
    <footer className="relative mt-12 sm:mt-24 overflow-hidden bg-[#F7F6F2]">
      {/* Sparse Editorial Columns Floating Cleanly Above the Peaks (Zero Overlap at Any Width) */}
      <div className="relative z-10 mx-auto max-w-6xl px-4 sm:px-6 pt-10 pb-8 sm:pt-14 sm:pb-10">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-y-10">
          <div className="md:col-span-6 space-y-2.5">
            <div className="flex items-center gap-2 text-base font-semibold tracking-tight text-[#141413]">
              <JarvidLogo size={22} />
              <span>Jarvid</span>
            </div>

            <p className="text-xs text-[#66645C]">Voice trading for Even Realities G2.</p>

            <div className="flex items-center gap-3 pt-1 text-[11px] text-[#8E8B82]">
              <span>© 2026 Jarvid</span>
              <span>·</span>
              <button
                type="button"
                onClick={handleCopy}
                title="Copy Hyperliquid Testnet wallet"
                className="inline-flex items-center gap-1 font-mono-tabular transition-colors hover:text-[#141413] cursor-pointer"
              >
                <span>{shortAddr}</span>
                {copied ? (
                  <Check className="h-3 w-3 text-emerald-600" />
                ) : (
                  <Copy className="h-2.5 w-2.5" />
                )}
              </button>
            </div>
          </div>

          <div className="md:col-span-6 grid grid-cols-3 gap-6 text-xs">
            <div className="space-y-2">
              <p className="font-medium text-[#141413]">Product</p>
              <ul className="space-y-1.5 text-[#66645C]">
                <li>
                  <button
                    type="button"
                    onClick={() => scrollTo('studio')}
                    className="hover:text-[#141413] cursor-pointer"
                  >
                    Studio
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      setScreen('LIVE_ODDS');
                      scrollTo('studio');
                    }}
                    className="hover:text-[#141413] cursor-pointer"
                  >
                    Live Odds
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => scrollTo('workflow')}
                    className="hover:text-[#141413] cursor-pointer"
                  >
                    Workflow
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => onNavigate('docs')}
                    className="hover:text-[#141413] cursor-pointer"
                  >
                    Docs
                  </button>
                </li>
              </ul>
            </div>

            <div className="space-y-2">
              <p className="font-medium text-[#141413]">Venues</p>
              <ul className="space-y-1.5 text-[#66645C]">
                <li>Hyperliquid</li>
                <li>Polymarket</li>
                <li>Even G2</li>
              </ul>
            </div>

            <div className="space-y-2">
              <p className="font-medium text-[#141413]">Session</p>
              <ul className="space-y-1.5 text-[#66645C]">
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      setScreen('UNIFIED_ROI');
                      scrollTo('studio');
                    }}
                    className="hover:text-[#141413] cursor-pointer"
                  >
                    Unified ROI
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => void resetDemo()}
                    className="hover:text-[#141413] cursor-pointer"
                  >
                    Reset Demo
                  </button>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/*
        Desktop (sm+): Full-bleed natural-aspect panorama (never clips mountain peaks on ultrawides).
        Phone (< sm, Even Hub WebView): Curated partial focal frame of the central viaduct & steam train
        rather than shrinking the full 1340px panorama into a tiny flat band.
      */}
      <div className="relative z-0 w-full overflow-hidden select-none pointer-events-none">
        <img
          src="./footer/alpine-viaduct-ink.webp"
          alt="Copperplate engraving of an alpine valley spanned by a 9-arch stone viaduct"
          className="block w-full h-[295px] object-cover object-[56%_bottom] sm:h-auto sm:object-fill"
        />
      </div>
    </footer>
  );
};
