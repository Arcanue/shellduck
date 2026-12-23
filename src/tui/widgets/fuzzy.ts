/**
 * Fuzzy matching for the command palette: query characters must appear in order (case-insensitive);
 * matches at word starts and runs of consecutive characters score higher, gaps and late starts lower.
 */

/** A match: its score (higher is better) and the matched character indexes in the text. */
export interface FuzzyMatch {
  readonly score: number;
  readonly positions: readonly number[];
}

function isBoundary(text: string, i: number): boolean {
  if (i === 0) return true;
  const prev = text[i - 1]!;
  const cur = text[i]!;
  return /[\s\-_./:]/.test(prev) || (prev === prev.toLowerCase() && cur !== cur.toLowerCase());
}

/** Scores `text` against `query`; null when the query does not match. An empty query matches all. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase();
  if (q === '') return { score: 0, positions: [] };
  const t = text.toLowerCase();
  // Greedy forward pass that prefers word-boundary hits, then a score over the chosen positions.
  const positions: number[] = [];
  let from = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    let at = -1;
    for (let i = from; i < t.length; i++) {
      if (t[i] !== ch) continue;
      if (at < 0) at = i;
      if (isBoundary(text, i) || (positions.length > 0 && i === positions[positions.length - 1]! + 1)) {
        at = i;
        break;
      }
    }
    if (at < 0) return null;
    positions.push(at);
    from = at + 1;
  }
  let score = 0;
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i]!;
    score += 1;
    if (isBoundary(text, p)) score += 8;
    if (i > 0 && p === positions[i - 1]! + 1) score += 5;
    if (i > 0) score -= Math.min(3, p - positions[i - 1]! - 1) * 0.5;
  }
  score -= positions[0]! * 0.2;
  score -= (text.length - positions.length) * 0.01;
  if (t.startsWith(q)) score += 10;
  return { score, positions };
}

/** Items matching `query`, best first (stable for equal scores). */
export function fuzzyFilter<T>(items: readonly T[], query: string, textOf: (item: T) => string): { readonly item: T; readonly match: FuzzyMatch }[] {
  const out: { item: T; match: FuzzyMatch; index: number }[] = [];
  items.forEach((item, index) => {
    const match = fuzzyMatch(query, textOf(item));
    if (match !== null) out.push({ item, match, index });
  });
  out.sort((a, b) => b.match.score - a.match.score || a.index - b.index);
  return out.map(({ item, match }) => ({ item, match }));
}
