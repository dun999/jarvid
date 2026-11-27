import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, Cpu, Layers, Mic, Radio, ShieldCheck } from 'lucide-react';
import { normalizeEvenHubGesture, type RawEvenEventLike } from '../lib/gestureNormalizer';
import { parseVoiceIntent } from '../lib/intentParser';

interface DocsPageProps {
  onBackToStudio: () => void;
}

type SdkStageId = 'startup' | 'upgrade' | 'list' | 'audio';

const DOC_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'g2-sdk', label: 'Even G2 SDK' },
  { id: 'gestures', label: 'Gesture Normalizer' },
  { id: 'voice-nlu', label: 'Voice & Local NLU' },
  { id: 'venues', label: 'Hyperliquid & Polymarket' },
  { id: 'honest-scope', label: 'Live vs. Paper Scope' },
  { id: 'stack', label: 'Architecture & Build' },
] as const;

const SDK_STAGES: Record<
  SdkStageId,
  {
    step: string;
    title: string;
    method: string;
    summary: string;
    constraint: string;
    code: string;
    previewLines: string[];
    isList?: boolean;
  }
> = {
  startup: {
    step: '01',
    title: 'Startup Container First',
    method: 'createStartUpPageContainer',
    summary:
      'Even Hub firmware requires registering a startup page before any subsequent rebuild, text upgrade, or audio call succeeds. Jarvid initializes a 2-container layout (bright textColor: 4 header + ergonomic textColor: 3 body), unique zOrderIndex, and a 5-item native contextual menu including Telegram Alerts.',
    constraint: 'Exactly one container per page sets isEventCapture: 1, and all hardware copy is sanitized to pure printable ASCII.',
    code: `await bridge.createStartUpPageContainer(
  new CreateStartUpPageContainer({
    containerTotalNum: 2,
    textObject: [headerContainer, bodyContainer],
    menuObject: new MenuContainerProperty({
      menuItems: [
        { itemID: 1, itemName: 'Live Odds' },
        { itemID: 2, itemName: 'Positions' },
        { itemID: 3, itemName: 'Unified ROI' },
        { itemID: 4, itemName: 'Speak Command' },
        { itemID: 5, itemName: 'Telegram Alerts' },
      ],
    }),
  })
);`,
    previewLines: [
      'JARVID | $99.28 (+0.00%)',
      "Welcome back! How's your day, sir?",
      'HL $97.28 | PM $2.00 | 1 pos',
      '[1-Tap/Hold] Speak  [Swipe] Browse',
    ],
  },
  upgrade: {
    step: '02',
    title: 'Flicker-Free Text Upgrades',
    method: 'textContainerUpgrade',
    summary:
      'When live Hyperliquid PnL ticks every 2.5s or an inbound Telegram alert arrives on a TEXT screen, Jarvid avoids tearing down the page. It diffs header and body independently and sends targeted textContainerUpgrade calls.',
    constraint: 'Header (containerID: 2) is capped at 180B and body (containerID: 1) at 880B UTF-8 ASCII.',
    code: `if (!isStartup && this.currentMode === 'TEXT') {
  if (cfg.headerContent !== this.lastHeaderContent) {
    await bridge.textContainerUpgrade(new TextContainerUpgrade({
      containerID: 2, containerName: 'jarvid-hdr', content: cfg.headerContent,
    }));
  }
  if (cfg.bodyContent !== this.lastBodyContent) {
    await bridge.textContainerUpgrade(new TextContainerUpgrade({
      containerID: 1, containerName: 'jarvid-text', content: cfg.bodyContent,
    }));
  }
}`,
    previewLines: [
      'Move $10.00 to Polymarket, sir?',
      'Hyperliquid Testnet  -->  Polymarket',
      'Via EIP-712 usdSend ($0.00 fee, ~0.3s)',
      '[1-Tap] Confirm & Sign   [2-Tap] Cancel',
    ],
  },
  list: {
    step: '03',
    title: '2-Container Scrollable Lists',
    method: 'TextContainerUpgrade + ListContainerProperty',
    summary:
      'Live Odds pairs a top TextContainerProperty header (updated flicker-free every 2.5s with live countdowns) above a native G2 ListContainerProperty, so scrolling selection never resets while timers tick.',
    constraint: 'Each list item is clamped to <= 60 ASCII UTF-8 bytes (firmware limit: 63 bytes) and capped at 8 rows.',
    code: `// Header (id: 2, zOrderIndex: 2) updates via textContainerUpgrade;
// List (id: 1, zOrderIndex: 1) only rebuilds when prices actually tick
new ListContainerProperty({
  containerID: 1,
  containerName: 'jarvid-list',
  xPosition: 6, yPosition: 52,
  width: 564, height: 228,
  isEventCapture: 1,
  zOrderIndex: 1,
  itemContainer: new ListItemContainerProperty({
    itemCount: safeItems.length,
    itemName: safeItems, // <= 60 UTF-8 bytes each
    itemWidth: 0,
    isItemSelectBorderEn: 1,
  }),
});`,
    previewLines: [
      'LIVE ODDS  |  BTC 5m 02:41  |  ETH 15m 12:41',
      '> BTC 5m Up  54c',
      '  BTC 5m Down  46c',
      '  ETH 15m Up  60c',
    ],
    isList: true,
  },
  audio: {
    step: '04',
    title: '16 kHz PCM Audio Pipeline',
    method: 'audioControl(true, AudioInputSource.Glasses)',
    summary:
      'On 1-Tap from Home, Jarvid opens the glasses microphone stream, collects raw 16 kHz mono Int16 PCM frames via audioEvent.audioPcm, wraps them in a 44-byte RIFF WAV header, and posts to /api/stt.',
    constraint: 'Outside the Even Hub WebView, Jarvid falls back cleanly to browser Web Speech API or text input.',
    code: `await bridge.audioControl(true, AudioInputSource.Glasses);

bridge.onEvenHubEvent((event) => {
  if (event.audioEvent?.audioPcm && isCapturing) {
    pcmChunks.push(event.audioEvent.audioPcm);
    onMicLevel(computePcmRms(event.audioEvent.audioPcm));
  }
});`,
    previewLines: [
      'JARVID  ·  Listening...',
      "I'm listening, sir — what's the move?",
      'Route funds, check odds, or say hello',
      '[1-Tap] Done       [2-Tap] Cancel',
    ],
  },
};

const RAW_PROTOBUF_SAMPLES: Array<{
  id: string;
  label: string;
  why: string;
  payload: RawEvenEventLike;
}> = [
  {
    id: 'click-omitted',
    label: 'Single Tap (Protobuf zero omitted)',
    why: 'CLICK_EVENT === 0 is omitted on the wire so eventType arrives as undefined.',
    payload: { sysEvent: { eventSource: 1 } },
  },
  {
    id: 'double-tap',
    label: 'Double Tap (code 3)',
    why: 'Checked explicitly before the zero/undefined fallback so cancels never misfire.',
    payload: { sysEvent: { eventSource: 1, eventType: 3 } },
  },
  {
    id: 'scroll-up',
    label: 'Swipe Up (code 1)',
    why: 'Scrolls up through Live Odds rows, or slides left across Polymarket, Hyperliquid, and Unified cards.',
    payload: { listEvent: { eventType: 1, currentSelectItemIndex: 0 } },
  },
  {
    id: 'scroll-down',
    label: 'Swipe Down (code 2)',
    why: 'Scrolls down through Live Odds rows, or slides right across Hyperliquid, Polymarket, Live Odds, and Unified cards.',
    payload: { listEvent: { eventType: 2, currentSelectItemIndex: 1 } },
  },
  {
    id: 'long-press',
    label: 'Push-to-Talk Hold (code 9, R1 Ring)',
    why: 'Long press (9) opens the mic on G2 temples or Even R1 Ring; release (10) stops & transcribes.',
    payload: { sysEvent: { eventSource: 2, eventType: 9 } },
  },
  {
    id: 'imu-ignore',
    label: 'IMU / Lifecycle (code 4–8)',
    why: 'Foreground enter/exit (4–7) pause/resume HUD sync; IMU events (8) are filtered out.',
    payload: { sysEvent: { eventSource: 1, eventType: 8 } },
  },
];

const SAMPLE_UTTERANCES = [
  'Withdraw $10 from HL and deposit to Polymarket',
  'Long $20 ETH on Hyperliquid',
  'Show live odds',
  'Place $10 on BTC, 5 minutes the prices will go up',
  'Show Telegram alerts',
];

export const DocsPage: React.FC<DocsPageProps> = ({ onBackToStudio }) => {
  const [activeSection, setActiveSection] = useState<string>('overview');
  const [sdkStage, setSdkStage] = useState<SdkStageId>('startup');
  const [selectedWireId, setSelectedWireId] = useState<string>('click-omitted');
  const [nluInput, setNluInput] = useState<string>(SAMPLE_UTTERANCES[0]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      { rootMargin: '-18% 0px -58% 0px', threshold: [0.1, 0.4] }
    );

    DOC_SECTIONS.forEach(({ id }) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, []);

  const currentStage = SDK_STAGES[sdkStage];
  const stageByteLength = new TextEncoder().encode(currentStage.previewLines.join('\n')).byteLength;
  const stageByteLimit = currentStage.isList ? 63 : 999;
  const stageByteUsed = currentStage.isList
    ? Math.max(...currentStage.previewLines.map((l) => new TextEncoder().encode(l).byteLength))
    : stageByteLength;
  const stageFillPct = Math.min(100, Math.max(8, Math.round((stageByteUsed / stageByteLimit) * 100)));

  const currentWire =
    RAW_PROTOBUF_SAMPLES.find((s) => s.id === selectedWireId) ?? RAW_PROTOBUF_SAMPLES[0];
  const normalizedGesture = normalizeEvenHubGesture(currentWire.payload);
  const parsedIntent = parseVoiceIntent(nluInput);

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <main className="mx-auto max-w-6xl px-4 sm:px-6 pt-8 pb-24 sm:pt-12 sm:pb-32">
      {/* Top Return Breadcrumb */}
      <div className="mb-10 flex items-center justify-between">
        <button
          type="button"
          onClick={onBackToStudio}
          className="inline-flex items-center gap-2 text-xs font-medium text-[#66645C] transition-colors hover:text-[#141413] cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Studio</span>
        </button>

        <span className="font-mono-tabular text-xs text-[#8E8B82]">
          Even Hub SDK v0.0.16 · Track 02 Crypto & DeFi
        </span>
      </div>

      {/* Main Split: Sticky Left TOC (3 cols) + Dense Comfortable Reading Column (9 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-14 items-start">
        <aside className="lg:col-span-3 lg:sticky lg:top-24 space-y-6">
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#8E8B82]">
              Documentation
            </p>
            <p className="text-sm leading-relaxed text-[#5E5C55]">
              How Jarvid actually works under the hood—SDK bridge, voice NLU, testnet routing, and
              what is live versus paper-simulated.
            </p>
          </div>

          <nav aria-label="Documentation sections" className="flex lg:flex-col gap-1.5 overflow-x-auto no-scrollbar pb-1 lg:pb-0">
            {DOC_SECTIONS.map((sec) => {
              const isActive = activeSection === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => scrollToSection(sec.id)}
                  className={`shrink-0 flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#ECE9E1] font-medium text-[#141413]'
                      : 'text-[#6E6C64] hover:bg-[#ECE9E1]/50 hover:text-[#141413]'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full transition-colors ${
                      isActive ? 'bg-[#141413]' : 'bg-[#CFCBC1]'
                    }`}
                  />
                  <span>{sec.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <article className="lg:col-span-9 space-y-20">
          {/* 1. OVERVIEW */}
          <section id="overview" className="scroll-mt-24 space-y-6">
            <div className="space-y-3">
              <h1 className="text-[32px] sm:text-[42px] font-semibold tracking-[-0.03em] leading-[1.08] text-[#141413]">
                Jarvid Technical Documentation
              </h1>
              <p className="max-w-2xl text-[15px] leading-[1.68] text-[#4E4C46]">
                Jarvid is a voice-first companion web app built for{' '}
                <strong className="font-medium text-[#141413]">Even Realities G2</strong> smart
                glasses. It runs inside the Even Hub phone WebView (or standalone browser preview),
                connects over the official Even Hub SDK to the 576×288 monochrome waveguide display,
                and unites Hyperliquid Testnet balances with live Polymarket 5-minute market odds
                behind a single-tap temple workflow.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
              <div className="rounded-2xl bg-[#EFECE4]/70 p-5 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#141413]">
                  <Cpu className="h-3.5 w-3.5 text-[#5E5C55]" />
                  <span>576 × 288 Waveguide</span>
                </div>
                <p className="text-[13px] leading-relaxed text-[#5E5C55]">
                  Every screen fits inside one text or list container with strict UTF-8 byte limits
                  and a single event-capturing target.
                </p>
              </div>

              <div className="rounded-2xl bg-[#EFECE4]/70 p-5 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#141413]">
                  <Mic className="h-3.5 w-3.5 text-[#5E5C55]" />
                  <span>Local Voice + NLU</span>
                </div>
                <p className="text-[13px] leading-relaxed text-[#5E5C55]">
                  16 kHz PCM frames transcribe via local ONNX Whisper Tiny EN on our Bun server and
                  parse deterministically in under 1 ms.
                </p>
              </div>

              <div className="rounded-2xl bg-[#EFECE4]/70 p-5 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#141413]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#5E5C55]" />
                  <span>Testnet & Paper Safe</span>
                </div>
                <p className="text-[13px] leading-relaxed text-[#5E5C55]">
                  Real EIP-712 signing on Hyperliquid Testnet plus live read-only Polymarket odds
                  with local paper fills—zero mainnet funds at risk.
                </p>
              </div>
            </div>
          </section>

          {/* 2. INTERACTIVE EVEN G2 SDK LIFECYCLE EXPLORER */}
          <section id="g2-sdk" className="scroll-mt-24 space-y-6">
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold tracking-[-0.02em] text-[#141413]">
                How We Use the Even G2 SDK
              </h2>
              <p className="max-w-2xl text-[14px] leading-[1.68] text-[#55534C]">
                All hardware communication lives inside{' '}
                <code className="rounded bg-[#ECE9E1] px-1.5 py-0.5 text-[12.5px] font-medium text-[#141413]">
                  src/lib/evenBridge.ts
                </code>{' '}
                using{' '}
                <code className="rounded bg-[#ECE9E1] px-1.5 py-0.5 text-[12.5px] font-medium text-[#141413]">
                  @evenrealities/even_hub_sdk@0.0.16
                </code>
                . Select a lifecycle stage below to inspect the exact container structure, firmware
                limits, and rendered 576×288 optical layout.
              </p>
            </div>

            {/* Interactive Stage Switcher */}
            <div className="flex flex-wrap gap-2">
              {(Object.keys(SDK_STAGES) as SdkStageId[]).map((key) => {
                const st = SDK_STAGES[key];
                const isActive = sdkStage === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSdkStage(key)}
                    className={`rounded-xl px-3.5 py-2 text-xs font-medium transition-all cursor-pointer ${
                      isActive
                        ? 'bg-[#141413] text-[#F7F6F2] shadow-sm'
                        : 'bg-[#ECE9E1]/80 text-[#55534C] hover:bg-[#E4E0D6] hover:text-[#141413]'
                    }`}
                  >
                    <span className="font-mono-tabular opacity-60 mr-1.5">{st.step}</span>
                    {st.title}
                  </button>
                );
              })}
            </div>

            {/* Interactive Split Display: Live 576×288 Wireframe + Actual SDK Code */}
            <div
              key={sdkStage}
              className="grid grid-cols-1 xl:grid-cols-12 gap-5 animate-panel-reveal"
            >
              <div className="xl:col-span-6 rounded-2xl bg-[#0B100E] p-5 text-[#E4EBE6] flex flex-col justify-between gap-5 shadow-[0_20px_42px_-22px_rgba(11,16,14,0.45)]">
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-[11px] text-[#7D9486]">
                    <span className="flex items-center gap-2 font-medium text-[#B8CEC0]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#6BFF95] animate-pulse-subtle" />
                      576 × 288 Container Preview
                    </span>
                    <span className="font-mono-tabular">{currentStage.method}</span>
                  </div>

                  {/* Simulated 2:1 G2 Display Canvas */}
                  <div className="rounded-xl bg-[#060908] p-4 font-mono-tabular text-xs leading-relaxed text-[#72FF9D] min-h-[132px] flex flex-col justify-center">
                    {currentStage.previewLines.map((line, i) => (
                      <div
                        key={i}
                        className={`py-0.5 whitespace-pre-wrap ${
                          currentStage.isList && i === 0
                            ? 'rounded bg-[#72FF9D]/14 px-2 text-[#B2FFC8] font-medium'
                            : currentStage.isList
                              ? 'px-2 text-[#72FF9D]/65'
                              : i === 0
                                ? 'font-semibold text-[#A4FFC0]'
                                : i === 3
                                  ? 'pt-2 text-[11px] text-[#72FF9D]/55'
                                  : 'text-[#72FF9D]/85'
                        }`}
                      >
                        {line}
                      </div>
                    ))}
                  </div>

                  {/* Live Animated Firmware Byte-Budget Gauge */}
                  <div className="space-y-1.5 pt-0.5">
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#7D9486]">
                      <span>
                        {currentStage.isList ? 'Max row payload' : 'Container UTF-8 payload'} ·{' '}
                        {currentStage.isList ? '564×272 @ (6,8)' : '560×272 @ (8,8)'}
                      </span>
                      <span className="text-[#9BFFB8]">
                        {stageByteUsed} / {stageByteLimit} B
                      </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-[#72FF9D] transition-all duration-500 ease-out"
                        style={{ width: `${stageFillPct}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2 text-[12.5px] leading-relaxed">
                  <p className="text-[#C8D6CD]">{currentStage.summary}</p>
                  <p className="text-[11.5px] text-[#72FF9D]/75">{currentStage.constraint}</p>
                </div>
              </div>

              <div className="xl:col-span-6 rounded-2xl bg-[#EFECE4]/80 p-5 flex flex-col justify-between gap-3">
                <div className="flex items-center justify-between text-[11px] font-medium text-[#6E6C64]">
                  <span>src/lib/evenBridge.ts</span>
                  <span className="font-mono-tabular">SDK v0.0.16</span>
                </div>
                <pre className="overflow-x-auto text-[12px] leading-[1.6] text-[#1D1C19] font-mono-tabular">
                  <code>{currentStage.code}</code>
                </pre>
              </div>
            </div>
          </section>

          {/* 3. INTERACTIVE PROTOBUF ZERO-VALUE GESTURE TESTER */}
          <section id="gestures" className="scroll-mt-24 space-y-6">
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold tracking-[-0.02em] text-[#141413]">
                Protobuf Zero-Value Gesture Normalizer
              </h2>
              <p className="max-w-2xl text-[14px] leading-[1.68] text-[#55534C]">
                A subtle quirk in Even Hub&apos;s Protobuf transport is that{' '}
                <code className="rounded bg-[#ECE9E1] px-1.5 py-0.5 text-[12.5px] font-medium text-[#141413]">
                  OsEventTypeList.CLICK_EVENT === 0
                </code>{' '}
                is omitted on the wire, arriving in JavaScript with{' '}
                <code className="rounded bg-[#ECE9E1] px-1.5 py-0.5 text-[12.5px] font-medium text-[#141413]">
                  eventType === undefined
                </code>
                . Click any raw payload below to run our live{' '}
                <code className="rounded bg-[#ECE9E1] px-1.5 py-0.5 text-[12.5px] font-medium text-[#141413]">
                  normalizeEvenHubGesture()
                </code>{' '}
                function and inspect the output.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-stretch">
              <div className="md:col-span-5 space-y-1.5">
                {RAW_PROTOBUF_SAMPLES.map((sample) => {
                  const active = sample.id === selectedWireId;
                  return (
                    <button
                      key={sample.id}
                      type="button"
                      onClick={() => setSelectedWireId(sample.id)}
                      className={`w-full rounded-xl px-3.5 py-2.5 text-left text-[13px] transition-all cursor-pointer ${
                        active
                          ? 'bg-[#141413] text-[#F7F6F2] font-medium'
                          : 'bg-[#EFECE4]/70 text-[#4E4C46] hover:bg-[#E7E3D9]'
                      }`}
                    >
                      {sample.label}
                    </button>
                  );
                })}
              </div>

              <div
                key={selectedWireId}
                className="md:col-span-7 rounded-2xl bg-[#EFECE4]/80 p-5 flex flex-col justify-between gap-5 animate-panel-reveal"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-[#6E6C64]">
                    <span>Raw onEvenHubEvent payload</span>
                    <span className="font-mono-tabular">220ms tap debounce</span>
                  </div>
                  <pre className="rounded-xl bg-[#F7F6F2] p-3.5 text-xs leading-relaxed text-[#141413] font-mono-tabular overflow-x-auto">
                    <code>{JSON.stringify(currentWire.payload, null, 2)}</code>
                  </pre>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between rounded-xl bg-[#141413] px-4 py-3 text-xs text-[#F7F6F2]">
                    <span className="text-white/65">normalizeEvenHubGesture(event)</span>
                    <span className="font-mono-tabular font-semibold text-[#72FF9D]">
                      {normalizedGesture ? `'${normalizedGesture}'` : 'null (ignored)'}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#5E5C55]">{currentWire.why}</p>
                </div>
              </div>
            </div>
          </section>

          {/* 4. INTERACTIVE VOICE & DETERMINISTIC NLU PLAYGROUND */}
          <section id="voice-nlu" className="scroll-mt-24 space-y-6">
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold tracking-[-0.02em] text-[#141413]">
                Voice Capture & Local Deterministic NLU
              </h2>
              <p className="max-w-2xl text-[14px] leading-[1.68] text-[#55534C]">
                Audio from the glasses (or browser mic fallback) is transcribed locally via{' '}
                <code className="rounded bg-[#ECE9E1] px-1.5 py-0.5 text-[12.5px] font-medium text-[#141413]">
                  onnx-community/whisper-tiny.en
                </code>{' '}
                running in WASM on the Bun server (with optional Groq/OpenAI Whisper env override).
                Once transcribed,{' '}
                <code className="rounded bg-[#ECE9E1] px-1.5 py-0.5 text-[12.5px] font-medium text-[#141413]">
                  parseVoiceIntent()
                </code>{' '}
                extracts structured actions deterministically with zero external LLM calls—avoiding
                time-window confusion like mistaking &ldquo;5 minutes&rdquo; for a $5 stake.
              </p>
            </div>

            <div className="rounded-2xl bg-[#EFECE4]/80 p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap gap-2">
                {SAMPLE_UTTERANCES.map((phrase) => (
                  <button
                    key={phrase}
                    type="button"
                    onClick={() => setNluInput(phrase)}
                    className={`rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
                      nluInput === phrase
                        ? 'bg-[#141413] text-[#F7F6F2]'
                        : 'bg-[#F7F6F2] text-[#55534C] hover:text-[#141413]'
                    }`}
                  >
                    {phrase}
                  </button>
                ))}
              </div>

              <input
                type="text"
                value={nluInput}
                onChange={(e) => setNluInput(e.target.value)}
                aria-label="Test voice command parser"
                placeholder="Type any command to test parseVoiceIntent() live…"
                className="w-full rounded-xl bg-[#F7F6F2] px-4 py-3 text-sm text-[#141413] placeholder:text-[#8E8B82] outline-none ring-1 ring-inset ring-[#E2DFD6] focus:ring-[#141413]/40"
              />

              <div className="rounded-xl bg-[#0B100E] p-4 text-xs font-mono-tabular text-[#8BFFAF] overflow-x-auto">
                <div className="mb-1.5 text-[11px] text-[#6D8576]">
                  Live output from src/lib/intentParser.ts
                </div>
                <pre className="leading-relaxed">
                  <code>{JSON.stringify(parsedIntent, null, 2)}</code>
                </pre>
              </div>
            </div>
          </section>

          {/* 5. HYPERLIQUID & POLYMARKET INTEGRATION */}
          <section id="venues" className="scroll-mt-24 space-y-6">
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold tracking-[-0.02em] text-[#141413]">
                Hyperliquid Testnet & Polymarket Feeds
              </h2>
              <p className="max-w-2xl text-[14px] leading-[1.68] text-[#55534C]">
                The Bun backend proxy (
                <code className="rounded bg-[#ECE9E1] px-1.5 py-0.5 text-[12.5px] font-medium text-[#141413]">
                  server/index.ts
                </code>{' '}
                on port 5174) isolates signing keys and CORS-sensitive API requests from the browser
                client.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="rounded-2xl bg-[#EFECE4]/75 p-6 space-y-3">
                <div className="flex items-center gap-2.5">
                  <img
                    src="./logos/hyperliquid.png"
                    alt="Hyperliquid"
                    className="h-5 w-5 object-contain rounded bg-[#0D241F] p-0.5"
                  />
                  <h3 className="text-[15px] font-semibold text-[#141413]">Hyperliquid Testnet</h3>
                </div>
                <ul className="space-y-2 text-[13px] leading-relaxed text-[#55534C]">
                  <li>
                    <strong className="font-medium text-[#141413]">Live State Reads:</strong> Polls{' '}
                    <code className="text-[12px]">clearinghouseState</code>,{' '}
                    <code className="text-[12px]">spotClearinghouseState</code>, and{' '}
                    <code className="text-[12px]">allMids</code> on{' '}
                    <code className="text-[12px]">api.hyperliquid-testnet.xyz</code>.
                  </li>
                  <li>
                    <strong className="font-medium text-[#141413]">EIP-712 Signing:</strong> Uses{' '}
                    <code className="text-[12px]">viem</code> with domain{' '}
                    <code className="text-[12px]">HyperliquidSignTransaction</code> (chainId{' '}
                    <code className="text-[12px]">421614 / 0x66eee</code>) to sign{' '}
                    <code className="text-[12px]">UsdSend</code> and{' '}
                    <code className="text-[12px]">UsdClassTransfer</code>.
                  </li>
                  <li>
                    <strong className="font-medium text-[#141413]">Auto Spot→Perp & Reset:</strong>{' '}
                    Automatically transfers Spot faucet USDC into Perps before{' '}
                    <code className="text-[12px]">usdSend</code>, and supports zero-fee refunding
                    from the local Router Vault on session reset.
                  </li>
                </ul>
              </div>

              <div className="rounded-2xl bg-[#EFECE4]/75 p-6 space-y-3">
                <div className="flex items-center gap-2.5">
                  <Radio className="h-4 w-4 text-[#1C326B]" />
                  <h3 className="text-[15px] font-semibold text-[#141413]">
                    Polymarket Gamma + CLOB
                  </h3>
                </div>
                <ul className="space-y-2 text-[13px] leading-relaxed text-[#55534C]">
                  <li>
                    <strong className="font-medium text-[#141413]">
                      Deterministic 5m / 15m Windows:
                    </strong>{' '}
                    Computes aligned epoch timestamps to resolve active{' '}
                    <code className="text-[12px]">btc-updown-5m-&#123;ts&#125;</code> and{' '}
                    <code className="text-[12px]">eth-updown-15m-&#123;ts&#125;</code> markets via
                    Gamma API.
                  </li>
                  <li>
                    <strong className="font-medium text-[#141413]">Live Midpoints:</strong> Fetches
                    live token midpoints from{' '}
                    <code className="text-[12px]">clob.polymarket.com/midpoint</code> with a 2.5s
                    server cache to stay responsive without rate-limit spikes.
                  </li>
                  <li>
                    <strong className="font-medium text-[#141413]">Live Mark-to-Market:</strong>{' '}
                    Paper positions reprice every 2.5s against incoming CLOB midpoints and roll into
                    the unified portfolio ROI alongside Hyperliquid perp PnL.
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* 6. HONEST SCOPE — LIVE VS SIMULATED (ZERO OVERCLAIMING) */}
          <section id="honest-scope" className="scroll-mt-24 space-y-6">
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold tracking-[-0.02em] text-[#141413]">
                What Is Live vs. Paper-Simulated
              </h2>
              <p className="max-w-2xl text-[14px] leading-[1.68] text-[#55534C]">
                Built for Track 02 of the Heads Up: Even Realities Hackathon under strict testnet
                and paper-trading safety rules. Here is the exact boundary of what executes on live
                networks today versus what is simulated locally.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="rounded-2xl bg-[#EFECE4]/80 p-6 space-y-3.5">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-emerald-800">
                  <Check className="h-3.5 w-3.5" />
                  <span>Live & Verified Today</span>
                </div>
                <ul className="space-y-2.5 text-[13px] leading-relaxed text-[#46443F]">
                  <li>
                    Real Hyperliquid Testnet balances, open ETH-PERP position, and on-chain{' '}
                    <code className="text-[12px]">usdSend</code> transfers between our funded
                    testnet Trader and Router Vault wallets.
                  </li>
                  <li>
                    Real live Polymarket Gamma event resolution and CLOB midpoint pricing for 5m
                    BTC, 15m ETH, and high-volume featured markets.
                  </li>
                  <li>
                    Real <code className="text-[12px]">@evenrealities/even_hub_sdk@0.0.16</code>{' '}
                    container rendering, gesture normalization, 16 kHz PCM capture, and packaged{' '}
                    <code className="text-[12px]">jarvid.ehpk</code> tested inside{' '}
                    <code className="text-[12px]">evenhub-simulator@0.9.5</code>.
                  </li>
                  <li>
                    Real local WASM Whisper Tiny EN transcription and deterministic intent parsing
                    covered by automated unit tests.
                  </li>
                </ul>
              </div>

              <div className="rounded-2xl bg-[#EFECE4]/50 p-6 space-y-3.5">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-[#6E6C64]">
                  <Layers className="h-3.5 w-3.5" />
                  <span>Simulated / Hackathon Scope</span>
                </div>
                <ul className="space-y-2.5 text-[13px] leading-relaxed text-[#55534C]">
                  <li>
                    <strong className="font-medium text-[#141413]">Cross-Venue Credit:</strong>{' '}
                    There is no mainnet bridge. After Testnet{' '}
                    <code className="text-[12px]">usdSend</code> settles to our Router Vault, the
                    corresponding USDC is credited to the local Polymarket paper balance.
                  </li>
                  <li>
                    <strong className="font-medium text-[#141413]">Polymarket Orders:</strong>{' '}
                    Market odds and timers are live, while bet fills and share accounting run in a
                    local paper ledger (no real Polygon USDC spent).
                  </li>
                  <li>
                    <strong className="font-medium text-[#141413]">Physical G2 Hardware:</strong>{' '}
                    Verified against the official Even Hub Simulator and mobile WebView specs;
                    physical G2 pairing has not been field-tested yet.
                  </li>
                  <li>
                    <strong className="font-medium text-[#141413]">Key Custody:</strong> Demo
                    testnet keys live in local <code className="text-[12px]">.env</code> on the
                    Bun proxy. Multi-user production requires per-user wallet signing.
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* 7. ARCHITECTURE & PACKAGING */}
          <section id="stack" className="scroll-mt-24 space-y-6">
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold tracking-[-0.02em] text-[#141413]">
                System Architecture & Packaging
              </h2>
              <p className="max-w-2xl text-[14px] leading-[1.68] text-[#55534C]">
                Jarvid ships as a single Vite + React + Zustand web bundle compiled into an Even Hub
                package (<code className="text-[12.5px]">jarvid.ehpk</code>) backed by a
                lightweight Bun API server.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-[13px]">
              {[
                {
                  label: 'Client WebView',
                  detail: 'React 19, TypeScript 5.9, Zustand FSM, Tailwind v4',
                },
                {
                  label: 'G2 Bridge',
                  detail: 'even_hub_sdk 0.0.16, Protobuf normalizer, 16 kHz WAV encoder',
                },
                {
                  label: 'Local API (:5174)',
                  detail: 'Bun.serve proxy for Hyperliquid, Polymarket & Whisper WASM',
                },
                {
                  label: 'Distribution',
                  detail: 'app.json + dist/ packed via evenhub-cli -> jarvid.ehpk',
                },
              ].map((item) => (
                <div key={item.label} className="rounded-2xl bg-[#EFECE4]/70 p-4 space-y-1.5">
                  <p className="font-semibold text-[#141413]">{item.label}</p>
                  <p className="text-xs leading-relaxed text-[#5E5C55]">{item.detail}</p>
                </div>
              ))}
            </div>
          </section>
        </article>
      </div>
    </main>
  );
};
