/**
 * The Tactics resolution table written out (TABLE.md next to this file), generated from rules.ts so
 * the two cannot drift: tactics.test.ts compares the file with `tableMarkdown()`.
 *
 * Regenerate: npx tsx -e "import('./src/games/beak-brawl/tactics/table.ts').then(m => process.stdout.write(m.tableMarkdown()))" > src/games/beak-brawl/tactics/TABLE.md
 */

import { FIGHTERS } from '../fighters.js';
import { BAND_COUNT, BAND_NAMES, BAR, OPTION_COUNT, OPTION_NAMES, REASONS, TILTS, actOf, resolveBeat } from './rules.js';

const SHORT = ['SL', 'SH', 'TH', 'BR', 'DG', 'SP', 'AD', 'RT'];
const BAND_SHORT = ['c', 'm', 'f'];

/** One cell: damage the row takes / the column takes, the range after, and the reason code. */
function cell(band: number, a: number, b: number, fa: number, fb: number, meter: number): string {
  const o = resolveBeat(band, a, b, [fa, fb], [meter, meter]);
  return `${o.damage[1]}/${o.damage[0]} ${BAND_SHORT[o.band]!}${o.why}`;
}

function matrix(fa: number, fb: number, band: number, meter: number): string[] {
  const lines = [`| ${FIGHTERS[fa]!.name} \\ ${FIGHTERS[fb]!.name} | ${SHORT.join(' | ')} |`, `|---|${SHORT.map(() => '---').join('|')}|`];
  for (let a = 0; a < OPTION_COUNT; a++) {
    const row: string[] = [];
    for (let b = 0; b < OPTION_COUNT; b++) row.push(cell(band, a, b, fa, fb, meter));
    lines.push(`| **${SHORT[a]!}** | ${row.join(' | ')} |`);
  }
  return lines;
}

function actsTable(fighter: number): string[] {
  const lines = ['| Option | close | mid | far |', '|---|---|---|---|'];
  for (let opt = 0; opt < OPTION_COUNT; opt++) {
    const cols: string[] = [];
    for (let band = 0; band < BAND_COUNT; band++) {
      const act = actOf(opt, fighter, band, 0);
      const reach = [0, 1, 2].filter((d) => (act.reach & (1 << d)) !== 0).map((d) => BAND_SHORT[d]).join('');
      const bits = [act.name];
      if (act.damage > 0) bits.push(`${act.damage} dmg`, `speed ${act.speed}`, `reach ${reach || '-'}`);
      if (act.travel !== 0) bits.push(`moves ${act.travel > 0 ? '+' : ''}${act.travel}`);
      if (act.armor > 0) bits.push(`armour ${act.armor}`);
      cols.push(bits.join(', '));
    }
    lines.push(`| ${OPTION_NAMES[opt]!} | ${cols.join(' | ')} |`);
  }
  return lines;
}

/** TABLE.md, from the code. */
export function tableMarkdown(): string {
  const out: string[] = [
    '# Beak Brawl Tactics: the resolution table',
    '',
    'Generated from `rules.ts` by `table.ts` (`tableMarkdown`); a test fails when this file and the code differ.',
    'How a beat resolves is described at the top of `rules.ts`.',
    '',
    '## Reading a cell',
    '',
    'Rows are the first fighter\'s pick, columns the second\'s. A cell is `damage dealt by the row / damage dealt by the column`,',
    'then the range after the beat (`c` close, `m` mid, `f` far) and the reason code:',
    '',
    ...REASONS.map((r, i) => `- ${i}: ${r}`),
    '',
    'Options: SL Strike-L, SH Strike-H, TH Throw, BR Brace, DG Dodge, SP Special, AD Advance, RT Retreat.',
    '',
    '## What each option is for each fighter',
    '',
    'Speed: higher lands first. Reach: the distances an attack connects at, after both fighters\' travel.',
    `With one bar (${BAR}) of Bread the Special becomes EX (1.5x damage, armour 2, costs a bar); with three, a Super (2.5x, costs three).`,
    '',
  ];
  for (let fi = 0; fi < TILTS.length; fi++) {
    const t = TILTS[fi]!;
    out.push(`### ${t.name} (${FIGHTERS[fi]!.archetype})`, '', `Takes ${t.guts}% damage. Throw ${t.throwDamage}; Dodge punish ${t.dodgePunish}; Advance moves ${t.advance}.`, '', ...actsTable(fi), '');
  }
  out.push('## The full table, every pair of fighters, no Bread', '');
  for (let fa = 0; fa < TILTS.length; fa++) {
    for (let fb = 0; fb < TILTS.length; fb++) {
      for (let band = 0; band < BAND_COUNT; band++) {
        out.push(`### ${TILTS[fa]!.name} vs ${TILTS[fb]!.name}, ${BAND_NAMES[band]!}`, '', ...matrix(fa, fb, band, 0), '');
      }
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}
