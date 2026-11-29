/**
 * Telegram Bot integration for Jarvid Even G2.
 *
 * Activates when TELEGRAM_BOT_TOKEN is set in .env.
 * - Push: Sends execution receipts (paper HL perps, routes, Polymarket paper fills/settlements).
 * - Pull: Polls inbound messages. Trade calls from linked chats surface on the Even G2 HUD as a
 *         ready ticket (1-Tap review, 1-Tap execute). /portfolio and /odds answer the owner chat only.
 *
 * Safety: only the owner chat (TELEGRAM_CHAT_ID, or the first chat that sends /start) and chats listed
 * in TELEGRAM_ALLOWED_CHAT_IDS can reach the glasses. Messages older than TELEGRAM_MAX_SIGNAL_AGE_SEC
 * (default 600s) are dropped, so calls queued while the server was offline never resurface as fresh.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface TelegramAlert {
  id: number;
  from: string;
  text: string;
  ts: number;
}

const LINK_FILE = join(process.cwd(), '.cache', 'telegram-link.json');

const recentAlerts: TelegramAlert[] = [];
let sentCount = 0;
let lastUpdateId = 0;
let discoveredChatId: string | null = loadPersistedChatId();
let botUsername: string | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let isPolling = false;

function loadPersistedChatId(): string | null {
  try {
    if (!existsSync(LINK_FILE)) return null;
    const parsed = JSON.parse(readFileSync(LINK_FILE, 'utf8')) as { chatId?: unknown };
    return typeof parsed.chatId === 'string' && parsed.chatId ? parsed.chatId : null;
  } catch {
    return null;
  }
}

function persistChatId(chatId: string) {
  try {
    mkdirSync(dirname(LINK_FILE), { recursive: true });
    writeFileSync(LINK_FILE, JSON.stringify({ chatId }), 'utf8');
  } catch {
    // Non-fatal if filesystem is read-only
  }
}

function getTelegramConfig() {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || discoveredChatId || '').trim();
  return { token, chatId };
}

function getMaxSignalAgeMs(): number {
  const sec = Number(process.env.TELEGRAM_MAX_SIGNAL_AGE_SEC);
  return (Number.isFinite(sec) && sec > 0 ? sec : 600) * 1000;
}

function getExtraAllowedChatIds(): string[] {
  return (process.env.TELEGRAM_ALLOWED_CHAT_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Pure gate for inbound Telegram messages (exported for unit tests).
 * - 'owner': the linked chat — may run commands and send trade calls.
 * - 'signal': an extra allowed chat (e.g. a signal group) — trade calls only, no commands.
 * - 'foreign': any other chat — ignored, so strangers can neither read the portfolio nor push calls.
 * - 'stale': older than maxAgeMs — ignored, so queued calls never execute at today's price.
 */
export function classifyInboundTelegramMessage(params: {
  chatId: string;
  dateSec?: number;
  nowMs: number;
  ownerChatId: string;
  extraAllowedChatIds: string[];
  maxAgeMs: number;
}): 'owner' | 'signal' | 'foreign' | 'stale' {
  const isOwner = Boolean(params.ownerChatId) && params.chatId === params.ownerChatId;
  const isSignal = params.extraAllowedChatIds.includes(params.chatId);
  if (!isOwner && !isSignal) return 'foreign';
  if (typeof params.dateSec === 'number' && params.nowMs - params.dateSec * 1000 > params.maxAgeMs) {
    return 'stale';
  }
  return isOwner ? 'owner' : 'signal';
}

async function tgCall<T = any>(
  token: string,
  method: string,
  body?: Record<string, unknown>,
  timeoutMs = 5000
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { ok?: boolean; result?: T };
    return json?.ok ? (json.result ?? null) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function getTelegramStatus() {
  const { token, chatId } = getTelegramConfig();
  return {
    configured: Boolean(token && chatId),
    botTokenSet: Boolean(token),
    chatIdSet: Boolean(chatId),
    botUsername,
    sentCount,
    recentAlerts: recentAlerts.slice(0, 6),
  };
}

export async function sendTelegramReceipt(
  title: string,
  lines: string[],
  targetChatId?: string
): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
  const { token, chatId } = getTelegramConfig();
  const dest = targetChatId || chatId;
  if (!token) {
    return {
      ok: false,
      skipped: true,
      error: 'Set TELEGRAM_BOT_TOKEN in .env to enable Telegram alerts',
    };
  }
  if (!dest) {
    return {
      ok: false,
      skipped: true,
      error: `Send /start to ${botUsername || 'your Telegram bot'} first to auto-link your chat ID`,
    };
  }

  const text = [`Jarvid G2 — ${title}`, ...lines].join('\n');
  const result = await tgCall(token, 'sendMessage', {
    chat_id: dest,
    text,
    disable_web_page_preview: true,
  });

  if (result) {
    sentCount += 1;
    return { ok: true };
  }
  return { ok: false, error: 'Telegram Bot API request failed' };
}

export function startTelegramPolling(handlers: {
  getPortfolioSummary: () => Promise<string[]>;
  getOddsSummary: () => Promise<string[]>;
}) {
  const { token } = getTelegramConfig();
  if (!token || pollTimer) return;

  // Fetch bot identity once
  void tgCall<{ username?: string }>(token, 'getMe').then((me) => {
    if (me?.username) {
      botUsername = `@${me.username}`;
      console.log(`[Telegram] Connected bot ${botUsername}`);
    }
  });

  const pollOnce = async () => {
    if (isPolling) return;
    const cfg = getTelegramConfig();
    if (!cfg.token) return;
    isPolling = true;

    try {
      const updates = await tgCall<any[]>(
        cfg.token,
        'getUpdates',
        {
          offset: lastUpdateId > 0 ? lastUpdateId + 1 : undefined,
          limit: 10,
          timeout: 0,
        },
        4000
      );

      if (!Array.isArray(updates)) return;
      for (const upd of updates) {
        if (typeof upd?.update_id === 'number' && upd.update_id > lastUpdateId) {
          lastUpdateId = upd.update_id;
        }
        const msg = upd?.message || upd?.channel_post;
        const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
        const chatId = msg?.chat?.id ? String(msg.chat.id) : '';
        if (!text || !chatId) continue;
        const lower = text.toLowerCase();
        const nowMs = Date.now();
        const dateSec = typeof msg?.date === 'number' ? msg.date : undefined;
        const isFresh = dateSec === undefined || nowMs - dateSec * 1000 <= getMaxSignalAgeMs();

        // An unlinked bot is claimed only by a fresh /start (never by an arbitrary first message)
        if (!process.env.TELEGRAM_CHAT_ID && !discoveredChatId) {
          if (!lower.startsWith('/start') || !isFresh) continue;
          discoveredChatId = chatId;
          persistChatId(chatId);
          console.log(
            `[Telegram] Linked owner chat ${chatId}. Set TELEGRAM_CHAT_ID=${chatId} in .env to pin it.`
          );
        }

        const access = classifyInboundTelegramMessage({
          chatId,
          dateSec,
          nowMs,
          ownerChatId: getTelegramConfig().chatId,
          extraAllowedChatIds: getExtraAllowedChatIds(),
          maxAgeMs: getMaxSignalAgeMs(),
        });
        if (access === 'foreign') {
          console.warn(`[Telegram] Ignored message from unlinked chat ${chatId}`);
          continue;
        }
        if (access === 'stale') {
          console.warn(`[Telegram] Dropped stale message from chat ${chatId} (older than max signal age)`);
          continue;
        }

        const from =
          msg?.from?.username
            ? `@${msg.from.username}`
            : msg?.from?.first_name || msg?.chat?.title || 'Telegram';

        if (lower.startsWith('/')) {
          // Commands answer the owner chat only, so a signal group never sees the portfolio
          if (access !== 'owner') continue;
        }

        if (lower.startsWith('/start') || lower.startsWith('/help')) {
          await sendTelegramReceipt(
            'Bot Ready',
            [
              '/portfolio — Live Hyperliquid + Polymarket snapshot',
              '/odds — Live Polymarket odds for Bitcoin Up/Down (5 minutes)',
              'Or send any trade intent (e.g. "Long $20 ETH on HL") to stage it on Even G2.',
            ],
            chatId
          );
          continue;
        }

        if (lower.startsWith('/portfolio') || lower.startsWith('/status') || lower.startsWith('/balance')) {
          const lines = await handlers.getPortfolioSummary();
          await sendTelegramReceipt('Portfolio Snapshot', lines, chatId);
          continue;
        }

        if (lower.startsWith('/odds')) {
          const lines = await handlers.getOddsSummary();
          await sendTelegramReceipt('Live Polymarket Odds', lines, chatId);
          continue;
        }

        // Surface inbound Telegram signals/messages for Even G2 glasses HUD
        if (lower.startsWith('/')) continue; // Unknown command: never surface as a trade call

        recentAlerts.unshift({
          id: upd.update_id,
          from,
          text: text.slice(0, 140),
          ts: dateSec !== undefined ? dateSec * 1000 : nowMs,
        });
        if (recentAlerts.length > 10) recentAlerts.length = 10;
      }
    } finally {
      isPolling = false;
    }
  };

  void pollOnce();
  pollTimer = setInterval(() => {
    void pollOnce();
  }, 4000);
}
