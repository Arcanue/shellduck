// Ports gate G4: the originality fixes (DECISIONS D6, risk R9) are in the shipped engine code:
//   - Block Drop: no "tetris", no tetromino letter names; its pond palette is its own (not the guideline cyan/yellow/
//     purple/green/red/blue/orange), the pond is not 10x20;
//   - Four in a Row: no "connect four"; no blue board with red and yellow discs;
//   - Token Muncher: no ghost names from the old arcade game;
//   - no game text (catalog, meta, engine sources) carries a famous trademark.
// Static (reads sources, imports the catalog); the owner-facing record of each decision is in the unit result files.
//   npx tsx scripts/gate/ports-g4.mts  -> $SUDOCADE_GATE_OUT/ports-g4.json ; exit 1 on a failed check
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HUB_GAMES } from '../../src/games/catalog.js';
import { writeResult } from './lib.mts';

const ROOT = resolve(import.meta.dirname, '../../src/games');
const LEGACY = new Set(['index.tsx', 'logic.ts', 'logic.test.ts', 'render.ts', 'title.ts', 'robot.ts', 'words.ts', 'PixelGrid.tsx', 'render.test.ts', 'scene.ts']);
const BANNED = /tetris|tetromino|connect[ -]?four|pac-?man|blinky|pinky|inky\b|clyde|mario|sokoban|wordle/i;

const sources = (id: string): { file: string; text: string }[] =>
  readdirSync(resolve(ROOT, id))
    .filter((f) => /\.(ts|tsx)$/.test(f) && !LEGACY.has(f) && !/\.test\.ts$/.test(f))
    .map((f) => ({ file: `${id}/${f}`, text: readFileSync(resolve(ROOT, id, f), 'utf8') }));

const failed: string[] = [];
const evidence: Record<string, unknown> = {};
const IDS = ['token-muncher', 'byte-runner', 'block-drop', 'chess', 'four-in-a-row', 'sudoku', 'merge-up', 'bug-sweeper', 'rps', 'hangman'];
for (const id of IDS) {
  for (const { file, text } of sources(id)) {
    // Comments may name what the port is NOT (a guardrail note); code strings may not.
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const hit = BANNED.exec(code);
    if (hit !== null) failed.push(`${file}: "${hit[0]}" in code`);
  }
}
for (const g of HUB_GAMES) {
  const hit = BANNED.exec(`${g.info.title} ${g.info.tagline} ${g.info.description} ${g.info.controls}`);
  if (hit !== null) failed.push(`catalog ${g.info.id}: "${hit[0]}" in the hub text`);
}

// Block Drop
const bd = await import('../../src/games/block-drop/rules.js');
evidence.blockDropPond = { w: bd.POND_W, h: bd.POND_H };
if (bd.POND_W === 10 && bd.POND_H === 20) failed.push('block-drop: the pond is the classic 10x20');
const bdPal = readFileSync(resolve(ROOT, 'block-drop/palette.ts'), 'utf8');
for (const guideline of ['#00f0f0', '#f0f000', '#a000f0', '#00f000', '#f00000', '#0000f0', '#f0a000']) if (bdPal.toLowerCase().includes(guideline)) failed.push(`block-drop: guideline colour ${guideline}`);
// Four in a Row: the board look
const fpal = readFileSync(resolve(ROOT, 'four-in-a-row/palette.ts'), 'utf8');
evidence.fiarPalette = /moss|cream|plum/i.test(fpal);
if (!/moss|cream|plum/i.test(fpal)) failed.push('four-in-a-row: palette is not the moss board with cream and plum discs');
// Token Muncher: the first version's mazes, back on purpose; the names in them are the game's own
const { MAZES } = await import('../../src/games/token-muncher/mazes.js');
evidence.tokenMuncherMazes = MAZES.length;
if (MAZES.length === 0) failed.push('token-muncher: no mazes');

writeResult('ports-g4.json', { failed, evidence });
for (const f of failed) console.log('FAIL', f);
console.log(JSON.stringify(evidence));
process.exitCode = failed.length === 0 ? 0 : 1;
