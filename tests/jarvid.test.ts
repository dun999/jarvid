import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateEvenHubPageContainer } from '@evenrealities/even_hub_sdk';
import { parseVoiceIntent } from '../src/lib/intentParser';
import { fixMisheardTerms } from '../src/lib/speechFixes';
import { computePcmRms, encodePcm16LeToWav, pcm16LeToFloat32, prepareSpeechForAsr } from '../src/lib/pcmWav';
import { getEventSourceLabel, normalizeEvenHubGesture } from '../src/lib/gestureNormalizer';
import { buildSdkPageContainerConfig, toG2Ascii } from '../src/lib/evenBridge';
import {
  computePaperHyperliquidMetrics,
  formatSignedNumber,
  formatSignedPct,
  formatSignedUsd,
  resolvePaperPolymarketWin,
} from '../src/lib/balanceMath';
import {
  buildHudPayload,
  computePortfolioTotals,
  describeTradeCall,
  getUnreadTelegramAlert,
  reconcilePaperLedgerWithServer,
  useJarvidStore,
} from '../src/store/jarvidStore';
import { extractWavPcmPayload } from '../server/stt';
import { classifyInboundTelegramMessage } from '../server/telegram';

describe('Jarvid Voice NLU Intent Parser', () => {
  test('parses cross-venue routing command', () => {
    const intent = parseVoiceIntent('withdraw $10 from hl and deposit to polymarket');
    expect(intent).toEqual({
      type: 'ROUTE_FUNDS',
      amountUsd: 10,
      from: 'hyperliquid',
      to: 'polymarket',
    });
  });

  test('parses routing without dollar symbol', () => {
    const intent = parseVoiceIntent('move 25 dollars from hyperliquid to polymarket');
    expect(intent).toEqual({
      type: 'ROUTE_FUNDS',
      amountUsd: 25,
      from: 'hyperliquid',
      to: 'polymarket',
    });
  });

  test('parses spoken English number words and hyphenated Whisper variants', () => {
    expect(parseVoiceIntent('withdraw twenty five dollars from hyper-liquid to poly-market')).toEqual({
      type: 'ROUTE_FUNDS',
      amountUsd: 25,
      from: 'hyperliquid',
      to: 'polymarket',
    });
    expect(parseVoiceIntent('place fifty bucks on BTC, five minutes down')).toEqual({
      type: 'PLACE_BET',
      amountUsd: 50,
      marketQuery: 'btc',
      direction: 'DOWN',
      directionSaid: true,
    });
  });

  test('detects reverse routing direction instead of silently inverting it', () => {
    expect(parseVoiceIntent('withdraw $15 from polymarket to hyperliquid')).toEqual({
      type: 'ROUTE_FUNDS',
      amountUsd: 15,
      from: 'polymarket',
      to: 'hyperliquid',
    });
  });

  test('does not hijack bet commands mentioning Polymarket + send', () => {
    expect(parseVoiceIntent('place $10 bet on polymarket btc up and send it')).toEqual({
      type: 'PLACE_BET',
      amountUsd: 10,
      marketQuery: 'btc',
      direction: 'UP',
      directionSaid: true,
    });
  });

  test('parses live odds command', () => {
    expect(parseVoiceIntent('show live odds')).toEqual({ type: 'SHOW_ODDS' });
  });

  test('parses BTC 5-minute Up bet without confusing 5 minutes for dollar amount', () => {
    const intent = parseVoiceIntent('place $10 on btc, 5 minutes the prices will go up');
    expect(intent).toEqual({
      type: 'PLACE_BET',
      amountUsd: 10,
      marketQuery: 'btc',
      direction: 'UP',
      directionSaid: true,
    });
  });

  test('recognises an ETH bet so Jarvid can answer that bets are Bitcoin only', () => {
    const intent = parseVoiceIntent('place $10 bet on polymarket on ETH');
    expect(intent).toEqual({
      type: 'PLACE_BET',
      amountUsd: 10,
      marketQuery: 'eth',
      direction: 'UP',
      directionSaid: false,
    });
  });

  test('parses show my position, balance, confirmations & venue disambiguation', () => {
    expect(parseVoiceIntent('show my position')).toEqual({ type: 'SHOW_POSITIONS' });
    expect(parseVoiceIntent('check my balance')).toEqual({ type: 'SHOW_UNIFIED' });
    expect(parseVoiceIntent('yes, confirm')).toEqual({ type: 'CONFIRM' });
    expect(parseVoiceIntent('cancel that')).toEqual({ type: 'CANCEL' });
    expect(parseVoiceIntent('hyperliquid')).toEqual({
      type: 'SELECT_VENUE',
      target: 'hyperliquid',
    });
    expect(parseVoiceIntent('polymarket')).toEqual({
      type: 'SELECT_VENUE',
      target: 'polymarket',
    });
    expect(parseVoiceIntent('unified')).toEqual({
      type: 'SELECT_VENUE',
      target: 'unified',
    });
  });

  test('parses natural conversational greetings and replies for G2 HUD', () => {
    expect(parseVoiceIntent('Hey Jarvid')).toEqual({ type: 'CONVERSE', mood: 'greet' });
    expect(parseVoiceIntent('Hey Jarvid, how are you?')).toEqual({
      type: 'CONVERSE',
      mood: 'status',
    });
    expect(parseVoiceIntent("I'm good")).toEqual({ type: 'CONVERSE', mood: 'good' });
    expect(parseVoiceIntent('How are you?')).toEqual({ type: 'CONVERSE', mood: 'status' });
    expect(parseVoiceIntent('Thanks!')).toEqual({ type: 'CONVERSE', mood: 'thanks' });
  });
});

describe('G2 Protobuf Zero-Value Gesture Normalizer', () => {
  test('maps missing eventType on sysEvent to SINGLE_TAP (Protobuf CLICK_EVENT = 0 quirk)', () => {
    const g = normalizeEvenHubGesture({
      sysEvent: { eventSource: 1 },
    });
    expect(g).toBe('SINGLE_TAP');
  });

  test('maps explicit DOUBLE_CLICK_EVENT (3) before fallback single-tap', () => {
    const g = normalizeEvenHubGesture({
      sysEvent: { eventSource: 1, eventType: 3 },
    });
    expect(g).toBe('DOUBLE_TAP');
  });

  test('maps scroll top (1) and scroll bottom (2)', () => {
    expect(normalizeEvenHubGesture({ listEvent: { eventType: 1 } })).toBe('SWIPE_UP');
    expect(normalizeEvenHubGesture({ listEvent: { eventType: 2 } })).toBe('SWIPE_DOWN');
  });

  test('ignores lifecycle and IMU events >= 4', () => {
    expect(normalizeEvenHubGesture({ sysEvent: { eventSource: 1, eventType: 4 } })).toBeNull();
    expect(normalizeEvenHubGesture({ sysEvent: { eventSource: 1, eventType: 5 } })).toBeNull();
    expect(normalizeEvenHubGesture({ sysEvent: { eventSource: 1, eventType: 8 } })).toBeNull();
  });
});

describe('16kHz PCM to RIFF WAV encoder & chunk parser', () => {
  test('encodes valid 44-byte RIFF header and round-trips Float32 samples', () => {
    const pcm = new Uint8Array(4);
    const view = new DataView(pcm.buffer);
    view.setInt16(0, 16384, true); // +0.5
    view.setInt16(2, -16384, true); // -0.5

    const f32 = pcm16LeToFloat32(pcm);
    expect(f32.length).toBe(2);
    expect(Math.abs(f32[0] - 0.5)).toBeLessThan(0.001);
    expect(Math.abs(f32[1] + 0.5)).toBeLessThan(0.001);
    expect(computePcmRms(pcm)).toBeGreaterThan(0.4);

    const wav = encodePcm16LeToWav(pcm, 16000);
    expect(wav.byteLength).toBe(48);
    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe('RIFF');
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe('WAVE');
    expect(extractWavPcmPayload(wav)).toEqual(pcm);
  });

  test('locates WAV data chunk even when extra LIST metadata chunk precedes it', () => {
    const pcm = new Uint8Array([1, 2, 3, 4]);
    const listChunk = new Uint8Array([
      0x4c, 0x49, 0x53, 0x54, // 'LIST'
      4, 0, 0, 0, // size = 4
      0x49, 0x4e, 0x46, 0x4f, // 'INFO'
    ]);
    const standard = encodePcm16LeToWav(pcm, 16000);
    const withList = new Uint8Array(36 + listChunk.length + 8 + pcm.length);
    withList.set(standard.subarray(0, 36), 0);
    withList.set(listChunk, 36);
    withList.set(standard.subarray(36), 36 + listChunk.length);
    expect(extractWavPcmPayload(withList)).toEqual(pcm);
  });

  test('trims push-to-talk silence and lifts quiet speech before Whisper', () => {
    const rate = 16000;
    // 1 s of faint hiss, 0.5 s of quiet "speech" (a 300 Hz tone at 0.05), 1 s of hiss
    const clip = new Float32Array(rate * 2.5);
    for (let i = 0; i < clip.length; i++) clip[i] = (((i * 7919) % 13) / 13 - 0.5) * 0.002;
    for (let i = rate; i < rate * 1.5; i++) clip[i] = 0.05 * Math.sin((2 * Math.PI * 300 * i) / rate);

    const out = prepareSpeechForAsr(clip, rate);
    // Speech plus 250 ms on each side survives; the rest of the silence is gone
    expect(out.length).toBeGreaterThan(rate * 0.95);
    expect(out.length).toBeLessThan(rate * 1.1);
    const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(0.39); // 0.05 lifted, gain capped at 8x
    expect(peak).toBeLessThan(0.71);

    // A loud clip keeps its level, and pure digital silence is passed through untouched
    const loud = new Float32Array(rate).map((_, i) => 0.8 * Math.sin((2 * Math.PI * 200 * i) / rate));
    expect(prepareSpeechForAsr(loud, rate).reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeCloseTo(0.8, 2);
    const silent = new Float32Array(rate);
    expect(prepareSpeechForAsr(silent, rate)).toBe(silent);
  });
});

describe('Portfolio Math & Store Mechanics', () => {
  test('paper equity is cash plus open PnL, and a loss does not inflate the ROI baseline', () => {
    const totals = computePortfolioTotals({
      hlBalanceUsd: 150,
      hlPositions: [
        {
          coin: 'ETH-PERP',
          side: 'LONG',
          sizeCoins: 0.2,
          notionalUsd: 520,
          entryPx: 2621,
          markPx: 2600,
          unrealizedPnl: -4.2,
          roePct: -4.01,
          leverage: 5,
        },
      ],
      polyBalanceUsd: 2,
      polyPositions: [],
      initialUnifiedBaselineUsd: null,
    });

    expect(totals.hlEquity).toBe(145.8);
    expect(totals.unifiedUsd).toBe(147.8);
    // Cost basis = 147.8 - (-4.2) = 152.0 -> -4.2 / 152 = -2.76%
    expect(totals.roiPct).toBe(-2.76);
  });

  test('respects BTC DOWN direction, honest entry mark (no fake +2c), and surfaces insufficient balance on HUD', async () => {
    useJarvidStore.setState({
      hudScreen: 'HOME',
      polyBalanceUsd: 2,
      polyPositions: [],
      pendingBet: null,
      statusBanner: null,
      markets: [
        {
          id: 'btc-up',
          slug: 'btc-5m',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Up',
          category: 'CRYPTO_5M',
          outcome: 'Up',
          priceCents: 54,
          isLiveFeed: true,
        },
        {
          id: 'btc-down',
          slug: 'btc-5m',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Down',
          category: 'CRYPTO_5M',
          outcome: 'Down',
          priceCents: 40,
          isLiveFeed: true,
        },
      ],
    });

    await useJarvidStore.getState().runVoiceCommand('place $10 on bitcoin going down');
    expect(useJarvidStore.getState().pendingBet?.market.id).toBe('btc-down');

    // Confirming with only $2 Polymarket balance must reject & show error on HUD
    await useJarvidStore.getState().confirmActiveAction();
    expect(useJarvidStore.getState().polyPositions.length).toBe(0);
    expect(useJarvidStore.getState().statusBanner).toContain('Insufficient Polymarket balance');
    const hud = buildHudPayload(useJarvidStore.getState());
    expect(hud.mode).toBe('TEXT');
    if (hud.mode === 'TEXT') {
      expect(hud.lines[2]).toContain('Insufficient Polymarket balance');
    }

    // With sufficient balance, entry mark equals market.priceCents ($0.00 PnL, no fake +2c bump)
    useJarvidStore.setState({ polyBalanceUsd: 20 });
    await useJarvidStore.getState().confirmActiveAction();
    const pos = useJarvidStore.getState().polyPositions[0];
    expect(pos.marketId).toBe('btc-down');
    expect(pos.entryCents).toBe(40);
    expect(pos.currentCents).toBe(40);
    expect(pos.unrealizedPnl).toBe(0);
  });

  test('does not jump out of ROUTING on SINGLE_TAP before all steps complete', async () => {
    useJarvidStore.setState({
      hudScreen: 'ROUTING',
      routeSteps: [
        { step: 1, label: 'Sign', detail: '...', status: 'active' },
        { step: 2, label: 'Settle', detail: '...', status: 'pending' },
        { step: 3, label: 'Credit', detail: '...', status: 'pending' },
      ],
    });
    await useJarvidStore.getState().handleGesture('SINGLE_TAP');
    expect(useJarvidStore.getState().hudScreen).toBe('ROUTING');
  });

  test('parses Hyperliquid perp open/close, Telegram alerts, and settle commands without colliding with 5m bets', () => {
    expect(parseVoiceIntent('long $20 eth on hyperliquid')).toEqual({
      type: 'PLACE_PERP',
      coin: 'ETH',
      side: 'LONG',
      notionalUsd: 20,
    });
    expect(parseVoiceIntent('short 25 btc perp')).toEqual({
      type: 'PLACE_PERP',
      coin: 'BTC',
      side: 'SHORT',
      notionalUsd: 25,
    });
    expect(parseVoiceIntent('close my eth position')).toEqual({
      type: 'CLOSE_PERP',
      coin: 'ETH',
    });
    expect(parseVoiceIntent('show telegram alerts')).toEqual({ type: 'SHOW_TELEGRAM' });
    expect(parseVoiceIntent('settle expired bets')).toEqual({ type: 'SETTLE_BETS' });
  });

  test('normalizes Even G2 / R1 Ring Push-to-Talk long-press events and source labels', () => {
    expect(normalizeEvenHubGesture({ sysEvent: { eventSource: 2, eventType: 9 } })).toBe(
      'LONG_PRESS_START'
    );
    expect(normalizeEvenHubGesture({ sysEvent: { eventSource: 2, eventType: 10 } })).toBe(
      'LONG_PRESS_END'
    );
    expect(getEventSourceLabel(2)).toBe('R1 Ring');
    expect(getEventSourceLabel(1)).toBe('Right Temple');
  });

  test('passes official Even Hub SDK validateEvenHubPageContainer() for 2-container TEXT & LIST modes + pure ASCII', () => {
    const textCfg = buildSdkPageContainerConfig({
      mode: 'TEXT',
      lines: [
        'JARVID · $152.00 (+2.76%)',
        'Hyperliquid → Polymarket — 54¢…',
        '[1-Tap] Confirm',
      ],
    });
    expect(validateEvenHubPageContainer(textCfg)).toEqual({ valid: true });
    expect(textCfg.containerTotalNum).toBe(3);
    expect(toG2Ascii('Hyperliquid → Polymarket — 54¢…')).toBe('Hyperliquid -> Polymarket - 54c...');

    const listCfg = buildSdkPageContainerConfig({
      mode: 'LIST',
      headerText: 'LIVE ODDS  |  BTC 5m 02:41',
      items: ['BTC 5m Up  54c', 'BTC 5m Down  46c'],
      selectedIndex: 0,
    });
    expect(validateEvenHubPageContainer(listCfg)).toEqual({ valid: true });
    expect(listCfg.containerTotalNum).toBe(2);
    expect(listCfg.menuObject.menuItems?.length).toBe(5);
  });

  test('cycles multiple positions on POSITION_DETAIL and settles expired Polymarket bets accurately', async () => {
    const pastSec = Math.floor(Date.now() / 1000) - 30;
    useJarvidStore.setState({
      hudScreen: 'POSITION_DETAIL',
      selectedPositionVenue: 'polymarket',
      positionIndex: 0,
      polyBalanceUsd: 2,
      realizedPolyPnl: 0,
      polyPositions: [
        {
          id: 'p1',
          marketId: 'btc-up',
          label: 'BTC 5m Up',
          outcome: 'Up',
          stakeUsd: 10,
          shares: 20,
          entryCents: 50,
          currentCents: 65,
          currentValueUsd: 13,
          unrealizedPnl: 3,
          roiPct: 30,
          openedAtMs: Date.now() - 320_000,
          closesAtSec: pastSec,
        },
        {
          id: 'p2',
          marketId: 'btc-down',
          label: 'BTC 5m Down',
          outcome: 'Up',
          stakeUsd: 5,
          shares: 10,
          entryCents: 50,
          currentCents: 50,
          currentValueUsd: 5,
          unrealizedPnl: 0,
          roiPct: 0,
          openedAtMs: Date.now(),
          closesAtSec: Math.floor(Date.now() / 1000) + 600,
        },
      ],
    });

    await useJarvidStore.getState().handleGesture('SWIPE_DOWN');
    expect(useJarvidStore.getState().positionIndex).toBe(1);

    useJarvidStore.getState().settleExpiredPolymarketBets(true);
    expect(useJarvidStore.getState().polyPositions.length).toBe(1);
    // p1 won (65c >= 50c) -> 20 shares * $1 = +$20 credited -> balance $2 + $20 = $22, realized PnL = +$10
    expect(useJarvidStore.getState().polyBalanceUsd).toBe(22);
    expect(useJarvidStore.getState().realizedPolyPnl).toBe(10);

    // Contextual menu action 1 opens LIVE_ODDS with 2-container headerText
    await useJarvidStore.getState().handleMenuAction(1);
    expect(useJarvidStore.getState().hudScreen).toBe('LIVE_ODDS');
    const oddsHud = buildHudPayload(useJarvidStore.getState());
    expect(oddsHud.mode).toBe('LIST');
    if (oddsHud.mode === 'LIST') {
      expect(oddsHud.headerText).toContain('ODDS');
    }
  });

  test('enforces <=34-char single-line header budget & SDK validity across every 576x288 HUD screen', () => {
    const screens = [
      'HOME',
      'LISTENING',
      'CONFIRM_ROUTE',
      'ROUTING',
      'LIVE_ODDS',
      'CONFIRM_BET',
      'CONFIRM_PERP',
      'POSITION_PICKER',
      'POSITION_DETAIL',
      'UNIFIED_ROI',
      'TELEGRAM_ALERTS',
    ] as const;

    useJarvidStore.setState({
      isTranscribing: false,
      hlBalanceUsd: 150,
      polyBalanceUsd: 12,
      pendingRouteUsd: 25,
      pendingBet: {
        market: {
          id: 'feat-1',
          slug: 'fed-cut',
          title: 'Will the Fed cut interest rates in December?',
          shortLabel: 'Will the Fed cut in…',
          category: 'MACRO',
          outcome: 'Yes',
          priceCents: 61,
          isLiveFeed: true,
        },
        amountUsd: 15,
        shares: 24.59,
        estPayoutUsd: 24.59,
      },
      pendingPerp: { coin: 'ETH', side: 'LONG', notionalUsd: 25, estPx: 2650 },
      hlPositions: [
        {
          coin: 'ETH-PERP',
          side: 'LONG',
          sizeCoins: 0.2,
          notionalUsd: 530,
          entryPx: 2600,
          markPx: 2650,
          unrealizedPnl: 10,
          roePct: 9.6,
          leverage: 5,
        },
      ],
      markets: [
        {
          id: 'btc-up',
          slug: 'btc-5m',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Up',
          category: 'CRYPTO_5M',
          outcome: 'Up',
          priceCents: 54,
          closesAtSec: Math.floor(Date.now() / 1000) + 180,
          isLiveFeed: true,
        },
      ],
    });

    for (const screen of screens) {
      useJarvidStore.setState({ hudScreen: screen });
      const payload = buildHudPayload(useJarvidStore.getState());
      const cfg = buildSdkPageContainerConfig(payload);
      expect(validateEvenHubPageContainer(cfg)).toEqual({ valid: true });
      expect(cfg.headerContent.length).toBeLessThanOrEqual(34);
    }

    // Verify immediate Thinking... state while transcribing
    useJarvidStore.setState({ hudScreen: 'LISTENING', isTranscribing: true });
    const thinking = buildHudPayload(useJarvidStore.getState());
    expect(thinking.mode).toBe('TEXT');
    if (thinking.mode === 'TEXT') {
      expect(thinking.lines[0]).toBe('JARVID | Thinking...');
    }
  });

  test('understands natural everyday voice queries and context-aware short follow-ups', async () => {
    expect(parseVoiceIntent("What's BTC at?")).toEqual({ type: 'CHECK_PRICE', asset: 'BTC' });
    expect(parseVoiceIntent('How much do I have?')).toEqual({ type: 'SHOW_UNIFIED' });
    expect(parseVoiceIntent('Am I up?')).toEqual({ type: 'SHOW_UNIFIED' });
    expect(parseVoiceIntent('Top up Polymarket $15')).toEqual({
      type: 'ROUTE_FUNDS',
      amountUsd: 15,
      from: 'hyperliquid',
      to: 'polymarket',
    });
    expect(parseVoiceIntent('Buy $20 ETH on Hyperliquid')).toEqual({
      type: 'PLACE_PERP',
      coin: 'ETH',
      side: 'LONG',
      notionalUsd: 20,
    });
    expect(parseVoiceIntent('Sell my ETH')).toEqual({ type: 'CLOSE_PERP', coin: 'ETH' });
    expect(parseVoiceIntent('Looks good')).toEqual({ type: 'CONFIRM' });

    // Context-aware: "Close it" while viewing HL position
    expect(
      parseVoiceIntent('Close it', {
        hudScreen: 'POSITION_DETAIL',
        selectedPositionVenue: 'hyperliquid',
        activePerpCoin: 'BTC',
      })
    ).toEqual({ type: 'CLOSE_PERP', coin: 'BTC' });

    // Context-aware: "Twenty dollars" on LIVE_ODDS stages $20 on highlighted market
    expect(parseVoiceIntent('Twenty dollars', { hudScreen: 'LIVE_ODDS' })).toEqual({
      type: 'PLACE_BET',
      amountUsd: 20,
      marketQuery: 'selected',
      direction: 'UP',
      directionSaid: false,
    });

    // Context-aware: "Make it $25" updates staged CONFIRM_BET amount in place
    useJarvidStore.setState({
      hudScreen: 'CONFIRM_BET',
      polyBalanceUsd: 2,
      pendingBet: {
        market: {
          id: 'btc-up',
          slug: 'btc-5m',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Up',
          category: 'CRYPTO_5M',
          outcome: 'Up',
          priceCents: 50,
          isLiveFeed: true,
        },
        amountUsd: 10,
        shares: 20,
        estPayoutUsd: 20,
      },
    });
    await useJarvidStore.getState().runVoiceCommand('Make it $25');
    expect(useJarvidStore.getState().pendingBet?.amountUsd).toBe(25);

    // Context-aware: "Top it up" after insufficient balance auto-stages exact needed shortfall ($23)
    await useJarvidStore.getState().runVoiceCommand('Top it up');
    expect(useJarvidStore.getState().hudScreen).toBe('CONFIRM_ROUTE');
    expect(useJarvidStore.getState().pendingRouteUsd).toBe(23);
  });

  test('slides across Hyperliquid, Polymarket, Live Odds (scrolling rows first), and Unified via G2 ↑/↓ gestures', async () => {
    useJarvidStore.setState({
      hudScreen: 'LIVE_ODDS',
      selectedPositionVenue: 'hyperliquid',
      listCursor: 0,
      positionIndex: 0,
      hlPositions: [],
      polyPositions: [],
      markets: [
        {
          id: 'btc-up',
          slug: 'btc-5m',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Up',
          category: 'CRYPTO_5M',
          outcome: 'Up',
          priceCents: 97,
          isLiveFeed: true,
        },
        {
          id: 'btc-down',
          slug: 'btc-5m',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Down',
          category: 'CRYPTO_5M',
          outcome: 'Down',
          priceCents: 3,
          isLiveFeed: true,
        },
      ],
    });

    // From LIVE_ODDS row 0, ↑ slides left to Polymarket -> Hyperliquid -> Unified -> Live Odds
    await useJarvidStore.getState().handleGesture('SWIPE_UP');
    expect(useJarvidStore.getState().hudScreen).toBe('POSITION_DETAIL');
    expect(useJarvidStore.getState().selectedPositionVenue).toBe('polymarket');

    await useJarvidStore.getState().handleGesture('SWIPE_UP');
    expect(useJarvidStore.getState().hudScreen).toBe('POSITION_DETAIL');
    expect(useJarvidStore.getState().selectedPositionVenue).toBe('hyperliquid');

    await useJarvidStore.getState().handleGesture('SWIPE_UP');
    expect(useJarvidStore.getState().hudScreen).toBe('UNIFIED_ROI');

    await useJarvidStore.getState().handleGesture('SWIPE_UP');
    expect(useJarvidStore.getState().hudScreen).toBe('LIVE_ODDS');
    expect(useJarvidStore.getState().listCursor).toBe(0);

    // From LIVE_ODDS row 0, ↓ scrolls through markets first, then slides right to Unified -> Hyperliquid -> Polymarket -> Live Odds
    await useJarvidStore.getState().handleGesture('SWIPE_DOWN');
    expect(useJarvidStore.getState().hudScreen).toBe('LIVE_ODDS');
    expect(useJarvidStore.getState().listCursor).toBe(1);

    await useJarvidStore.getState().handleGesture('SWIPE_DOWN');
    expect(useJarvidStore.getState().hudScreen).toBe('UNIFIED_ROI');

    await useJarvidStore.getState().handleGesture('SWIPE_DOWN');
    expect(useJarvidStore.getState().hudScreen).toBe('POSITION_DETAIL');
    expect(useJarvidStore.getState().selectedPositionVenue).toBe('hyperliquid');

    await useJarvidStore.getState().handleGesture('SWIPE_DOWN');
    expect(useJarvidStore.getState().hudScreen).toBe('POSITION_DETAIL');
    expect(useJarvidStore.getState().selectedPositionVenue).toBe('polymarket');

    await useJarvidStore.getState().handleGesture('SWIPE_DOWN');
    expect(useJarvidStore.getState().hudScreen).toBe('LIVE_ODDS');
    expect(useJarvidStore.getState().listCursor).toBe(0);

    // Hardware reportedListIndex: moving 1 -> 0 stays on LIVE_ODDS; swiping up again at 0 slides to Polymarket
    useJarvidStore.setState({ listCursor: 1 });
    await useJarvidStore.getState().handleGesture('SWIPE_UP', 0);
    expect(useJarvidStore.getState().hudScreen).toBe('LIVE_ODDS');
    expect(useJarvidStore.getState().listCursor).toBe(0);
    // Hardware ListContainerProperty boundary events exit LIVE_ODDS even if intermediate rows didn't fire JS events
    useJarvidStore.setState({ hudScreen: 'LIVE_ODDS', listCursor: 0 });
    await useJarvidStore.getState().handleGesture('SWIPE_DOWN', 1, true);
    expect(useJarvidStore.getState().hudScreen).toBe('UNIFIED_ROI');
    useJarvidStore.setState({ hudScreen: 'LIVE_ODDS', listCursor: 1 });
    await useJarvidStore.getState().handleGesture('SWIPE_UP', undefined, true);
    expect(useJarvidStore.getState().hudScreen).toBe('POSITION_DETAIL');
    expect(useJarvidStore.getState().selectedPositionVenue).toBe('polymarket');
  });

  test('auto-surfaces unread Telegram alerts on G2 HOME for 1-Tap run / 2-Tap dismiss and wires Context Menu #5', async () => {
    useJarvidStore.setState({
      hudScreen: 'HOME',
      dismissedTelegramAlertId: 0,
      telegramStatus: {
        configured: true,
        botTokenSet: true,
        chatIdSet: true,
        botUsername: '@jarvid_bot',
        sentCount: 1,
        recentAlerts: [
          { id: 101, from: '@trader', text: 'Long $25 ETH on HL', ts: Date.now() },
        ],
      },
    });

    const homeWithAlert = buildHudPayload(useJarvidStore.getState());
    expect(homeWithAlert.mode).toBe('TEXT');
    if (homeWithAlert.mode === 'TEXT') {
      expect(homeWithAlert.lines[0]).toBe('TG CALL | @trader');
      expect(homeWithAlert.lines[0].length).toBeLessThanOrEqual(34);
      // The lens shows the exact ticket a 1-Tap will stage, plus the original words
      expect(homeWithAlert.lines[1]).toBe('LONG $25 ETH-PERP | HL');
      expect(homeWithAlert.lines[2]).toBe('"Long $25 ETH on HL"');
      expect(homeWithAlert.lines[3]).toContain('[1-Tap] Review');
    }
    expect(validateEvenHubPageContainer(buildSdkPageContainerConfig(homeWithAlert))).toEqual({
      valid: true,
    });

    // 1-Tap on HOME executes the Telegram signal directly into CONFIRM_PERP and marks it dismissed
    await useJarvidStore.getState().handleGesture('SINGLE_TAP');
    expect(useJarvidStore.getState().hudScreen).toBe('CONFIRM_PERP');
    expect(useJarvidStore.getState().pendingPerp?.coin).toBe('ETH');
    expect(useJarvidStore.getState().pendingPerp?.notionalUsd).toBe(25);
    expect(useJarvidStore.getState().dismissedTelegramAlertId).toBe(101);

    // 2-Tap on HOME dismisses a newer unread alert without executing it
    useJarvidStore.setState({
      hudScreen: 'HOME',
      telegramStatus: {
        configured: true,
        botTokenSet: true,
        chatIdSet: true,
        botUsername: '@jarvid_bot',
        sentCount: 1,
        recentAlerts: [
          { id: 102, from: '@trader', text: 'Route $15 to Polymarket', ts: Date.now() },
        ],
      },
    });
    await useJarvidStore.getState().handleGesture('DOUBLE_TAP');
    expect(useJarvidStore.getState().hudScreen).toBe('HOME');
    expect(useJarvidStore.getState().dismissedTelegramAlertId).toBe(102);

    // OS Context Menu item #5 opens TELEGRAM_ALERTS
    await useJarvidStore.getState().handleMenuAction(5);
    expect(useJarvidStore.getState().hudScreen).toBe('TELEGRAM_ALERTS');
  });

  test('executes 1-Tap Read->Write quick actions on POSITION_DETAIL (Close perp / Long ETH / Route $10)', async () => {
    // 1. Open HL perp -> 1-Tap stages CLOSE
    useJarvidStore.setState({
      hudScreen: 'POSITION_DETAIL',
      selectedPositionVenue: 'hyperliquid',
      positionIndex: 0,
      hlPositions: [
        {
          coin: 'ETH-PERP',
          side: 'LONG',
          sizeCoins: 0.1,
          notionalUsd: 265,
          entryPx: 2600,
          markPx: 2650,
          unrealizedPnl: 5,
          roePct: 9.6,
          leverage: 5,
        },
      ],
    });
    await useJarvidStore.getState().handleGesture('SINGLE_TAP');
    expect(useJarvidStore.getState().hudScreen).toBe('CONFIRM_PERP');
    expect(useJarvidStore.getState().pendingPerp?.side).toBe('CLOSE');

    // 2. Empty HL -> 1-Tap stages $20 LONG ETH-PERP
    useJarvidStore.setState({
      hudScreen: 'POSITION_DETAIL',
      selectedPositionVenue: 'hyperliquid',
      hlPositions: [],
      pendingPerp: null,
    });
    await useJarvidStore.getState().handleGesture('SINGLE_TAP');
    expect(useJarvidStore.getState().hudScreen).toBe('CONFIRM_PERP');
    expect(useJarvidStore.getState().pendingPerp?.side).toBe('LONG');
    expect(useJarvidStore.getState().pendingPerp?.notionalUsd).toBe(20);

    // 3. Empty Polymarket with <$10 balance -> 1-Tap stages $10 HL->PM route
    useJarvidStore.setState({
      hudScreen: 'POSITION_DETAIL',
      selectedPositionVenue: 'polymarket',
      polyPositions: [],
      polyBalanceUsd: 2,
      hlWithdrawableUsd: 100,
    });
    await useJarvidStore.getState().handleGesture('SINGLE_TAP');
    expect(useJarvidStore.getState().hudScreen).toBe('CONFIRM_ROUTE');
    expect(useJarvidStore.getState().pendingRouteUsd).toBe(10);
  });

  test('locks initial margin and unrealized losses in Hyperliquid paper fallback metrics', () => {
    const healthy = computePaperHyperliquidMetrics({
      cashBalanceUsd: 150,
      positions: [{ entryPx: 2500, sizeCoins: 0.2, leverage: 5, unrealizedPnl: 4.2 }],
    });
    expect(healthy.marginUsedUsd).toBe(100);
    expect(healthy.equityUsd).toBe(154.2);
    expect(healthy.withdrawableUsd).toBe(54.2);

    // Large unrealized loss reduces withdrawable to 0 and never produces negative equity
    const underwater = computePaperHyperliquidMetrics({
      cashBalanceUsd: 50,
      positions: [{ entryPx: 2500, sizeCoins: 0.2, leverage: 5, unrealizedPnl: -80 }],
    });
    expect(underwater.equityUsd).toBe(0);
    expect(underwater.withdrawableUsd).toBe(0);
  });

  test('prevents Polymarket 50c/50c tie double-payout exploit on settlement', () => {
    expect(resolvePaperPolymarketWin('Up', 50)).toBe(true);
    expect(resolvePaperPolymarketWin('Down', 50)).toBe(false);
    expect(resolvePaperPolymarketWin('Yes', 50)).toBe(true);
    expect(resolvePaperPolymarketWin('No', 50)).toBe(false);

    const pastSec = Math.floor(Date.now() / 1000) - 20;
    useJarvidStore.setState({
      polyBalanceUsd: 0,
      realizedPolyPnl: 0,
      polyPositions: [
        {
          id: 'tie-up',
          marketId: 'btc-up-tie',
          label: 'BTC 5m Up',
          outcome: 'Up',
          stakeUsd: 10,
          shares: 20,
          entryCents: 50,
          currentCents: 50,
          currentValueUsd: 10,
          unrealizedPnl: 0,
          roiPct: 0,
          openedAtMs: Date.now() - 320_000,
          closesAtSec: pastSec,
        },
        {
          id: 'tie-down',
          marketId: 'btc-down-tie',
          label: 'BTC 5m Down',
          outcome: 'Down',
          stakeUsd: 10,
          shares: 20,
          entryCents: 50,
          currentCents: 50,
          currentValueUsd: 10,
          unrealizedPnl: 0,
          roiPct: 0,
          openedAtMs: Date.now() - 320_000,
          closesAtSec: pastSec,
        },
      ],
    });

    useJarvidStore.getState().settleExpiredPolymarketBets(true);
    // Exactly one side wins ($20) and one side expires ($0) -> total balance $20, net realized PnL $0
    expect(useJarvidStore.getState().polyBalanceUsd).toBe(20);
    expect(useJarvidStore.getState().realizedPolyPnl).toBe(0);
    expect(useJarvidStore.getState().polyPositions.length).toBe(0);
  });

  test('fills Polymarket bet at latest live quote and rejects expired windows on confirm', async () => {
    const futureSec = Math.floor(Date.now() / 1000) + 120;
    useJarvidStore.setState({
      hudScreen: 'HOME',
      polyBalanceUsd: 25,
      polyPositions: [],
      pendingBet: null,
      markets: [
        {
          id: 'btc-live-1',
          slug: 'btc-updown-5m-live',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Up',
          category: 'CRYPTO_5M',
          outcome: 'Up',
          priceCents: 50,
          closesAtSec: futureSec,
          isLiveFeed: true,
        },
      ],
    });

    useJarvidStore.getState().stageBetOnMarket(useJarvidStore.getState().markets[0], 10);
    // Live market reprices to 64c before user taps Confirm
    useJarvidStore.setState({
      markets: [
        {
          ...useJarvidStore.getState().markets[0],
          priceCents: 64,
        },
      ],
    });

    await useJarvidStore.getState().confirmActiveAction();
    const pos = useJarvidStore.getState().polyPositions[0];
    expect(pos.entryCents).toBe(64);
    expect(pos.currentCents).toBe(64);
    expect(pos.unrealizedPnl).toBe(0);
    expect(pos.slug).toBe('btc-updown-5m-live');
    expect(useJarvidStore.getState().polyBalanceUsd).toBe(15);

    // Confirming an already-expired window must reject instead of filling
    const expiredMkt = {
      ...useJarvidStore.getState().markets[0],
      id: 'btc-expired-1',
      closesAtSec: Math.floor(Date.now() / 1000) - 5,
    };
    useJarvidStore.setState({ markets: [expiredMkt] });
    useJarvidStore.getState().stageBetOnMarket(expiredMkt, 10);
    await useJarvidStore.getState().confirmActiveAction();
    expect(useJarvidStore.getState().polyPositions.length).toBe(1);
    expect(useJarvidStore.getState().hudScreen).toBe('LIVE_ODDS');
    expect(useJarvidStore.getState().statusBanner).toContain('window closed');
  });

  test('preserves realized Hyperliquid PnL in Unified ROI after closing a perp and eliminates -0 formatting', () => {
    // Open ETH-PERP with +$10 unrealized -> then closed into realizedHlPnl: +10
    const afterClose = computePortfolioTotals({
      hlBalanceUsd: 110,
      hlPositions: [],
      realizedHlPnl: 10,
      polyBalanceUsd: 2,
      polyPositions: [],
      realizedPolyPnl: 0,
      initialUnifiedBaselineUsd: 102,
    });
    expect(afterClose.hlEquity).toBe(110);
    expect(afterClose.hlPnl).toBe(10);
    expect(afterClose.unifiedUsd).toBe(112);
    expect(afterClose.totalLivePnl).toBe(10);
    expect(afterClose.roiPct).toBe(9.8);

    // Tiny negative PnL rounding to zero never produces -0 or -$0.00
    const tinyNeg = computePortfolioTotals({
      hlBalanceUsd: 999.99,
      hlPositions: [
        {
          coin: 'ETH-PERP',
          side: 'LONG',
          sizeCoins: 0.01,
          notionalUsd: 20,
          entryPx: 2000,
          markPx: 1999.9,
          unrealizedPnl: -0.001,
          roePct: -0.001,
          leverage: 5,
        },
      ],
      realizedHlPnl: 0,
      polyBalanceUsd: 0.01,
      polyPositions: [],
      initialUnifiedBaselineUsd: 1000,
    });
    expect(Object.is(tinyNeg.hlPnl, -0)).toBe(false);
    expect(Object.is(tinyNeg.roiPct, -0)).toBe(false);
    expect(formatSignedUsd(-0.001)).toBe('+$0.00');
    expect(formatSignedNumber(-0.001)).toBe('+0.00');
    expect(formatSignedPct(-0.001)).toBe('+0.00%');
  });

  test('keeps ROUTING HUD Polymarket balance consistent with polyEquity and aggregates multi-position picker PnL', () => {
    useJarvidStore.setState({
      hudScreen: 'ROUTING',
      hlBalanceUsd: 85,
      realizedHlPnl: 0,
      hlPositions: [
        {
          coin: 'ETH-PERP',
          side: 'LONG',
          sizeCoins: 0.05,
          notionalUsd: 100,
          entryPx: 2000,
          markPx: 2100,
          unrealizedPnl: 5,
          roePct: 25,
          leverage: 5,
        },
        {
          coin: 'BTC-PERP',
          side: 'SHORT',
          sizeCoins: 0.001,
          notionalUsd: 90,
          entryPx: 90000,
          markPx: 92000,
          unrealizedPnl: -2,
          roePct: -11,
          leverage: 5,
        },
      ],
      polyBalanceUsd: 2,
      realizedPolyPnl: 0,
      polyPositions: [
        {
          id: 'pm-1',
          marketId: 'm1',
          label: 'BTC 5m Up',
          outcome: 'Up',
          stakeUsd: 10,
          shares: 20,
          entryCents: 50,
          currentCents: 50,
          currentValueUsd: 10,
          unrealizedPnl: 0,
          roiPct: 0,
          openedAtMs: Date.now(),
        },
      ],
      routeSteps: [
        { step: 1, label: 'Sign', detail: 'ok', status: 'done' },
        { step: 2, label: 'Settle', detail: 'ok', status: 'done' },
        { step: 3, label: 'Credit', detail: 'ok', status: 'done' },
      ],
    });

    const routingHud = buildHudPayload(useJarvidStore.getState());
    expect(routingHud.mode).toBe('TEXT');
    if (routingHud.mode === 'TEXT') {
      // HL equity $88.00 ($85 cash + $3 open PnL) + PM equity $12.00 ($2 cash + $10 open bet)
      expect(routingHud.lines[2]).toBe('HL $88.00 | PM $12.00');
    }

    useJarvidStore.setState({ hudScreen: 'POSITION_PICKER' });
    const pickerHud = buildHudPayload(useJarvidStore.getState());
    expect(pickerHud.mode).toBe('LIST');
    if (pickerHud.mode === 'LIST') {
      // Aggregate HL PnL is +5 + (-2) = +3.00 across 2 perps
      expect(pickerHud.items[0]).toContain('2 perps +3.00 USD');
    }
  });

  test('does not latch initialUnifiedBaselineUsd before HL loads and prevents stale poll overwrite after route', async () => {
    const origFetch = globalThis.fetch;
    let releaseStaleHlPoll!: () => void;
    const stalePollGate = new Promise<void>((resolve) => {
      releaseStaleHlPoll = resolve;
    });

    try {
      // 1. First poll: Polymarket succeeds while HL fails -> baseline must stay null
      useJarvidStore.setState({
        hlBalanceUsd: 150,
        hlWithdrawableUsd: 150,
        hlPositions: [],
        realizedHlPnl: 0,
        hasLoadedHlState: false,
        initialUnifiedBaselineUsd: null,
        polyBalanceUsd: 2,
        polyPositions: [],
        realizedPolyPnl: 0,
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/polymarket/markets')) {
          return new Response(JSON.stringify({ ok: true, markets: [] }), { status: 200 });
        }
        return new Response('unavailable', { status: 503 });
      }) as typeof fetch;

      await useJarvidStore.getState().refreshLiveFeeds();
      expect(useJarvidStore.getState().hasLoadedHlState).toBe(false);
      expect(useJarvidStore.getState().initialUnifiedBaselineUsd).toBeNull();

      // 2. Race test: a poll starts seeing pre-route HL $88, route settles to $78 + PM $12,
      // then the stale poll finishes — hlBalanceUsd must remain $78 (no +$10 double-count!)
      useJarvidStore.setState({
        hudScreen: 'CONFIRM_ROUTE',
        pendingRouteUsd: 10,
        hlBalanceUsd: 88,
        hlWithdrawableUsd: 88,
        polyBalanceUsd: 2,
        hasLoadedHlState: true,
        initialUnifiedBaselineUsd: 90,
        routeSteps: [
          { step: 1, label: 'Sign', detail: '', status: 'pending' },
          { step: 2, label: 'Settle', detail: '', status: 'pending' },
          { step: 3, label: 'Credit', detail: '', status: 'pending' },
        ],
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/hyperliquid/state')) {
          await stalePollGate;
          return new Response(
            JSON.stringify({
              ok: true,
              state: {
                usdcBalance: 88,
                withdrawableUsd: 88,
                realizedPnlUsd: 0,
                positions: [],
                ethMidPx: 2500,
                btcMidPx: 90000,
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes('/api/hyperliquid/route')) {
          return new Response(
            JSON.stringify({
              ok: true,
              receipt: { ok: true, mode: 'PAPER', latencyMs: 120 },
              state: {
                usdcBalance: 78,
                withdrawableUsd: 78,
                realizedPnlUsd: 0,
                positions: [],
                ethMidPx: 2500,
                btcMidPx: 90000,
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes('/api/polymarket/markets')) {
          return new Response(JSON.stringify({ ok: true, markets: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const inFlightPoll = useJarvidStore.getState().refreshLiveFeeds();
      await useJarvidStore.getState().confirmActiveAction();
      expect(useJarvidStore.getState().hlBalanceUsd).toBe(78);
      expect(useJarvidStore.getState().polyBalanceUsd).toBe(12);

      // Now release the stale poll from before the route
      releaseStaleHlPoll();
      await inFlightPoll;

      // HL balance must stay $78 (Unified = $90, NOT phantom $100!)
      expect(useJarvidStore.getState().hlBalanceUsd).toBe(78);
      expect(computePortfolioTotals(useJarvidStore.getState()).unifiedUsd).toBe(90);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Amount parsing safety (voice + Telegram calls)', () => {
  test('reads comma thousands and $k shorthand instead of truncating to the first digits', () => {
    expect(parseVoiceIntent('Long $1,000 ETH on HL')).toEqual({
      type: 'PLACE_PERP',
      coin: 'ETH',
      side: 'LONG',
      notionalUsd: 1000,
    });
    expect(parseVoiceIntent('route 1,500 dollars from hl to polymarket')).toMatchObject({
      type: 'ROUTE_FUNDS',
      amountUsd: 1500,
    });
    expect(parseVoiceIntent('Long $2.5k ETH on HL')).toMatchObject({ notionalUsd: 2500 });
    // Price talk like "100k" is never read as an order size
    expect(parseVoiceIntent('long btc to 100k')).toMatchObject({ type: 'PLACE_PERP', notionalUsd: 20 });
  });

  test('composes spoken hundreds and thousands', () => {
    expect(parseVoiceIntent('long two hundred dollars of eth on hl')).toMatchObject({
      notionalUsd: 200,
    });
    expect(parseVoiceIntent('route two hundred fifty dollars to polymarket')).toMatchObject({
      amountUsd: 250,
    });
    expect(parseVoiceIntent('bet a hundred and fifty dollars on btc 5m up')).toMatchObject({
      amountUsd: 150,
    });
    expect(parseVoiceIntent('route fifteen hundred dollars to polymarket')).toMatchObject({
      amountUsd: 1500,
    });
    expect(parseVoiceIntent('two hundred', { hudScreen: 'CONFIRM_PERP' })).toEqual({
      type: 'UPDATE_AMOUNT',
      amountUsd: 200,
    });
    // Time windows are still never mistaken for the stake
    expect(parseVoiceIntent('bet five dollars on btc five minutes up')).toMatchObject({
      amountUsd: 5,
      marketQuery: 'btc',
    });
  });
});

describe('Telegram call safety', () => {
  const base = {
    nowMs: 1_800_000_000_000,
    ownerChatId: '111',
    extraAllowedChatIds: ['-100222'],
    maxAgeMs: 600_000,
  };

  test('only linked chats reach the glasses; strangers and stale calls are dropped', () => {
    const fresh = base.nowMs / 1000 - 5;
    expect(classifyInboundTelegramMessage({ ...base, chatId: '111', dateSec: fresh })).toBe('owner');
    expect(classifyInboundTelegramMessage({ ...base, chatId: '-100222', dateSec: fresh })).toBe(
      'signal'
    );
    expect(classifyInboundTelegramMessage({ ...base, chatId: '999', dateSec: fresh })).toBe('foreign');
    expect(
      classifyInboundTelegramMessage({ ...base, chatId: '111', dateSec: base.nowMs / 1000 - 3600 })
    ).toBe('stale');
    // Unlinked bot: nobody is the owner
    expect(
      classifyInboundTelegramMessage({ ...base, ownerChatId: '', chatId: '111', dateSec: fresh })
    ).toBe('foreign');
  });

  test('turns calls into tickets and keeps chatter / stale calls off the HOME lens', () => {
    expect(describeTradeCall('Long $25 ETH on HL')).toBe('LONG $25 ETH-PERP | HL');
    expect(describeTradeCall('Bet $10 on BTC 5m up')).toBe('BET $10 BTC 5m UP | PM');
    expect(describeTradeCall('close eth')).toBe('CLOSE ETH-PERP | HL');
    expect(describeTradeCall('Route $15 to Polymarket')).toBe('MOVE $15 HL -> Polymarket');
    expect(describeTradeCall('gm everyone')).toBeNull();
    expect(describeTradeCall('route $10 from polymarket to hl')).toBeNull();

    const now = Date.now();
    const status = (alerts: Array<{ id: number; text: string; ts: number }>) => ({
      configured: true,
      botTokenSet: true,
      chatIdSet: true,
      botUsername: '@jarvid_bot',
      sentCount: 0,
      recentAlerts: alerts.map((a) => ({ ...a, from: '@desk' })),
    });

    // Newest message is chatter -> the older fresh call is surfaced instead
    expect(
      getUnreadTelegramAlert({
        dismissedTelegramAlertId: 0,
        telegramStatus: status([
          { id: 3, text: 'gm everyone', ts: now },
          { id: 2, text: 'Short $30 BTC on HL', ts: now - 60_000 },
        ]),
      })?.id
    ).toBe(2);

    // A 20-minute-old call no longer interrupts HOME
    expect(
      getUnreadTelegramAlert({
        dismissedTelegramAlertId: 0,
        telegramStatus: status([{ id: 4, text: 'Long $25 ETH on HL', ts: now - 20 * 60_000 }]),
      })
    ).toBeNull();
  });
});

describe('Honest odds labelling', () => {
  test('flags simulated fallback markets as SIM on the lens', () => {
    useJarvidStore.setState({
      hudScreen: 'LIVE_ODDS',
      listCursor: 0,
      markets: [
        {
          id: 'btc-live-up',
          slug: 'btc-updown-5m-1',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Up',
          category: 'CRYPTO_5M',
          outcome: 'Up',
          priceCents: 55,
          closesAtSec: Math.floor(Date.now() / 1000) + 120,
          isLiveFeed: true,
        },
        {
          id: 'btc-sim-down',
          slug: 'btc-updown-5m-2',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Down',
          category: 'CRYPTO_5M',
          outcome: 'Down',
          priceCents: 47,
          closesAtSec: Math.floor(Date.now() / 1000) + 120,
          isLiveFeed: false,
        },
      ],
    });
    const hud = buildHudPayload(useJarvidStore.getState());
    expect(hud.mode).toBe('LIST');
    if (hud.mode === 'LIST') {
      expect(hud.items[0]).toBe('BTC 5m Up  55c');
      expect(hud.items[1]).toBe('BTC 5m Down  47c SIM');
    }
  });
});

describe('Push-to-talk keeps the screen context', () => {
  const ethPosition = {
    coin: 'ETH-PERP',
    side: 'LONG' as const,
    sizeCoins: 0.01,
    notionalUsd: 20,
    entryPx: 2000,
    markPx: 2000,
    unrealizedPnl: 0,
    roePct: 0,
    leverage: 5,
  };

  test('voice follow-ups act on the ticket / position that was on screen before the mic opened', async () => {
    const st = useJarvidStore;

    // Ticket on screen -> hold to talk -> "make it fifty" updates that ticket
    st.setState({
      hudScreen: 'CONFIRM_PERP',
      isListening: false,
      pendingBet: null,
      pendingPerp: { coin: 'ETH', side: 'LONG', notionalUsd: 20, estPx: 2000 },
    });
    await st.getState().toggleListening();
    expect(st.getState().hudScreen).toBe('LISTENING');
    await st.getState().runVoiceCommand('make it fifty', 'local-whisper');
    expect(st.getState().hudScreen).toBe('CONFIRM_PERP');
    expect(st.getState().pendingPerp?.notionalUsd).toBe(50);

    // Position on screen -> hold to talk -> "close it" stages a reduce-only close of that coin
    st.setState({
      hudScreen: 'POSITION_DETAIL',
      selectedPositionVenue: 'hyperliquid',
      positionIndex: 0,
      hlPositions: [{ ...ethPosition, coin: 'BTC-PERP' }],
      isListening: false,
    });
    await st.getState().toggleListening();
    await st.getState().runVoiceCommand('close it', 'local-whisper');
    expect(st.getState().hudScreen).toBe('CONFIRM_PERP');
    expect(st.getState().pendingPerp).toMatchObject({ coin: 'BTC', side: 'CLOSE' });

    // Odds on screen -> hold to talk -> bare amount stakes the highlighted market
    st.setState({
      hudScreen: 'LIVE_ODDS',
      listCursor: 1,
      isListening: false,
      polyBalanceUsd: 100,
      markets: [
        {
          id: 'btc-up',
          slug: 'btc-5m',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Up',
          category: 'CRYPTO_5M',
          outcome: 'Up',
          priceCents: 50,
          closesAtSec: Math.floor(Date.now() / 1000) + 200,
          isLiveFeed: true,
        },
        {
          id: 'btc-down',
          slug: 'btc-5m',
          title: 'BTC 5m',
          shortLabel: 'BTC 5m Down',
          category: 'CRYPTO_5M',
          outcome: 'Down',
          priceCents: 50,
          closesAtSec: Math.floor(Date.now() / 1000) + 200,
          isLiveFeed: true,
        },
      ],
    });
    await st.getState().toggleListening();
    await st.getState().runVoiceCommand('twenty', 'local-whisper');
    expect(st.getState().hudScreen).toBe('CONFIRM_BET');
    expect(st.getState().pendingBet).toMatchObject({ amountUsd: 20 });
    expect(st.getState().pendingBet?.market.id).toBe('btc-down');

    // ...and "yes" by voice on that ticket actually places it
    await st.getState().toggleListening();
    await st.getState().runVoiceCommand('yes', 'local-whisper');
    expect(st.getState().hudScreen).toBe('POSITION_DETAIL');
    expect(st.getState().polyPositions[0]).toMatchObject({ marketId: 'btc-down', stakeUsd: 20 });
  });
});

describe('Every screen shows the same Polymarket balance', () => {
  const st = useJarvidStore;
  const get = () => st.getState();
  const set = (partial: any) => st.setState(partial);
  const bet = {
    id: 'bet-1',
    marketId: 'btc-up',
    label: 'BTC 5m Up',
    outcome: 'Up',
    stakeUsd: 10,
    shares: 20,
    entryCents: 50,
    currentCents: 50,
    currentValueUsd: 10,
    unrealizedPnl: 0,
    roiPct: 0,
    openedAtMs: 1,
  };
  const local = (polyBalanceUsd: number, ledgerUpdatedAtMs: number, polyPositions: any[] = []) =>
    st.setState({
      polyBalanceUsd,
      realizedPolyPnl: 0,
      polyPositions,
      ledgerUpdatedAtMs,
      initialUnifiedBaselineUsd: 90,
    });
  const server = (balanceUsd: number, updatedAtMs: number, positions: any[] = []) => ({
    balanceUsd,
    realizedPnl: 0,
    updatedAtMs,
    positions,
  });

  test('an open tab adopts a newer change made in another browser', () => {
    local(2, 1_000);
    expect(reconcilePaperLedgerWithServer(get, set, server(22, 2_000, [bet]))).toBe('adopted');
    expect(get().polyBalanceUsd).toBe(22);
    expect(get().polyPositions.map((p) => p.id)).toEqual(['bet-1']);
    expect(get().ledgerUpdatedAtMs).toBe(2_000);
    expect(get().initialUnifiedBaselineUsd).toBeNull(); // ROI % re-derived from the shared ledger
  });

  test('a newer local change is kept and pushed, not overwritten', () => {
    local(12, 3_000, [bet]);
    expect(reconcilePaperLedgerWithServer(get, set, server(22, 2_000))).toBe('pushed');
    expect(get().polyBalanceUsd).toBe(12);
  });

  test('two unstamped copies that disagree converge on the server copy', () => {
    local(22, 0);
    expect(reconcilePaperLedgerWithServer(get, set, server(2, 0))).toBe('adopted');
    expect(get().polyBalanceUsd).toBe(2);
  });

  test('identical copies are left alone (no churn every refresh)', () => {
    local(22, 2_000, [bet]);
    expect(reconcilePaperLedgerWithServer(get, set, server(22, 2_000, [bet]))).toBe('same');
    expect(get().initialUnifiedBaselineUsd).toBe(90);
    expect(reconcilePaperLedgerWithServer(get, set, null)).toBe('same');
  });
});

describe('A bet is only ever staged on the asset that was said', () => {
  const st = useJarvidStore;
  const closes = Math.floor(Date.now() / 1000) + 600;
  const mkt = (id: string, slug: string, label: string, outcome: string, category: string) => ({
    id, slug, title: label, shortLabel: label, outcome, category, priceCents: 50, closesAtSec: closes, isLiveFeed: true,
  });
  const markets: any[] = [
    mkt('btc-up', 'btc-5m', 'BTC 5m Up', 'Up', 'CRYPTO_5M'),
    mkt('btc-down', 'btc-5m', 'BTC 5m Down', 'Down', 'CRYPTO_5M'),
  ];
  const reset = (screen: string, listCursor = 0) =>
    st.setState({ hudScreen: screen as any, listCursor, markets, pendingBet: null, polyBalanceUsd: 100, oddsPrompt: null, isListening: false });

  test('speech-to-text spellings of ETH still mean ETH', () => {
    for (const heard of ['$5 eth up', '$5 E.T.H. up', '$5.00 ETHUP.', '$5 ether up', 'Five dollars, ETH up.']) {
      expect(parseVoiceIntent(heard, { hudScreen: 'HOME' })).toMatchObject({
        type: 'PLACE_BET', marketQuery: 'eth', direction: 'UP', amountUsd: 5,
      });
    }
  });

  test('"$5 eth up" says bets are Bitcoin only and never stages BTC instead', async () => {
    reset('HOME');
    await st.getState().runVoiceCommand('$5 eth up', 'test');
    expect(st.getState().pendingBet).toBeNull();
    expect(st.getState().hudScreen).toBe('LIVE_ODDS');
    const hud = buildHudPayload(st.getState());
    expect(hud.mode === 'LIST' && hud.headerText).toBe('BITCOIN ONLY. SAY "BTC UP $5"');
    expect(describeTradeCall('bet $5 on eth up')).toBeNull(); // not a Telegram ticket either
  });

  test('"$5 btc up" stages BTC Up', async () => {
    reset('HOME');
    await st.getState().runVoiceCommand('$5 btc up', 'test');
    expect(st.getState().hudScreen).toBe('CONFIRM_BET');
    expect(st.getState().pendingBet?.market.id).toBe('btc-up');
    expect(st.getState().pendingBet?.amountUsd).toBe(5);
  });

  test('a misheard asset asks which market instead of defaulting to BTC', async () => {
    reset('HOME');
    await st.getState().runVoiceCommand('bet $5 F up', 'test');
    expect(st.getState().pendingBet).toBeNull();
    expect(st.getState().hudScreen).toBe('LIVE_ODDS');
    const hud = buildHudPayload(st.getState());
    expect(hud.mode === 'LIST' && hud.headerText).toBe('WHICH MARKET? SAY "BTC UP $5"');
    expect(describeTradeCall('bet $10 up')).toBeNull(); // not shown as a Telegram ticket either
  });

  test('on Live Odds, the side that was said wins over the highlighted row', async () => {
    reset('LIVE_ODDS', 0); // BTC 5m Up highlighted
    await st.getState().runVoiceCommand('$5 down', 'test');
    expect(st.getState().pendingBet?.market.id).toBe('btc-down');

    reset('LIVE_ODDS', 1); // BTC 5m Down highlighted, bare amount keeps it
    await st.getState().runVoiceCommand('five dollars', 'test');
    expect(st.getState().pendingBet?.market.id).toBe('btc-down');
  });
});

describe('Hyperliquid paper account (server ledger)', () => {
  // The ledger file lives under the server's working directory, so load the module from a temp
  // directory: these tests never touch the real .cache.
  const origCwd = process.cwd();
  const origFetch = globalThis.fetch;
  const tmp = mkdtempSync(join(tmpdir(), 'jarvid-paper-'));
  let hl: typeof import('../server/hyperliquid');
  let mids: { ETH: string; BTC: string } | null = null;

  beforeAll(async () => {
    globalThis.fetch = (async () =>
      mids
        ? new Response(JSON.stringify(mids), { status: 200 })
        : new Response('down', { status: 503 })) as unknown as typeof fetch;
    process.chdir(tmp);
    hl = await import('../server/hyperliquid');
    process.chdir(origCwd);
  });

  afterAll(() => {
    globalThis.fetch = origFetch;
    rmSync(tmp, { recursive: true, force: true });
  });

  const ledgerOnDisk = () =>
    JSON.parse(readFileSync(join(tmp, '.cache', 'jarvid-hl-paper.json'), 'utf8'));

  test('refuses to fill an order when no live price has been fetched', async () => {
    const receipt = await hl.executeHyperliquidPerpOrder({ coin: 'ETH', side: 'LONG', notionalUsd: 20 });
    expect(receipt.ok).toBe(false);
    expect(receipt.error).toContain('prices unavailable');
  });

  test('a new account is $150 cash with no positions', async () => {
    mids = { ETH: '2000', BTC: '60000' };
    const state = await hl.getHyperliquidState(true);
    expect(state.usdcBalance).toBe(150);
    expect(state.withdrawableUsd).toBe(150);
    expect(state.realizedPnlUsd).toBe(0);
    expect(state.positions).toEqual([]);
    expect(state.ethMidPx).toBe(2000);
  });

  test('fills at the live mid, locks 5x margin, and marks to the new price', async () => {
    const fill = await hl.executeHyperliquidPerpOrder({ coin: 'ETH', side: 'LONG', notionalUsd: 20 });
    expect(fill).toMatchObject({ ok: true, mode: 'PAPER', coin: 'ETH-PERP', sizeCoins: 0.01, fillPx: 2000 });
    expect((await hl.getHyperliquidState(true)).withdrawableUsd).toBe(146); // $4 margin locked

    mids = { ETH: '2100', BTC: '60000' };
    const marked = await hl.getHyperliquidState(true);
    expect(marked.positions[0]).toMatchObject({ side: 'LONG', entryPx: 2000, markPx: 2100, unrealizedPnl: 1 });
    expect(marked.usdcBalance).toBe(150); // cash; the +$1 is open PnL on top
    expect(marked.withdrawableUsd).toBe(147);
  });

  test('refuses orders and moves larger than the free margin', async () => {
    const big = await hl.executeHyperliquidPerpOrder({ coin: 'BTC', side: 'SHORT', notionalUsd: 5000 });
    expect(big.ok).toBe(false);
    expect(big.error).toContain('Insufficient margin');
    const move = await hl.routeHyperliquidToPolymarket(500);
    expect(move.ok).toBe(false);
    expect(move.error).toContain('Insufficient Hyperliquid balance');
  });

  test('closing books realized PnL into cash and saves the ledger', async () => {
    const close = await hl.executeHyperliquidPerpOrder({ coin: 'ETH', side: 'CLOSE', notionalUsd: 0 });
    expect(close).toMatchObject({ ok: true, side: 'CLOSE', realizedPnlUsd: 1 });
    const state = await hl.getHyperliquidState(true);
    expect(state.usdcBalance).toBe(151);
    expect(state.realizedPnlUsd).toBe(1);
    expect(state.positions).toEqual([]);
    expect(ledgerOnDisk()).toEqual({ cashUsd: 151, realizedPnlUsd: 1, positions: [] });
  });

  test('an order against an open position reduces it instead of opening a second one', async () => {
    await hl.executeHyperliquidPerpOrder({ coin: 'ETH', side: 'LONG', notionalUsd: 42 }); // 0.02 ETH
    await hl.executeHyperliquidPerpOrder({ coin: 'ETH', side: 'SHORT', notionalUsd: 21 }); // 0.01 ETH
    const state = await hl.getHyperliquidState(true);
    expect(state.positions).toHaveLength(1);
    expect(state.positions[0]).toMatchObject({ side: 'LONG', sizeCoins: 0.01 });
  });

  test('moving funds debits paper cash, and reset returns to a fresh account', async () => {
    const before = (await hl.getHyperliquidState(true)).usdcBalance;
    expect((await hl.routeHyperliquidToPolymarket(10)).ok).toBe(true);
    expect((await hl.getHyperliquidState(true)).usdcBalance).toBe(before - 10);

    hl.resetHyperliquidPaperAccount();
    const fresh = await hl.getHyperliquidState(true);
    expect(fresh).toMatchObject({ usdcBalance: 150, realizedPnlUsd: 0, positions: [] });
    expect(ledgerOnDisk()).toEqual({ cashUsd: 150, realizedPnlUsd: 0, positions: [] });
  });
});

describe('Misheard trading words are corrected', () => {
  // Each "heard" line is a real Whisper transcript of the spoken command, from the server benchmark
  test('venue names and tickers come out spelled right on the lens', () => {
    expect(fixMisheardTerms('Move $20 to Polymericate.')).toBe('Move $20 to Polymarket.');
    expect(fixMisheardTerms('$50 from Hyperlink with Tapali Market.')).toBe('$50 from Hyperliquid Polymarket.');
    expect(fixMisheardTerms('Short with coin $20 on hyperlink with')).toBe('Short bitcoin $20 on Hyperliquid');
    expect(fixMisheardTerms('show me the light marks.')).toBe('show me the live odds.');
    expect(fixMisheardTerms('Hyperliquid and Polymarket')).toBe('Hyperliquid and Polymarket'); // already right
  });

  test('misheard commands still become the right action', () => {
    expect(parseVoiceIntent('Move $20 to Polymericate.')).toMatchObject({ type: 'ROUTE_FUNDS', amountUsd: 20, to: 'polymarket' });
    expect(parseVoiceIntent('$50 from Hyperlink with Tapali Market.')).toMatchObject({
      type: 'ROUTE_FUNDS',
      amountUsd: 50,
      from: 'hyperliquid',
      to: 'polymarket',
    });
    expect(parseVoiceIntent('and $15 to Pali Market.')).toMatchObject({ type: 'ROUTE_FUNDS', amountUsd: 15 });
    expect(parseVoiceIntent('Loop $20 to Pali Market')).toMatchObject({ type: 'ROUTE_FUNDS', amountUsd: 20 });
    expect(parseVoiceIntent('open along on Bitcoin for $30.')).toMatchObject({
      type: 'PLACE_PERP',
      coin: 'BTC',
      side: 'LONG',
      notionalUsd: 30,
    });
    expect(parseVoiceIntent('at $10 on BTC 5 MinuteUp.')).toMatchObject({
      type: 'PLACE_BET',
      amountUsd: 10,
      marketQuery: 'btc',
      direction: 'UP',
    });
    expect(parseVoiceIntent('met $5 on BTC 5 minute town.')).toMatchObject({
      type: 'PLACE_BET',
      amountUsd: 5,
      marketQuery: 'btc',
      direction: 'DOWN',
    });
    expect(parseVoiceIntent('Show me the live mods.')).toEqual({ type: 'SHOW_ODDS' });
  });

  test('a real bet that mentions Polymarket is not mistaken for a transfer', () => {
    expect(parseVoiceIntent('bet $10 on BTC up on Polymarket')).toMatchObject({ type: 'PLACE_BET', amountUsd: 10 });
    expect(parseVoiceIntent('$10 on ETH down to Polymarket')).toMatchObject({ type: 'PLACE_BET', marketQuery: 'eth' });
  });
});
