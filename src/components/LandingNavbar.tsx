import React from 'react';
import { Glasses } from 'lucide-react';
import { useJarvidStore } from '../store/jarvidStore';
import { JarvidLogo } from './JarvidLogo';

interface LandingNavbarProps {
  activePage: 'studio' | 'docs';
  onNavigate: (page: 'studio' | 'docs') => void;
}

export const LandingNavbar: React.FC<LandingNavbarProps> = ({ activePage, onNavigate }) => {
  const g2Connected = useJarvidStore((s) => s.g2Connected);
  const bridgeModeLabel = useJarvidStore((s) => s.bridgeModeLabel);
  const simulatorOpen = useJarvidStore((s) => s.simulatorOpen);
  const setScreen = useJarvidStore((s) => s.setScreen);
  const setSimulatorOpen = useJarvidStore((s) => s.setSimulatorOpen);

  const handleToggleSimulator = () => {
    setSimulatorOpen(!simulatorOpen);
  };

  return (
    <header className="sticky top-0 z-40 bg-[#F7F6F2]/88 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 sm:px-6">
        <div className="flex items-center gap-3.5 sm:gap-7 min-w-0">
          <button
            type="button"
            onClick={() => {
              setScreen('HOME');
              onNavigate('studio');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="flex items-center gap-2 sm:gap-2.5 text-[15px] font-semibold tracking-tight text-[#141413] cursor-pointer shrink-0"
          >
            <JarvidLogo size={22} />
            <span>Jarvid</span>
          </button>

          <nav aria-label="Primary" className="flex items-center gap-3 sm:gap-5 text-[13px]">
            <button
              type="button"
              onClick={() => onNavigate('studio')}
              className={`relative py-1 transition-colors cursor-pointer ${
                activePage === 'studio'
                  ? 'font-medium text-[#141413]'
                  : 'text-[#78756C] hover:text-[#141413]'
              }`}
            >
              Studio
              {activePage === 'studio' && (
                <span className="absolute inset-x-0 -bottom-0.5 mx-auto h-[1.5px] w-3.5 rounded-full bg-[#141413]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => onNavigate('docs')}
              className={`relative py-1 transition-colors cursor-pointer ${
                activePage === 'docs'
                  ? 'font-medium text-[#141413]'
                  : 'text-[#78756C] hover:text-[#141413]'
              }`}
            >
              Docs
              {activePage === 'docs' && (
                <span className="absolute inset-x-0 -bottom-0.5 mx-auto h-[1.5px] w-3.5 rounded-full bg-[#141413]" />
              )}
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={handleToggleSimulator}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 sm:px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
              simulatorOpen
                ? 'bg-[#141413] text-[#F7F6F2]'
                : 'bg-[#ECE9E1] text-[#141413] hover:bg-[#E2DFD5]'
            }`}
          >
            <Glasses className="h-3.5 w-3.5" />
            <span className="sm:hidden">{simulatorOpen ? 'Close' : 'Sim'}</span>
            <span className="hidden sm:inline">{simulatorOpen ? 'Glasses Open' : 'Glasses Sim'}</span>
          </button>

          <span
            title={bridgeModeLabel}
            className="flex items-center gap-1.5 text-[11px] sm:text-xs text-[#66645C]"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                g2Connected ? 'bg-emerald-600' : 'bg-[#A19D92]'
              }`}
            />
            <span className="hidden sm:inline">{g2Connected ? 'Even G2' : 'Preview'}</span>
          </span>
        </div>
      </div>
    </header>
  );
};
