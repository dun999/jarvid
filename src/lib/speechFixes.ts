/**
 * Fixes the ways speech-to-text mishears Jarvid's vocabulary ("Hyperloop", "Pali Market",
 * "5 minute town", "open along"). Each rule comes from a real transcript of a spoken command.
 *
 * The API server applies this to every transcript, so the lens shows what was meant, and the
 * intent parser applies it again for text from the browser's speech API and Telegram.
 */
const SPOKEN_TERM_FIXES: Array<[RegExp, string]> = [
  // Hyperliquid: "Hyperloop with", "Hyperlink with", "hyper liquid", "hyperlick"
  [/\bhyper[\s-]?(?:liqu\w*|link with|link|loop with|loop|lick with|lick|lequid)\b/gi, 'Hyperliquid'],
  // Polymarket: "Polymericate", "Polymerkit", "polymark it", "Pali Market", "Tapali Market"
  [
    /\b(?:ta|ja)?(?:poly|polly|pali|poli|pauly|pally|paulie|polli)[\s-]?m[ae]r(?:kets?|k it|kit|ikit|iket|icate|icat|cat|quette|ked|k)\b/gi,
    'Polymarket',
  ],
  // Bitcoin: "bit coin", "on-bit coin", "with coin"
  [/\b(?:bit|with)[\s-]coins?\b/gi, 'bitcoin'],
  // "live odds" heard as "live mods", "light marks"
  [/\b(?:live|life|light)\s+(?:odds|odd|mods|ods|ads|marks)\b/gi, 'live odds'],
  // "open a long" heard as "open along"
  [/\b(open|go|take|place|put|start)\s+along\b/gi, '$1 a long'],
  [/^along\b/i, 'long'],
  // "5 minute up" heard as "5 MinuteUp"; "15 minute down" heard as "15 minute town"
  [/\b(minutes?|min)(up|down)\b/gi, '$1 $2'],
  [/\b(minutes?|min)\s+town\b/gi, '$1 down'],
  [/\bminne?town\b/gi, 'minute down'],
  // "ETH" heard as "eating H"
  [/\beating[\s-]+h\b/gi, 'ETH'],
  // A command that opens with an amount: "bet $5" heard as "met $5" / "at $10", "send $15" as "and $15"
  [/^(?:met|meth|at|that|bed|pet|bat)\s+(?=\$?\d)/i, 'bet '],
  [/^and\s+(?=\$?\d)/i, 'send '],
];

export function fixMisheardTerms(text: string): string {
  let out = text.trim();
  for (const [pattern, replacement] of SPOKEN_TERM_FIXES) out = out.replace(pattern, replacement);
  return out;
}
