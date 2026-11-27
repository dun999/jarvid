import React, { useState } from 'react';

/**
 * Boxless, lineless editorial spread pairing serene typography on open #F7F6F2 paper
 * with a floating fine-ink copperplate engraving of minimalist Even Realities G2 glasses.
 * Zero containers, zero divider lines, strictly in-place selection.
 */
export const WorkflowGrid: React.FC = () => {
  const [selectedIdx, setSelectedIdx] = useState<number>(0);

  const steps = [
    {
      num: '01',
      title: 'Speak',
      desc: 'Voice commands transcribed locally on G2.',
    },
    {
      num: '02',
      title: 'Route',
      desc: 'Zero-fee Hyperliquid transfers to Polymarket.',
    },
    {
      num: '03',
      title: 'Browse',
      desc: 'Live 5-minute odds in native G2 lists.',
    },
    {
      num: '04',
      title: 'Confirm',
      desc: 'One tap to execute and track unified ROI.',
    },
  ];

  return (
    <section id="workflow" className="mx-auto max-w-6xl px-4 sm:px-6 pt-20 sm:pt-28 pb-20 sm:pb-32">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-14 lg:gap-12 items-center">
        {/* Left: Quiet Architectural Editorial Typography (Vellmont-style open negative space) */}
        <div className="lg:col-span-6 space-y-12">
          <div className="space-y-3">
            <h2 className="text-[30px] sm:text-[40px] font-semibold tracking-[-0.03em] leading-[1.08] text-[#141413]">
              How it works on Even G2.
            </h2>
            <p className="max-w-md text-sm leading-relaxed text-[#66645C]">
              Talk to your glasses, swipe through live markets, and tap once to confirm—without
              pulling out your phone.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-8">
            {steps.map((s, idx) => {
              const isActive = idx === selectedIdx;
              return (
                <div
                  key={s.num}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedIdx(idx)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedIdx(idx);
                    }
                  }}
                  className="group text-left cursor-pointer select-none focus:outline-none space-y-1.5"
                >
                  <div className="flex items-baseline gap-2.5">
                    <span
                      className={`font-mono-tabular text-[11px] tracking-wider transition-colors ${
                        isActive ? 'text-[#141413]' : 'text-[#B4B0A6] group-hover:text-[#78756C]'
                      }`}
                    >
                      {s.num}
                    </span>
                    <h3
                      className={`text-[15px] font-semibold tracking-tight transition-colors ${
                        isActive ? 'text-[#141413]' : 'text-[#55534C] group-hover:text-[#141413]'
                      }`}
                    >
                      {s.title}
                    </h3>
                  </div>

                  <p
                    className={`text-xs leading-relaxed transition-colors ${
                      isActive ? 'text-[#55534C]' : 'text-[#848178]'
                    }`}
                  >
                    {s.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Floating Fine-Ink Copperplate Engraving Directly on Open Paper */}
        <div className="lg:col-span-6 flex items-center justify-center lg:justify-end select-none pointer-events-none">
          <img
            src="./illustrations/g2-glasses-ink.webp"
            alt="Fine-ink copperplate engraving of minimalist Even Realities G2 smart glasses"
            className="w-full max-w-[340px] sm:max-w-[440px] lg:max-w-[500px] h-auto"
          />
        </div>
      </div>
    </section>
  );
};
