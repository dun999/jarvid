<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/jarvid-mark-light.svg" />
    <img src="./assets/jarvid-mark.svg" alt="Jarvid" width="84" />
  </picture>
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
| **Live Odds** | The current Polymarket Bitcoin 5-minute Up/Down market with a countdown. Bets are Bitcoin only |

Swipe to move between them. Every screen is 4 lines on the 576×288 lens.

## Write: say it, tap it

Hold the temple (or the Even R1 ring) and speak. Jarvid listens through your phone's microphone,
or the G2 glasses microphone if the phone's can't open. It shows a ticket with the exact amount;
one tap confirms, a double-tap cancels. Every trade, bet and transfer is paper, filled at live
prices.

| Say | Ticket |
| --- | --- |
| *"move twenty dollars to Polymarket"* | `ROUTE \| $20.00 -> Polymarket` |
| *"long ETH"* → *"make it fifty"* | `LONG $50 ETH-PERP` on Hyperliquid |
| *"close it"* (on a position) | Closes that position at the live price |
| *"bet ten dollars on BTC 5 minute up"* | `$10` on the live BTC 5m Up market |

Speech is transcribed locally (Whisper Base, no API key), or by Groq's Whisper Large if you set
`GROQ_API_KEY`, which is much more accurate. Common mishearings of trading words ("Hyperloop",
"Pali Market", "5 minute town") are corrected before parsing. Amounts are parsed by tested rules,
not guessed by an LLM: `"$1,000"`, `"$2.5k"` and `"two hundred fifty dollars"` all come out right,
and price talk like `"BTC to 100k"` is never read as a size.

## How the balance is calculated

```
Unified balance = Hyperliquid equity + Polymarket cash + live value of open Polymarket bets
ROI            = (open + realized PnL on both venues) / (unified balance - that PnL)
```

- **Hyperliquid equity** is paper cash plus the open PnL of paper perps, marked to the live
  Hyperliquid mid. Margin is 5x and locked margin can't be moved out
  ([src/lib/balanceMath.ts](src/lib/balanceMath.ts)).
- **Open bets** are marked to the live Polymarket CLOB midpoint.
- The ROI baseline is captured only after the first successful Hyperliquid fetch, so a slow
  network can't make the starting point zero.
- **Every screen shows the same number.** Both paper ledgers live in the API server, and every
  browser tab, the simulator and the glasses re-sync with it every 2.5 seconds. Hyperliquid
  orders and transfers are filled by the server. Polymarket bets are filled in the WebView and
  pushed to the server; if two screens disagree, the most recent change wins.

## What is live and what is paper

Prices are live. Money is not: there are no wallets or keys, and nothing is sent to either venue.

| Part | Mode |
| --- | --- |
| Hyperliquid prices | **Live.** ETH and BTC mids from the public Hyperliquid mainnet API. |
| Hyperliquid balance, positions, orders | **Paper.** Orders fill at the live mid with Hyperliquid's lot sizes and $10 minimum, 5x margin checks, and one-way netting. Orders are refused if the price isn't live. |
| Polymarket odds | **Live.** Gamma API market discovery and CLOB midpoints. |
| Polymarket bets | **Paper.** Expired bets settle on Polymarket's official result when the API has it, otherwise on the last price. |
| Move funds HL → Polymarket | **Paper.** Debits the Hyperliquid paper balance and credits the Polymarket paper balance. |

A new account starts with $150 cash on Hyperliquid, $2 on Polymarket, and no open positions or
bets. The Hyperliquid ledger is saved in `.cache/jarvid-hl-paper.json` and the Polymarket ledger
in `.cache/jarvid-session.json`, so both survive a restart. Reset puts both back to the start.

If live odds are unavailable, fallback odds are labelled `SIM`.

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
- Paper only. Jarvid holds no wallets or keys and never signs anything.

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
cp .env.example .env     # works as is
bun run dev              # API on :5174, WebView on :5173
bun run sim              # Even Hub simulator (second terminal)
```

Optional `.env` settings:
- `TELEGRAM_BOT_TOKEN`: a bot from @BotFather. Send it `/start` once to link your chat.
- `GROQ_API_KEY` (recommended) or `OPENAI_API_KEY`: cloud speech-to-text instead of local
  Whisper. Far better with accents and noise; Groq has a free tier.

## Architecture

```
Even G2 / R1 ring / Even Hub simulator      576x288 lens, 16 kHz mic
        │  @evenrealities/even_hub_sdk 0.0.16
        ▼
Jarvid WebView                              React 19, Zustand screen state machine, Vite
        │  /api/*
        ▼
Bun API (server/index.ts)                   shared Polymarket paper ledger, routes
  ├── hyperliquid.ts   Hyperliquid paper ledger: live mainnet prices, perps, balance
  ├── polymarket.ts    Gamma markets, CLOB midpoints, bet settlement
  ├── telegram.ts      receipts, /portfolio, /odds, linked-chat calls
  └── stt.ts           local Whisper Base EN (ONNX on CPU), optional Groq / OpenAI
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
bun test        # 60 tests: paper ledgers, balance math, voice parsing and mishearing fixes, gestures, SDK screens, Telegram gate
bun run pack    # builds jarvid.ehpk
```

For a standalone `.ehpk` on a phone, host the API over HTTPS, set `VITE_API_BASE_URL` before
packing, and add that origin to the `network` whitelist in `app.json`.

## Built during the hackathon

All code in `src/`, `server/`, `scripts/` and `tests/` was written during the Heads Up: Even
Realities Hackathon (Nov 23–29, 2026), using open-source packages: `@evenrealities/even_hub_sdk`,
`react`, `zustand`, `@huggingface/transformers`, `tailwindcss`, `vite`.
