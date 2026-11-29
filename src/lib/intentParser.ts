import type { HudScreen, VoiceIntent } from '../types';
import { fixMisheardTerms } from './speechFixes';

export interface VoiceParseContext {
  hudScreen?: HudScreen;
  selectedPositionVenue?: 'hyperliquid' | 'polymarket';
  activePerpCoin?: 'ETH' | 'BTC';
  hasInsufficientPoly?: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

function normalizeSpokenNumbers(text: string): string {
  // Strip spoken time windows before replacing number words (e.g. "five minutes")
  const withoutTimeWords = text.replace(
    /\b(?:one|two|three|four|five|ten|fifteen|thirty)\s+(?:min(?:ute)?s?|sec(?:ond)?s?)\b/gi,
    ''
  );

  let out = withoutTimeWords.replace(/\ba\s+(hundred|thousand)\b/gi, '1 $1');
  out = out.replace(
    /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s-]+(one|two|three|four|five|six|seven|eight|nine)\b/gi,
    (_, tens: string, ones: string) =>
      String(NUMBER_WORDS[tens.toLowerCase()] + NUMBER_WORDS[ones.toLowerCase()])
  );
  out = out.replace(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/gi,
    (word: string) => String(NUMBER_WORDS[word.toLowerCase()])
  );
  // Collapse spoken magnitudes: "2 hundred 50" -> 250, "1 hundred and 50" -> 150, "15 hundred" -> 1500
  out = out.replace(
    /\b\d+\s+(?:hundred|thousand)\b(?:\s+(?:and\s+)?(?:\d+|hundred|thousand)\b)*/gi,
    (phrase: string) => {
      let total = 0;
      let current = 0;
      for (const tok of phrase.toLowerCase().split(/\s+/)) {
        if (!tok || tok === 'and') continue;
        if (tok === 'hundred') current = (current || 1) * 100;
        else if (tok === 'thousand') {
          total += (current || 1) * 1000;
          current = 0;
        } else current += Number(tok);
      }
      return String(total + current);
    }
  );
  return out;
}

/** "$1,000" -> "$1000", "$2.5k" -> "$2500" (only `$`-prefixed k, so "BTC 100k" price talk is untouched). */
function normalizeWrittenAmounts(text: string): string {
  return text
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\b(\d+)\.0+\b/g, '$1')
    .replace(/\$\s*(\d+(?:\.\d+)?)\s*k\b/gi, (_, n: string) => `$${Math.round(parseFloat(n) * 1000)}`);
}

function extractExplicitDollarAmount(rawText: string): number | null {
  const text = normalizeWrittenAmounts(rawText);
  const dollarMatch = text.match(/\$\s*(\d+(?:\.\d+)?)/i);
  if (dollarMatch) {
    const v = parseFloat(dollarMatch[1]);
    if (Number.isFinite(v) && v > 0) return v;
  }

  const normalized = normalizeSpokenNumbers(text);

  const unitMatch = normalized.match(/(\d+(?:\.\d+)?)\s*(?:dollars?|bucks?|usdc|usd)\b/i);
  if (unitMatch) {
    const v = parseFloat(unitMatch[1]);
    if (Number.isFinite(v) && v > 0) return v;
  }

  // Avoid matching "5 minutes" or "15 minutes" as the dollar amount
  const strippedTime = normalized.replace(/\b\d+\s*(?:min(?:ute)?s?|m|sec(?:ond)?s?|s|x)\b/gi, '');
  const verbNumberMatch = strippedTime.match(
    /\b(?:withdraw|deposit|move|transfer|route|send|place|bet|buy|put|long|short|open|fund|top up|make it|change to|set to|for)\s+(?:a\s+|of\s+|with\s+)?(\d+(?:\.\d+)?)\b/i
  );
  if (verbNumberMatch) {
    const v = parseFloat(verbNumberMatch[1]);
    if (Number.isFinite(v) && v > 0) return v;
  }

  // Standalone bare number utterance (e.g. "20" or "twenty" on LIVE_ODDS / CONFIRM_*)
  const bareNumber = strippedTime.trim().match(/^(\d+(?:\.\d+)?)$/);
  if (bareNumber) {
    const v = parseFloat(bareNumber[1]);
    if (Number.isFinite(v) && v > 0) return v;
  }

  return null;
}

function extractDollarAmount(text: string, fallback = 10): number {
  return extractExplicitDollarAmount(text) ?? fallback;
}

export function parseVoiceIntent(rawInput: string, context?: VoiceParseContext): VoiceIntent {
  const cleaned = fixMisheardTerms(rawInput);
  if (!cleaned) return { type: 'UNKNOWN', raw: '' };

  const lower = cleaned
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[.,!?/:;-]/g, ' ')
    .replace(/\bh\s+l\b/g, 'hl')
    .replace(/\s+/g, ' ')
    // Tickers as speech-to-text writes them: "E.T.H." / "e t h", "ETHUP", "ether"
    .replace(/\be t h\b/g, 'eth')
    .replace(/\bb t c\b/g, 'btc')
    .replace(/\b(eth|btc)(up|down)\b/g, '$1 $2')
    .replace(/\bether\b/g, 'eth')
    .trim();
  const directionSaid = /\b(up|higher|down|lower|drop|fall)\b/.test(lower);
  const saidDirection: 'UP' | 'DOWN' = /\b(down|lower|drop|fall|short)\b/.test(lower) ? 'DOWN' : 'UP';

  const screen = context?.hudScreen;
  const isOnConfirmScreen =
    screen === 'CONFIRM_ROUTE' || screen === 'CONFIRM_BET' || screen === 'CONFIRM_PERP';

  // 1. Direct confirmations / cancellations / disambiguation picks
  if (
    /^(confirm|yes|yep|yeah|approve|execute|do it|send it|go ahead|yes confirm|confirm it|confirm that|confirm trade|confirm bet|confirm route|looks good|sounds good|lock it in|lets go|lets do it|ship it|fire)$/.test(
      lower
    ) ||
    (isOnConfirmScreen && /^(ok|okay|sure|go|bet|all good|done)$/.test(lower))
  ) {
    return { type: 'CONFIRM' };
  }
  if (
    /^(cancel|no|nope|stop|abort|exit|back|dismiss|cancel it|cancel that|never mind|nevermind|go home|home)$/.test(
      lower
    )
  ) {
    return { type: 'CANCEL' };
  }
  if (/^(hyperliquid|hl|hyper liquid|perp|perps)$/.test(lower)) {
    return { type: 'SELECT_VENUE', target: 'hyperliquid' };
  }
  if (/^(polymarket|poly|poly market|prediction)$/.test(lower)) {
    return { type: 'SELECT_VENUE', target: 'polymarket' };
  }
  if (/^(unified|both|all|total|summary|portfolio)$/.test(lower)) {
    return { type: 'SELECT_VENUE', target: 'unified' };
  }

  // 1b. Context-aware ultra-short follow-ups ("Close it", "Buy it", "$20", "Top it up")
  if (screen === 'POSITION_DETAIL') {
    if (
      context?.selectedPositionVenue === 'hyperliquid' &&
      /\b(close it|close this|exit it|exit this|sell it|take profit|flatten it)\b/.test(lower)
    ) {
      return { type: 'CLOSE_PERP', coin: context.activePerpCoin ?? 'ETH' };
    }
    if (
      context?.selectedPositionVenue === 'polymarket' &&
      /\b(settle it|settle this|claim it|resolve it)\b/.test(lower)
    ) {
      return { type: 'SETTLE_BETS' };
    }
  }

  if (screen === 'LIVE_ODDS') {
    if (/^(buy it|take it|take this|take this one|bet it|bet this|put it on)$/.test(lower)) {
      return { type: 'PLACE_BET', amountUsd: 10, marketQuery: 'selected', direction: 'UP', directionSaid: false };
    }
    const bareOrDollar = extractExplicitDollarAmount(cleaned);
    if (
      bareOrDollar !== null &&
      !/\b(hl|hyperliquid|poly|polymarket|btc|bitcoin|eth|ethereum|route|withdraw|deposit|move|transfer)\b/.test(
        lower
      )
    ) {
      return {
        type: 'PLACE_BET',
        amountUsd: bareOrDollar,
        marketQuery: 'selected',
        direction: saidDirection,
        directionSaid,
      };
    }
  }

  if (isOnConfirmScreen) {
    if (
      context?.hasInsufficientPoly &&
      /\b(top it up|top up|route it|fund it|refill|move money|route funds)\b/.test(lower)
    ) {
      return {
        type: 'ROUTE_FUNDS',
        amountUsd: extractDollarAmount(cleaned, 10),
        from: 'hyperliquid',
        to: 'polymarket',
      };
    }
    const updatedAmt = extractExplicitDollarAmount(cleaned);
    if (
      updatedAmt !== null &&
      /^(?:make it|change to|set to|actually|try)?\s*(?:\$?\d|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a hundred|a thousand)/.test(
        lower
      ) &&
      !/\b(hl|hyperliquid|poly|polymarket|btc|bitcoin|eth|ethereum)\b/.test(lower)
    ) {
      return { type: 'UPDATE_AMOUNT', amountUsd: updatedAmt };
    }
  }

  // 2. Cross-venue routing: "withdraw $10 from hl and deposit to polymarket" / "top up polymarket $15"
  const mentionsHl = /\b(hl|hyperliquid|hyper liquid)\b/.test(lower);
  const mentionsPoly = /\b(poly|polymarket|poly market|polly market)\b/.test(lower);
  const isStrictRouteVerb = /\b(withdraw|deposit|transfer|route|bridge|shift|top up|fund|refill)\b/.test(
    lower
  );
  const isSoftRouteVerb = /\b(move|send)\b/.test(lower);
  const isBetVerb = /\b(place|bet|buy|wager|long|short|predict|put|throw|ape|take)\b/.test(lower);

  const looksLikeRoute =
    (isStrictRouteVerb && (mentionsHl || mentionsPoly)) ||
    /\b(top up|refill)\b/.test(lower) ||
    (isSoftRouteVerb && (mentionsHl || mentionsPoly) && !isBetVerb) ||
    // "$50 from Hyperliquid to Polymarket", even when the "to" was swallowed by speech-to-text
    (mentionsHl && mentionsPoly && /\b(to|from|into)\b/.test(lower)) ||
    // "$20 to Polymarket" with the verb lost: an amount sent to a venue, not a bet on an asset
    (/\d/.test(lower) &&
      /\b(to|into)\s+(poly|polymarket|poly market|polly market)\b/.test(lower) &&
      !isBetVerb &&
      !/\b(btc|bitcoin|eth|ethereum|up|down)\b/.test(lower));

  if (looksLikeRoute) {
    const amountUsd = extractDollarAmount(cleaned, 10);
    const polyToHl =
      /\bfrom\s+(?:poly|polymarket|poly market|polly market)\b/.test(lower) ||
      (/\bto\s+(?:hl|hyperliquid|hyper liquid)\b/.test(lower) &&
        !/\bfrom\s+(?:hl|hyperliquid|hyper liquid)\b/.test(lower));

    return {
      type: 'ROUTE_FUNDS',
      amountUsd,
      from: polyToHl ? 'polymarket' : 'hyperliquid',
      to: polyToHl ? 'hyperliquid' : 'polymarket',
    };
  }

  // 3. Telegram alerts / inbox check
  if (/\b(telegram|tg alerts?|tg messages?|show alerts?|my alerts?|read alerts?)\b/.test(lower)) {
    return { type: 'SHOW_TELEGRAM' };
  }

  // 4. Settle expired Polymarket bets
  if (/\b(settle|claim|resolve)\b/.test(lower) && !mentionsHl) {
    return { type: 'SETTLE_BETS' };
  }

  // 5. Hyperliquid paper perp write commands (Open LONG/SHORT or CLOSE perp)
  const mentionsPerpCue = /\b(perp|perps|hyperliquid|hl|hyper liquid)\b/.test(lower);
  const mentionsTimeWindow = /\b(\d+|five|fifteen)\s*(?:min(?:ute)?s?|m)\b/.test(lower);
  const perpCoin: 'ETH' | 'BTC' = /\b(btc|bitcoin)\b/.test(lower) ? 'BTC' : 'ETH';

  if (
    /\b(close|flatten|sell|take profit|exit)\b/.test(lower) &&
    /\b(eth|ethereum|btc|bitcoin|perp|perps|position|hl|hyperliquid|hyper liquid)\b/.test(lower) &&
    !mentionsPoly
  ) {
    return { type: 'CLOSE_PERP', coin: perpCoin };
  }

  const hasPerpDirection = /\b(long|short)\b/.test(lower);
  const hasPerpBuy = /\bbuy\b/.test(lower) && mentionsPerpCue;
  const hasPerpAsset = /\b(eth|ethereum|btc|bitcoin)\b/.test(lower);
  if (
    (hasPerpDirection || hasPerpBuy) &&
    hasPerpAsset &&
    !mentionsPoly &&
    !mentionsTimeWindow &&
    (mentionsPerpCue || /\bopen\b/.test(lower) || /^(long|short)\b/.test(lower))
  ) {
    const notionalUsd = Math.max(10, extractDollarAmount(cleaned, 20));
    const side: 'LONG' | 'SHORT' = /\bshort\b/.test(lower) ? 'SHORT' : 'LONG';
    return {
      type: 'PLACE_PERP',
      coin: perpCoin,
      side,
      notionalUsd,
    };
  }

  // 6. Live price check ("What's BTC at?", "ETH price?", "Check Bitcoin price")
  if (
    /\b(price|trading at|at right now)\b/.test(lower) ||
    /\b(whats|what is|wheres|where is|how much is)\s+(btc|bitcoin|eth|ethereum)\b/.test(lower)
  ) {
    const mentionsBtc = /\b(btc|bitcoin)\b/.test(lower);
    const mentionsEth = /\b(eth|ethereum)\b/.test(lower);
    const asset: 'BTC' | 'ETH' | 'ALL' =
      mentionsBtc && !mentionsEth ? 'BTC' : mentionsEth && !mentionsBtc ? 'ETH' : 'ALL';
    return { type: 'CHECK_PRICE', asset };
  }

  // 7. Live odds browsing: "show live odds", "what are the odds", "live markets"
  if (
    /\b(odds|live market|live markets|browse market|show market|show markets)\b/.test(lower) &&
    !/\b(place|bet|buy|put)\b/.test(lower)
  ) {
    return { type: 'SHOW_ODDS' };
  }

  // 8. Unified balances + ROI: "show unified balances", "how much do i have", "am i up"
  if (
    /\b(unified|total balance|net worth|total roi|overall roi|combined balance|my balance|check balance|check my balance|show balance|show balances|show portfolio|my portfolio|show my roi|check roi|how much do i have|whats my balance|what is my balance|my equity|how am i doing|am i up|am i winning|am i down)\b/.test(
      lower
    )
  ) {
    return { type: 'SHOW_UNIFIED' };
  }

  // 9. Positions query: "show my position", "my positions", "open positions", "check position"
  if (/\b(position|positions|holdings|open orders?|my bets?|pnl|profit)\b/.test(lower)) {
    if (mentionsHl && !mentionsPoly) {
      return { type: 'SELECT_VENUE', target: 'hyperliquid' };
    }
    if (mentionsPoly && !mentionsHl) {
      return { type: 'SELECT_VENUE', target: 'polymarket' };
    }
    return { type: 'SHOW_POSITIONS' };
  }

  // 10. Placing a Polymarket bet: "place $10 on btc, 5 minutes the prices will go up", "put $10 on btc"
  const mentionsAsset = /\b(btc|bitcoin|eth|ethereum)\b/.test(lower);
  const mentionsDirection = /\b(go up|goes up|will go up|up|higher|down|go down|lower)\b/.test(
    lower
  );

  if (isBetVerb || (mentionsAsset && mentionsDirection)) {
    const amountUsd = extractDollarAmount(cleaned, 10);

    let marketQuery: 'btc' | 'eth' | 'selected' = 'selected';
    if (/\b(btc|bitcoin)\b/.test(lower)) marketQuery = 'btc';
    else if (/\b(eth|ethereum)\b/.test(lower)) marketQuery = 'eth';

    const direction: 'UP' | 'DOWN' = /\b(down|lower|drop|fall|short)\b/.test(lower) ? 'DOWN' : 'UP';

    return {
      type: 'PLACE_BET',
      amountUsd,
      marketQuery,
      direction,
      directionSaid,
    };
  }

  // 11. Natural conversational greetings & replies for Even G2 glasses HUD
  if (
    /\b(how are you|how is it going|hows it going|whats up|what is up|you there|how are things)\b/.test(
      lower
    )
  ) {
    return { type: 'CONVERSE', mood: 'status' };
  }
  if (
    /^(hey|hi|hello|yo|sup|good morning|good afternoon|good evening|morning|evening|hey jarvid|hi jarvid|hello jarvid|jarvid)\b/.test(
      lower
    )
  ) {
    return { type: 'CONVERSE', mood: 'greet' };
  }
  if (/\b(thanks|thank you|appreciate it|cheers|awesome job|nice one)\b/.test(lower)) {
    return { type: 'CONVERSE', mood: 'thanks' };
  }
  if (/\b(tired|rough|exhausted|long day|busy|stressed|bad day|not great)\b/.test(lower)) {
    return { type: 'CONVERSE', mood: 'tired' };
  }
  if (
    /^(good|great|doing good|doing great|pretty good|im good|i am good|fine|not bad|amazing|wonderful|solid|feeling good)$/.test(
      lower
    )
  ) {
    return { type: 'CONVERSE', mood: 'good' };
  }

  return { type: 'UNKNOWN', raw: cleaned };
}
