import {
  AudioInputSource,
  CreateStartUpPageContainer,
  DeviceConnectType,
  ListContainerProperty,
  ListItemContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk';
import type { GestureType } from '../types';
import { apiUrl } from './apiClient';
import { getEventSourceLabel, normalizeEvenHubGesture } from './gestureNormalizer';
import { computePcmRms, concatUint8Arrays, encodePcm16LeToWav } from './pcmWav';

export type HudRenderPayload =
  | { mode: 'TEXT'; lines: string[] }
  | {
      mode: 'LIST';
      headerText?: string;
      items: string[];
      selectedIndex: number;
      interactiveTextScroll?: boolean;
    };

export const G2_CONTEXT_MENU_ITEMS = [
  { itemID: 1, itemName: 'Live Odds' },
  { itemID: 2, itemName: 'Positions' },
  { itemID: 3, itemName: 'Unified ROI' },
  { itemID: 4, itemName: 'Speak Command' },
  { itemID: 5, itemName: 'Telegram Alerts' },
] as const;

interface BridgeCallbacks {
  onStatusChange: (connected: boolean, modeLabel: string) => void;
  onGesture: (gesture: GestureType, listIndex?: number, isHardwareListEvent?: boolean) => void;
  onMenuAction?: (itemId: number) => void;
  onListIndexChange: (index: number) => void;
  onMicLevel: (rms: number) => void;
  onTranscribing?: () => void;
  onTranscript: (text: string, provider: string) => void;
  onNoSpeech?: (reason: string) => void;
  onCaptureEnd?: () => void;
  onLog: (source: 'G2_BRIDGE' | 'VOICE', message: string) => void;
}

/**
 * Normalizes strings sent to Even G2 firmware into clean printable ASCII so embedded LVGL fonts
 * with LV_USE_FONT_PLACEHOLDER never display missing-glyph placeholder boxes.
 */
export function toG2Ascii(str: string): string {
  return str
    .replace(/[·•]/g, '|')
    .replace(/[—–]/g, '-')
    .replace(/…/g, '...')
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/¢/g, 'c')
    .replace(/×/g, 'x')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x0A\x20-\x7E]/g, '');
}

function truncateUtf8(str: string, maxBytes: number): string {
  const enc = new TextEncoder();
  if (enc.encode(str).byteLength <= maxBytes) return str;
  let out = str;
  while (out.length > 0 && enc.encode(`${out}...`).byteLength > maxBytes) {
    out = out.slice(0, -1);
  }
  return `${out}...`;
}

/**
 * Pure SDK container builder (exportable for direct SDK validation in unit tests).
 * Uses a 2-container layout with 4-bit brightness hierarchy (textColor 4 header / 3 body),
 * unique zOrderIndex, single event-capturing container, and native contextual menu.
 */
export function buildSdkPageContainerConfig(payload: HudRenderPayload): {
  containerTotalNum: number;
  textObject?: TextContainerProperty[];
  listObject?: ListContainerProperty[];
  menuObject: MenuContainerProperty;
  headerContent: string;
  bodyContent: string;
  listKey: string;
} {
  const menuObject = new MenuContainerProperty({
    menuItems: G2_CONTEXT_MENU_ITEMS.map(
      (m) => new MenuItemProperty({ itemID: m.itemID, itemName: m.itemName })
    ),
  });

  if (payload.mode === 'TEXT' || payload.interactiveTextScroll) {
    const headerContent =
      payload.mode === 'TEXT'
        ? truncateUtf8(toG2Ascii(payload.lines[0] || 'JARVID'), 180)
        : truncateUtf8(toG2Ascii(payload.headerText || 'JARVID // SELECT'), 180);
    const bodyRaw =
      payload.mode === 'TEXT'
        ? payload.lines
            .slice(1)
            .map((l) => toG2Ascii(l))
            .join('\n')
        : payload.items
            .slice(0, 6)
            .map((item, idx) =>
              truncateUtf8(`${idx === payload.selectedIndex ? '> ' : '  '}${toG2Ascii(item)}`, 42)
            )
            .join('\n');
    const bodyContent = truncateUtf8(bodyRaw || ' ', 880);

    // Separate invisible event-capture layer (containerID: 3) absorbs LVGL overscroll bounce
    // so visible header (ID: 2) and body (ID: 1) stay rock-steady when swiping Up/Down.
    const inputCaptureContainer = new TextContainerProperty({
      containerID: 3,
      containerName: 'jarvid-input',
      xPosition: 0,
      yPosition: 0,
      width: 576,
      height: 288,
      paddingLength: 0,
      content: ' ',
      textColor: 0,
      isEventCapture: 1,
      zOrderIndex: 1,
    });

    const headerContainer = new TextContainerProperty({
      containerID: 2,
      containerName: 'jarvid-hdr',
      xPosition: 8,
      yPosition: 6,
      width: 560,
      height: 44,
      paddingLength: 4,
      content: headerContent,
      textColor: 4, // Maximum waveguide brightness for header
      isEventCapture: 0,
      zOrderIndex: 3,
    });

    const bodyContainer = new TextContainerProperty({
      containerID: 1,
      containerName: 'jarvid-text',
      xPosition: 8,
      yPosition: 54,
      width: 560,
      height: 226,
      paddingLength: 4,
      content: bodyContent,
      textColor: 3, // Ergonomic slightly softer green for body text
      isEventCapture: 0,
      zOrderIndex: 2,
    });

    return {
      containerTotalNum: 3,
      textObject: [inputCaptureContainer, bodyContainer, headerContainer],
      menuObject,
      headerContent,
      bodyContent,
      listKey: '',
    };
  }

  // LIST mode: 2-container page (top Text header updated flicker-free + scrollable List below)
  const headerContent = truncateUtf8(toG2Ascii(payload.headerText || 'JARVID // SELECT'), 180);
  const safeItems = payload.items
    .slice(0, 8)
    .map((item) => truncateUtf8(toG2Ascii(item), 60));
  const listKey = safeItems.join('||');

  const headerContainer = new TextContainerProperty({
    containerID: 2,
    containerName: 'jarvid-hdr',
    xPosition: 6,
    yPosition: 4,
    width: 564,
    height: 44,
    paddingLength: 4,
    content: headerContent,
    textColor: 4,
    isEventCapture: 0,
    zOrderIndex: 2,
  });

  const listContainer = new ListContainerProperty({
    containerID: 1,
    containerName: 'jarvid-list',
    xPosition: 6,
    yPosition: 52,
    width: 564,
    height: 228,
    isEventCapture: 1,
    zOrderIndex: 1,
    itemContainer: new ListItemContainerProperty({
      itemCount: safeItems.length,
      itemName: safeItems,
      itemWidth: 0,
      isItemSelectBorderEn: 1,
    }),
  });

  return {
    containerTotalNum: 2,
    textObject: [headerContainer],
    listObject: [listContainer],
    menuObject,
    headerContent,
    bodyContent: '',
    listKey,
  };
}

class JarvidEvenBridgeController {
  private bridge: EvenAppBridge | null = null;
  private isInitialized = false;
  private startupCreated = false;
  private isInForeground = true;
  private currentMode: 'NONE' | 'TEXT' | 'LIST' = 'NONE';
  private lastListKey = '';
  private lastHeaderContent = '';
  private lastBodyContent = '';
  private lastPayload: HudRenderPayload | null = null;
  private renderQueue: Promise<void> = Promise.resolve();
  private lastTapAtMs = 0;
  private lastMenuActionAtMs = 0;
  private callbacks: BridgeCallbacks | null = null;
  private unsubEvenHub: (() => void) | null = null;
  private unsubDeviceStatus: (() => void) | null = null;

  // Audio capture state
  private isCapturingAudio = false;
  private activeAudioSource: AudioInputSource | null = null;
  private pcmChunks: Uint8Array[] = [];
  private speechRecognition: any = null;

  async init(callbacks: BridgeCallbacks, initialPayload: HudRenderPayload) {
    this.callbacks = callbacks;
    this.lastPayload = initialPayload;
    if (this.isInitialized) return;
    this.isInitialized = true;

    const hasFlutterWebView =
      typeof window !== 'undefined' &&
      Boolean((window as any).flutter_inappwebview?.callHandler);

    try {
      const bridgePromise = waitForEvenAppBridge();
      const timeoutPromise = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), hasFlutterWebView ? 3500 : 900)
      );

      const resolved = await Promise.race([bridgePromise, timeoutPromise]);
      if (resolved && hasFlutterWebView) {
        this.bridge = resolved;
        this.bindBridgeEvents(resolved);
        await this.render(initialPayload);
        callbacks.onStatusChange(true, 'G2 Connected');
        callbacks.onLog('G2_BRIDGE', 'Connected to Even Hub Bridge (576x288 2-container HUD ready)');
        return;
      }
    } catch (err: any) {
      callbacks.onLog('G2_BRIDGE', `Standalone web mode (${err?.message || 'no native host'})`);
    }

    callbacks.onStatusChange(false, 'Web Preview');
    callbacks.onLog('G2_BRIDGE', 'Running in standalone browser preview mode');
  }

  private bindBridgeEvents(bridge: EvenAppBridge) {
    this.unsubEvenHub?.();
    this.unsubDeviceStatus?.();

    this.unsubDeviceStatus = bridge.onDeviceStatusChanged((status) => {
      if (!this.callbacks) return;
      if (status.connectType === DeviceConnectType.Connected) {
        this.callbacks.onStatusChange(true, 'G2 Connected');
        if (this.isInForeground && this.lastPayload) {
          void this.render(this.lastPayload);
        }
      } else if (
        status.connectType === DeviceConnectType.Disconnected ||
        status.connectType === DeviceConnectType.ConnectionFailed
      ) {
        this.callbacks.onStatusChange(false, 'G2 Disconnected');
        this.callbacks.onLog('G2_BRIDGE', `Device status: ${status.connectType}`);
      }
    });

    this.unsubEvenHub = bridge.onEvenHubEvent((event) => {
      if (!this.callbacks) return;

      // 0a. Native OS contextual menu selection
      if (event.menuItemClickEvent?.itemID) {
        this.isInForeground = true;
        this.lastMenuActionAtMs = Date.now();
        const id = event.menuItemClickEvent.itemID;
        this.callbacks.onLog('G2_BRIDGE', `Contextual menu action #${id}`);
        this.callbacks.onMenuAction?.(id);
        return;
      }

      // 0b. Respect Even G2 single-active-app lifecycle (foreground enter / exit)
      const sysType = event.sysEvent?.eventType;
      if (
        sysType === OsEventTypeList.ABNORMAL_EXIT_EVENT ||
        sysType === OsEventTypeList.SYSTEM_EXIT_EVENT
      ) {
        this.isInForeground = false;
        if (this.isCapturingAudio) {
          void this.cancelVoiceCapture();
          this.callbacks.onCaptureEnd?.();
        }
        this.callbacks.onLog('G2_BRIDGE', `HUD exited (event ${sysType})`);
        return;
      }
      if (sysType === OsEventTypeList.FOREGROUND_EXIT_EVENT) {
        // Simulator / OS emits FOREGROUND_EXIT_EVENT right as the contextual menu closes back to our app
        if (Date.now() - this.lastMenuActionAtMs < 2500) {
          return;
        }
        this.isInForeground = false;
        if (this.isCapturingAudio) {
          void this.cancelVoiceCapture();
          this.callbacks.onCaptureEnd?.();
        }
        this.callbacks.onLog('G2_BRIDGE', `HUD backgrounded (event ${sysType})`);
        return;
      }
      if (sysType === OsEventTypeList.FOREGROUND_ENTER_EVENT) {
        this.isInForeground = true;
        this.callbacks.onLog('G2_BRIDGE', 'HUD foregrounded');
        if (this.lastPayload) {
          void this.render(this.lastPayload);
        }
        return;
      }

      // 1. Handle 16kHz PCM microphone stream
      if (event.audioEvent?.audioPcm) {
        if (this.isCapturingAudio) {
          const chunk = event.audioEvent.audioPcm;
          this.pcmChunks.push(chunk);
          this.callbacks.onMicLevel(computePcmRms(chunk));
        }
        return;
      }

      // 2. Normalize tap / double-tap / scroll / long-press (Push-to-Talk) gestures
      const gesture = normalizeEvenHubGesture(event as any);
      // Protobuf omits zero-value fields, so a listEvent without currentSelectItemIndex means index 0
      // (preserve undefined on SWIPE_DOWN so bottom-edge detection works if host omits index on scroll).
      const rawListIdx = event.listEvent?.currentSelectItemIndex;
      const listIdx =
        typeof rawListIdx === 'number' && Number.isFinite(rawListIdx)
          ? rawListIdx
          : event.listEvent && gesture !== 'SWIPE_DOWN'
            ? 0
            : undefined;
      if (!gesture) {
        if (typeof listIdx === 'number') {
          this.callbacks.onListIndexChange(listIdx);
        }
        return;
      }

      // Any active user gesture proves the app is in foreground (recovers after menu dismiss)
      this.isInForeground = true;

      if (gesture === 'SINGLE_TAP') {
        const now = Date.now();
        if (now - this.lastTapAtMs < 220) {
          return;
        }
        this.lastTapAtMs = now;
      }

      const srcLabel = event.sysEvent?.eventSource
        ? ` via ${getEventSourceLabel(event.sysEvent.eventSource)}`
        : '';
      this.callbacks.onLog(
        'G2_BRIDGE',
        `Gesture ${gesture}${srcLabel}${typeof listIdx === 'number' ? ` (row ${listIdx})` : ''}`
      );
      this.callbacks.onGesture(gesture, listIdx, Boolean(event.listEvent));
    });
  }

  async render(payload: HudRenderPayload) {
    this.lastPayload = payload;
    if (!this.bridge || !this.isInForeground) return;

    this.renderQueue = this.renderQueue
      .catch(() => {})
      .then(() => this.renderToHardware(payload, !this.startupCreated));
    await this.renderQueue;
  }

  private async renderToHardware(payload: HudRenderPayload, isStartup: boolean) {
    if (!this.bridge || !this.isInForeground) return;

    try {
      const cfg = buildSdkPageContainerConfig(payload);
      const isTextBacked = payload.mode === 'TEXT' || Boolean(payload.interactiveTextScroll);

      if (isTextBacked) {
        // Flicker-free incremental updates for header & body independently when already in TEXT mode
        if (!isStartup && this.currentMode === 'TEXT') {
          if (cfg.headerContent !== this.lastHeaderContent) {
            const okHdr = await this.bridge.textContainerUpgrade(
              new TextContainerUpgrade({
                containerID: 2,
                containerName: 'jarvid-hdr',
                content: cfg.headerContent,
              })
            );
            if (okHdr !== false) this.lastHeaderContent = cfg.headerContent;
          }
          if (cfg.bodyContent !== this.lastBodyContent) {
            const okBody = await this.bridge.textContainerUpgrade(
              new TextContainerUpgrade({
                containerID: 1,
                containerName: 'jarvid-text',
                content: cfg.bodyContent,
              })
            );
            if (okBody !== false) this.lastBodyContent = cfg.bodyContent;
          }
          return;
        }

        let ok = false;
        if (isStartup) {
          const res = await this.bridge.createStartUpPageContainer(
            new CreateStartUpPageContainer({
              containerTotalNum: cfg.containerTotalNum,
              textObject: cfg.textObject,
              menuObject: cfg.menuObject,
            })
          );
          ok = res === StartUpPageCreateResult.success;
          if (ok) this.startupCreated = true;
          else this.callbacks?.onLog('G2_BRIDGE', `Startup container rejected (code ${res})`);
        } else {
          ok =
            (await this.bridge.rebuildPageContainer(
              new RebuildPageContainer({
                containerTotalNum: cfg.containerTotalNum,
                textObject: cfg.textObject,
                menuObject: cfg.menuObject,
              })
            )) !== false;
        }

        if (ok) {
          this.currentMode = 'TEXT';
          this.lastHeaderContent = cfg.headerContent;
          this.lastBodyContent = cfg.bodyContent;
          this.lastListKey = '';
        }
        return;
      }

      // LIST mode: if list rows are unchanged, ONLY upgrade header text (keeps scroll cursor intact!)
      if (!isStartup && this.currentMode === 'LIST' && cfg.listKey === this.lastListKey) {
        if (cfg.headerContent !== this.lastHeaderContent) {
          const okHdr = await this.bridge.textContainerUpgrade(
            new TextContainerUpgrade({
              containerID: 2,
              containerName: 'jarvid-hdr',
              content: cfg.headerContent,
            })
          );
          if (okHdr !== false) this.lastHeaderContent = cfg.headerContent;
        }
        return;
      }

      let ok = false;
      if (isStartup) {
        const res = await this.bridge.createStartUpPageContainer(
          new CreateStartUpPageContainer({
            containerTotalNum: cfg.containerTotalNum,
            textObject: cfg.textObject,
            listObject: cfg.listObject,
            menuObject: cfg.menuObject,
          })
        );
        ok = res === StartUpPageCreateResult.success;
        if (ok) this.startupCreated = true;
        else this.callbacks?.onLog('G2_BRIDGE', `Startup list rejected (code ${res})`);
      } else {
        ok =
          (await this.bridge.rebuildPageContainer(
            new RebuildPageContainer({
              containerTotalNum: cfg.containerTotalNum,
              textObject: cfg.textObject,
              listObject: cfg.listObject,
              menuObject: cfg.menuObject,
            })
          )) !== false;
      }

      if (ok) {
        this.currentMode = 'LIST';
        this.lastHeaderContent = cfg.headerContent;
        this.lastListKey = cfg.listKey;
        this.lastBodyContent = '';
      }
    } catch (err: any) {
      this.callbacks?.onLog('G2_BRIDGE', `HUD sync warning: ${err?.message || String(err)}`);
    }
  }

  async startVoiceCapture(): Promise<boolean> {
    this.pcmChunks = [];
    this.activeAudioSource = null;
    this.isCapturingAudio = true;

    // 1. Even Hub 16kHz PCM stream: the companion phone's microphone first (clearer speech for
    // transcription), the G2 glasses microphone if the phone mic can't open
    if (this.bridge && this.startupCreated) {
      try {
        const openedPhone = await this.bridge.audioControl(true, AudioInputSource.Phone);
        if (openedPhone) {
          this.activeAudioSource = AudioInputSource.Phone;
          this.callbacks?.onLog('VOICE', 'Phone 16kHz microphone opened');
          return true;
        }
        const openedGlasses = await this.bridge.audioControl(true, AudioInputSource.Glasses);
        if (openedGlasses) {
          this.activeAudioSource = AudioInputSource.Glasses;
          this.callbacks?.onLog('VOICE', 'Phone mic unavailable; using G2 glasses microphone');
          return true;
        }
        this.callbacks?.onLog('VOICE', 'Even Hub mic unavailable, trying Web Speech');
      } catch {
        // Fall through to browser speech API
      }
    }

    // 2. Standalone browser Web Speech API fallback
    const SpeechRec =
      typeof window !== 'undefined'
        ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
        : null;

    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        let deliveredTranscript = false;
        rec.lang = 'en-US';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        rec.onresult = (e: any) => {
          const text = e?.results?.[0]?.[0]?.transcript || '';
          this.isCapturingAudio = false;
          this.speechRecognition = null;
          this.callbacks?.onMicLevel(0);
          if (text) {
            deliveredTranscript = true;
            this.callbacks?.onTranscript(text, 'web-speech');
          }
        };
        rec.onerror = () => {
          this.isCapturingAudio = false;
          this.speechRecognition = null;
          this.callbacks?.onMicLevel(0);
          this.callbacks?.onCaptureEnd?.();
        };
        rec.onend = () => {
          this.isCapturingAudio = false;
          this.speechRecognition = null;
          this.callbacks?.onMicLevel(0);
          if (!deliveredTranscript) {
            this.callbacks?.onCaptureEnd?.();
          }
        };
        rec.start();
        this.speechRecognition = rec;
        this.callbacks?.onLog('VOICE', 'Browser microphone listening...');
        return true;
      } catch {
        // Ignore
      }
    }

    this.isCapturingAudio = false;
    this.callbacks?.onLog('VOICE', 'No microphone available (type a command in the bar below)');
    return false;
  }

  /**
   * Immediately abort active voice capture and discard buffered audio WITHOUT transcribing.
   */
  async cancelVoiceCapture(): Promise<void> {
    this.isCapturingAudio = false;
    this.pcmChunks = [];
    this.callbacks?.onMicLevel(0);

    if (this.speechRecognition) {
      try {
        if (typeof this.speechRecognition.abort === 'function') {
          this.speechRecognition.abort();
        } else {
          this.speechRecognition.stop();
        }
      } catch {
        // Ignore
      }
      this.speechRecognition = null;
    }

    if (this.bridge && this.startupCreated && this.activeAudioSource) {
      const source = this.activeAudioSource;
      this.activeAudioSource = null;
      try {
        await this.bridge.audioControl(false, source);
      } catch {
        // Ignore
      }
    }
  }

  async stopVoiceCaptureAndTranscribe(): Promise<void> {
    const wasCapturing = this.isCapturingAudio;
    this.isCapturingAudio = false;
    this.callbacks?.onMicLevel(0);

    if (this.speechRecognition) {
      try {
        this.speechRecognition.stop();
      } catch {
        // Ignore
      }
      this.speechRecognition = null;
    }

    if (this.bridge && this.startupCreated && this.activeAudioSource) {
      const source = this.activeAudioSource;
      this.activeAudioSource = null;
      try {
        await this.bridge.audioControl(false, source);
      } catch {
        // Ignore
      }
    }

    if (!wasCapturing || this.pcmChunks.length === 0) return;

    const mergedPcm = concatUint8Arrays(this.pcmChunks);
    this.pcmChunks = [];

    if (mergedPcm.byteLength < 3200) {
      this.callbacks?.onLog('VOICE', 'Audio clip too short (<100ms)');
      this.callbacks?.onNoSpeech?.('Too brief — hold or tap and speak again.');
      return;
    }

    const wavBytes = encodePcm16LeToWav(mergedPcm, 16000);
    this.callbacks?.onTranscribing?.();
    this.callbacks?.onLog(
      'VOICE',
      `Transcribing ${(mergedPcm.byteLength / 32000).toFixed(1)}s of 16kHz PCM audio...`
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetch(apiUrl('/api/stt'), {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav' },
        body: wavBytes.slice().buffer as ArrayBuffer,
        signal: controller.signal,
      });
      if (!res.ok) {
        this.callbacks?.onLog('VOICE', `STT error: HTTP ${res.status}`);
        this.callbacks?.onNoSpeech?.('Speech service unavailable — type below.');
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        text?: string;
        provider?: string;
        latencyMs?: number;
      };
      if (data?.ok && data.text) {
        this.callbacks?.onLog(
          'VOICE',
          `Heard "${data.text}" (${data.provider}, ${data.latencyMs}ms)`
        );
        this.callbacks?.onTranscript(data.text, data.provider || 'local-whisper');
      } else {
        this.callbacks?.onLog('VOICE', 'No speech detected in audio clip');
        this.callbacks?.onNoSpeech?.("Didn't catch that, sir — tap to retry.");
      }
    } catch (err: any) {
      this.callbacks?.onLog('VOICE', `STT error: ${err?.message || 'failed'}`);
      this.callbacks?.onNoSpeech?.('Transcription timed out — tap to retry.');
    } finally {
      clearTimeout(timer);
    }
  }
}

export const evenBridge = new JarvidEvenBridgeController();
