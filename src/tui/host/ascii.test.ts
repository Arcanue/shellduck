import { describe, expect, it } from 'vitest';

import { Box, Input, Text, h } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';
import { foldAscii, foldAsciiFixed, foldCluster, isAsciiText } from './ascii.js';

const split = (s: string): string[] => [...new Intl.Segmenter().segment(s)].map((x) => x.segment);

describe('tier-0 ASCII folding (SH-19)', () => {
  it('spells common punctuation, arrows and symbols in ASCII', () => {
    expect(foldAscii('solo · vs — 3…', split)).toBe('solo . vs - 3...');
    expect(foldAscii('↑↓ Move  ←→ Shelf', split)).toBe('^v Move  <--> Shelf');
    expect(foldAscii('“Hi” it’s ✓ ✕ ★', split)).toBe('"Hi" it\'s + x *');
    expect(foldAscii('café naïve ﬁle ①', split)).toBe('cafe naive file 1');
    expect(foldCluster('╭')).toBe('+');
    expect(foldCluster('─')).toBe('-');
    expect(foldCluster('│')).toBe('|');
    expect(foldCluster('█')).toBe('#');
    expect(foldCluster('⣿')).toBe('.');
    expect(foldCluster('🦆')).toBe('?');
    expect(isAsciiText(foldAscii('漢字 🦆 ñ ü ß', split))).toBe(true);
  });

  it('keeps every character’s cells for text fields (the cursor counts the real value)', () => {
    const width = (g: string): number => (g === '🦆' || g === '漢' ? 2 : 1);
    expect(foldAsciiFixed('a…b🦆漢', split, width)).toBe('a.b????');
    expect(foldAsciiFixed('a→b', split, width)).toBe('a-b');
  });

  it('paints text, box titles, inputs and slot placeholders in ASCII at tier 0, and leaves tier 1 alone', () => {
    const tree = h(
      Box,
      { border: 'rounded', title: 'Keys · Games', width: 30, height: 4 },
      h(Text, null, 'solo · vs …'),
      h(Input, { value: '', placeholder: 'Search… →', onChange: () => undefined, width: 12 }),
    );
    const zero = renderUi(tree, { width: 30, height: 4, tier: 0 });
    for (const line of zero.lines()) expect(isAsciiText(line), line).toBe(true);
    expect(zero.text()).toContain('Keys . Games');
    expect(zero.text()).toContain('solo . vs ...');
    expect(zero.text()).toContain('Search. -');
    const one = renderUi(tree, { width: 30, height: 4, tier: 1 });
    expect(one.text()).toContain('Keys · Games');
    expect(one.text()).toContain('solo · vs …');
  });
});
