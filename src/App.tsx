import React, { useCallback, useEffect, useState } from 'react';
import { useJarvidStore } from './store/jarvidStore';
import { LandingNavbar } from './components/LandingNavbar';
import { PS5VenueCarousel } from './components/PS5VenueCarousel';
import { VoiceCommandBar } from './components/VoiceCommandBar';
import { ActiveStageCard } from './components/ActiveStageCard';
import { G2WaveguidePanel } from './components/G2WaveguidePanel';
import { EvenG2SimulatorModal } from './components/EvenG2SimulatorModal';
import { WorkflowGrid } from './components/WorkflowGrid';
import { DocsPage } from './components/DocsPage';
import { ArchitecturalFooter } from './components/ArchitecturalFooter';

function readPageFromHash(): 'studio' | 'docs' {
  if (typeof window === 'undefined') return 'studio';
  return window.location.hash === '#docs' ? 'docs' : 'studio';
}

export const App: React.FC = () => {
  const initApp = useJarvidStore((s) => s.initApp);
  const refreshLiveFeeds = useJarvidStore((s) => s.refreshLiveFeeds);
  const [activePage, setActivePage] = useState<'studio' | 'docs'>(readPageFromHash);

  useEffect(() => {
    void initApp();
    const timer = setInterval(() => {
      if (document.hidden && !useJarvidStore.getState().g2Connected) return;
      void refreshLiveFeeds();
    }, 2500);
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void refreshLiveFeeds();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [initApp, refreshLiveFeeds]);

  useEffect(() => {
    const onHashChange = () => setActivePage(readPageFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleNavigate = useCallback((page: 'studio' | 'docs') => {
    setActivePage(page);
    const nextHash = page === 'docs' ? '#docs' : '';
    if (window.location.hash !== nextHash) {
      window.history.pushState(null, '', nextHash || window.location.pathname);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return (
    <div className="min-h-screen bg-[#F7F6F2] text-[#141413]">
      <LandingNavbar activePage={activePage} onNavigate={handleNavigate} />

      {activePage === 'docs' ? (
        <DocsPage onBackToStudio={() => handleNavigate('studio')} />
      ) : (
        <div>
          {/* Clean Hero */}
          <section className="mx-auto max-w-3xl px-4 sm:px-6 pt-8 pb-4 sm:pt-10 sm:pb-6 text-center space-y-2.5">
            <h1 className="text-[36px] sm:text-[48px] font-semibold tracking-[-0.032em] leading-[1.08] text-[#141413]">
              Hyperliquid and Polymarket,
              <br />
              right on your glasses.
            </h1>

            <p className="mx-auto max-w-xl text-sm text-[#66645C]">
              Speak to move funds, check live 5-minute odds, and confirm with a tap on Even G2.
            </p>
          </section>

          {/* Even G2 Optical Lens -> Lineless Voice Line -> Uniform PS5 Sliding Venue Carousel -> Active Drawer */}
          <section id="studio" className="pb-16 space-y-6">
            <G2WaveguidePanel />
            <VoiceCommandBar />
            <PS5VenueCarousel />
            <ActiveStageCard />
          </section>

          <WorkflowGrid />
        </div>
      )}

      <ArchitecturalFooter onNavigate={handleNavigate} />
      <EvenG2SimulatorModal />
    </div>
  );
};

export default App;
