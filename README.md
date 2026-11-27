<p align="center">
  <img src="./assets/jarvid-crest-ink.svg" alt="Jarvid" width="56" height="56" />
</p>

<h1 align="center">Jarvid</h1>

<p align="center">
  <strong>One balance for Hyperliquid and Polymarket, on your Even G2.</strong><br/>
  Glance at your whole book. Say where the money goes. Tap to confirm.
</p>

<p align="center">
  Track: Crypto &amp; DeFi · Heads Up: Even Realities Hackathon 2026
</p>

<p align="center">
  <img src="./docs/hud-balance.png" alt="Jarvid on the G2 lens: unified balance, venue split, and a voice route ticket" />
</p>

---

## Why

If you trade perps on Hyperliquid and predictions on Polymarket, your money lives in two apps
with two balances. There is no single answer to "am I up right now?" without opening both and
adding numbers in your head. And when the next trade is on the other venue, getting capital
there means a withdrawal, a bridge and a deposit.

Jarvid puts **one number** on your glasses: everything you hold on both venues, with combined
PnL. When you need to act, you say it and tap.

## Read: the glance

| Screen | What it shows |
| --- | --- |
| **Home** | Total balance across both venues and combined ROI, with the venue split and open position count |
| **Portfolio** | Hyperliquid equity and PnL · Polymarket equity and PnL |
| **Positions** | Each open perp and bet with live PnL; one tap for its quick action |
| **Live Odds** | Current Polymarket BTC 5-minute and ETH 15-minute markets with a countdown |

Swipe to move between them. Every screen is 4 lines on the 576×288 lens.

## Write: say it, tap it

Hold the temple (or the Even R1 ring) and speak. Jarvid shows a ticket with the exact amount;
one tap confirms, a double-tap cancels.

| Say | Ticket |
| --- | --- |
| *"move twenty dollars to Polymarket"* | `ROUTE \| $20.00 -> Polymarket` |
| *"long ETH"* → *"make it fifty"* | `LONG $50 ETH-PERP` on Hyperliquid |
| *"close it"* (on a position) | Reduce-only close of that position |
| *"bet ten dollars on BTC 5 minute up"* | `$10` on the live BTC 5m Up market |

Speech is transcribed locally (Whisper Tiny, no API key). Amounts are parsed by tested rules,
not guessed by an LLM: `"$1,000"`, `"$2.5k"` and `"two hundred fifty dollars"` all come out right,
and price talk like `"BTC to 100k"` is never read as a size.

## How the balance is calculated

```
Unified balance = Hyperliquid equity + Polymarket cash + live value of open Polymarket bets
ROI            = (open + realized PnL on both venues) / balance when the session started
```

- **Hyperliquid equity** is the on-chain perp account value plus spot USDC. On unified and
  portfolio-margin accounts the shared USDC is counted once, not twice
  ([src/lib/balanceMath.ts](src/lib/balanceMath.ts)).
- **Open bets** are marked to the live Polymarket CLOB midpoint.
- The ROI baseline is captured only after the first successful Hyperliquid fetch, so a slow
  network can't make the starting point zero.

## What is live and what is paper

| Part | Mode |
| --- | --- |
| Hyperliquid balance, positions, orders | **Live testnet.** Real EIP-712 signed IOC orders, sizes rounded to the market's `szDecimals`, `reduceOnly` on close. |
| Polymarket odds | **Live.** Gamma API market discovery and CLOB midpoints. |
| Polymarket bets | **Paper.** Polymarket has no testnet. Expired bets settle on Polymarket's official result when the API has it, otherwise on the last price. |
| Move funds HL → Polymarket | **Testnet + paper.** A real testnet `usdSend` leaves your Hyperliquid wallet; the Polymarket side is a paper credit. |

If the Hyperliquid wallet is unfunded, Jarvid falls back to a paper ledger and labels it `SIM`.
If live odds are unavailable, fallback odds are labelled `SIM` too.

## Telegram

The Telegram bot is the companion to the lens:

- Every order, bet, settlement and route posts a receipt, including realized PnL on closes.
- `/portfolio` returns the same unified balance; `/odds` returns live markets.
- A trade call from a chat you linked (for example *"Long $25 ETH on HL"*) shows on the lens
  as a ticket you can confirm with two taps.

Only your own chat (the first `/start`, or `TELEGRAM_CHAT_ID`) and chats in
`TELEGRAM_ALLOWED_CHAT_IDS` are accepted, and `/portfolio` only answers your chat. Calls older
than 10 minutes are dropped.

## Safety

- Nothing executes without a tap on a ticket that shows the exact amount.
- Testnet and paper only.
- Keys stay in the local Bun API. The WebView and the `.ehpk` never hold them.

## Controls

| Input | Action |
| --- | --- |
| **Tap** (temple or R1) | Confirm a ticket · quick action on a position · open the mic from Home |
| **Hold** | Push-to-talk |
| **Double-tap** | Cancel · back to Home |
| **Swipe** | Next screen · scroll lists |
| **Menu** | Live Odds · Positions · Unified ROI · Speak · Telegram |

## Quick start

```bash
bun install
cp .env.example .env     # works in paper mode as is
bun run dev              # API on :5174, WebView on :5173
bun run sim              # Even Hub simulator (second terminal)
```

Optional `.env` settings:
- `HL_TRADER_*` and `HL_ROUTER_*`: Hyperliquid **testnet** wallets for live balances, orders and routing.
- `TELEGRAM_BOT_TOKEN`: a bot from @BotFather. Send it `/start` once to link your chat.
- `GROQ_API_KEY` or `OPENAI_API_KEY`: cloud speech-to-text instead of local Whisper.

To open a demo ETH-PERP on testnet, fund `HL_TRADER_ADDRESS` and run `bun run setup:hl`.

## Architecture

```
Even G2 / R1 ring / Even Hub simulator      576x288 lens, 16 kHz mic
        │  @evenrealities/even_hub_sdk 0.0.16
        ▼
Jarvid WebView                              React 19, Zustand screen state machine, Vite
        │  /api/*
        ▼
Bun API (server/index.ts)                   holds keys, signs, talks to each service
  ├── hyperliquid.ts   Hyperliquid testnet: balances, EIP-712 orders, usdSend
  ├── polymarket.ts    Gamma markets + CLOB midpoints, paper ledger
  ├── telegram.ts      receipts, /portfolio, /odds, linked-chat calls
  └── stt.ts           local Whisper Tiny EN (WASM), optional Groq / OpenAI
```

## Even Hub SDK notes

- **Layout.** Text screens use a bright header, a softer body, and an invisible full-screen
  layer that captures gestures. List screens use the native `ListContainerProperty`. Updates go
  through `textContainerUpgrade`, so the odds countdown ticks without resetting the cursor.
- **Validation.** Every screen passes the SDK's `validateEvenHubPageContainer` in tests, with
  headers kept to 34 characters and all text normalized to printable ASCII.
- **Gestures.** `CLICK_EVENT = 0` is dropped on the wire (Protobuf zero value), so explicit
  codes are checked first ([src/lib/gestureNormalizer.ts](src/lib/gestureNormalizer.ts)).
- **Lifecycle.** Writes pause and the mic closes when the app leaves the foreground; state
  re-syncs on return.

## Tests and packaging

```bash
bun test        # 42 tests: balance math, voice parsing, gestures, SDK screens, Telegram gate
bun run pack    # builds jarvid.ehpk
```

For a standalone `.ehpk` on a phone, host the API over HTTPS, set `VITE_API_BASE_URL` before
packing, and add that origin to the `network` whitelist in `app.json`.

## Built during the hackathon

All code in `src/`, `server/`, `scripts/` and `tests/` was written during the Heads Up: Even
Realities Hackathon (Nov 23–29, 2026), using open-source packages: `@evenrealities/even_hub_sdk`,
`react`, `zustand`, `viem`, `@huggingface/transformers`, `tailwindcss`, `vite`.
