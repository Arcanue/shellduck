/**
 * Glyph tier 0 is ASCII only (research 02): the text painter folds every character outside
 * 0x20–0x7E here, so screens keep their strings (`·`, `—`, `…`, arrows, box drawing) and a tier-0
 * terminal still gets printable ASCII. Widgets that pick tier glyphs themselves (`pickGlyph`) never
 * reach this; it is the safety net for text.
 */

/** Characters with a conventional ASCII spelling. */
const FOLD: Readonly<Record<string, string>> = Object.freeze({
  '·': '.',
  '•': '*',
  '∙': '.',
  '—': '-',
  '–': '-',
  '‒': '-',
  '−': '-',
  '…': '...',
  '×': 'x',
  '÷': '/',
  '→': '->',
  '←': '<-',
  '↑': '^',
  '↓': 'v',
  '↔': '<->',
  '↕': '^v',
  '↗': '^',
  '↘': 'v',
  '⇄': '<>',
  '‘': "'",
  '’': "'",
  '‚': ',',
  '“': '"',
  '”': '"',
  '„': '"',
  '«': '<<',
  '»': '>>',
  '‹': '<',
  '›': '>',
  '▲': '^',
  '△': '^',
  '▼': 'v',
  '▽': 'v',
  '▶': '>',
  '▷': '>',
  '◀': '<',
  '◁': '<',
  '●': '*',
  '○': 'o',
  '◆': '*',
  '◇': 'o',
  '■': '#',
  '□': '[]',
  '★': '*',
  '☆': '*',
  '✓': '+',
  '✔': '+',
  '✕': 'x',
  '✗': 'x',
  '✘': 'x',
  '♪': '#',
  '♫': '#',
  '°': 'o',
  '±': '+-',
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
  '≈': '~',
  '€': 'EUR',
  '£': 'GBP',
  '©': '(c)',
  '®': '(R)',
  '™': 'TM',
  '\u00a0': ' ',
  '\u2009': ' ',
  '\u202f': ' ',
  '⌘': 'Cmd',
  '⌥': 'Opt',
  '⇧': 'Shift',
  '⏎': 'Enter',
  '↵': 'Enter',
  '⌫': 'Bksp',
});

/** True when every code unit is printable ASCII (or a newline). */
export function isAsciiText(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 0x20 || c > 0x7e) && c !== 0x0a) return false;
  }
  return true;
}

/** Box drawing (U+2500–U+257F), blocks (U+2580–U+259F) and Braille (U+2800–U+28FF) by shape. */
function foldShape(code: number): string | undefined {
  if (code >= 0x2500 && code <= 0x257f) {
    // Horizontal lines, vertical lines, then everything with a corner or a junction.
    if ([0x2500, 0x2501, 0x2504, 0x2505, 0x2508, 0x2509, 0x254c, 0x254d, 0x2550, 0x2574, 0x2576, 0x2578, 0x257a, 0x257c, 0x257e].includes(code)) return '-';
    if ([0x2502, 0x2503, 0x2506, 0x2507, 0x250a, 0x250b, 0x254e, 0x254f, 0x2551, 0x2575, 0x2577, 0x2579, 0x257b, 0x257d, 0x257f].includes(code)) return '|';
    if (code === 0x2571) return '/';
    if (code === 0x2572) return '\\';
    if (code === 0x2573) return 'X';
    return '+';
  }
  if (code >= 0x2580 && code <= 0x259f) return code >= 0x2591 && code <= 0x2593 ? ':' : '#';
  if (code >= 0x2800 && code <= 0x28ff) return code === 0x2800 ? ' ' : '.';
  return undefined;
}

/** One grapheme cluster as printable ASCII (possibly several characters; `?` when nothing fits). */
export function foldCluster(cluster: string): string {
  if (isAsciiText(cluster)) return cluster;
  const known = FOLD[cluster];
  if (known !== undefined) return known;
  const first = cluster.codePointAt(0) ?? 0;
  const shape = foldShape(first);
  if (shape !== undefined) return shape;
  // Accented letters and compatibility forms: é → e, ﬁ → fi, ① → 1.
  const plain = cluster.normalize('NFKD').replace(/\p{M}/gu, '');
  if (plain !== '' && isAsciiText(plain)) return plain;
  const known2 = FOLD[plain];
  if (known2 !== undefined) return known2;
  return '?';
}

/** A whole string as printable ASCII (`graphemes` splits it the way the terminal draws it). */
export function foldAscii(text: string, graphemes: (text: string) => Iterable<string>): string {
  if (isAsciiText(text)) return text;
  let out = '';
  for (const g of graphemes(text)) out += g === '\n' ? g : foldCluster(g);
  return out;
}

/**
 * A string as ASCII that keeps every cluster's width (`?` padding a wide one, a fold cut to the
 * cell count): for text fields, whose cursor counts cells of the real value.
 */
export function foldAsciiFixed(text: string, graphemes: (text: string) => Iterable<string>, width: (g: string) => number): string {
  if (isAsciiText(text)) return text;
  let out = '';
  for (const g of graphemes(text)) {
    const w = Math.max(0, width(g));
    if (w === 0) continue;
    const f = foldCluster(g);
    out += (f + '?'.repeat(w)).slice(0, w);
  }
  return out;
}
