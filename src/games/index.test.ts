// The legacy game list (src/games/index.ts): what the classic games menu and `ducky play` show.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { BORROWED_NAME_PATTERN } from '../hub/contracts/catalog.js';
import { ENGINE_GAMES } from './catalog.js';
import { GAMES, MENU_GAMES, PORTED_IDS } from './index.js';

/** Engine games with no Ink version: each stream that adds one lists it here. */
const ENGINE_ONLY: ReadonlySet<string> = new Set(['bread-lobbers', 'puddleton-caper', 'quack-bluff', 'pond-push', 'splash-arena', 'beamcatcher']);

const text = (g: (typeof GAMES)[number]) => `${g.title}\n${g.tagline}\n${g.description}\n${g.controls}`;

describe('legacy GAMES text', () => {
  it('never names another game (D6, O12; CL-09)', () => {
    for (const g of GAMES) expect(BORROWED_NAME_PATTERN.exec(text(g))?.[0], g.id).toBeUndefined();
  });

  it('uses Shellduck wording for the renamed lines', () => {
    const byId = (id: string) => GAMES.find((g) => g.id === id)!;
    expect(byId('four-in-a-row').tagline).toContain('line up four');
    expect(byId('merge-up').tagline).toContain('climb the tile ladder');
    expect(text(byId('block-drop'))).not.toMatch(/tetris/i);
  });

  it('calls the local opponent "the bot", never Claude, in every game the classic menu shows (DEC-5; CL-02)', () => {
    for (const g of MENU_GAMES) expect(text(g), g.id).not.toMatch(/claude/i);
  });

  // The games the menu hides are still reachable (`ducky classic tic-tac-toe`, an old hook): the
  // old Tic-Tac-Toe said 'Claude' in its description and on screen whoever the opponent was.
  it('names Claude in no legacy game text at all, the ported ones included (CL-02)', () => {
    for (const g of GAMES) expect(text(g), g.id).not.toMatch(/claude/i);
  });
});

/**
 * The text a source file can put on screen: its string literals, the fixed parts of its template
 * literals and its JSX text, with the line each starts on. Comments and code are left out, so an
 * identifier such as `CLAUDE` (the opponent's seat) is not text.
 */
function screenText(src: string): Array<{ text: string; line: number }> {
  const out: Array<{ text: string; line: number }> = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let buf = '';
  const push = (start: number): void => {
    if (buf) out.push({ text: buf, line: start });
    buf = '';
  };
  const quoted = (q: string): void => {
    const start = line;
    i++;
    while (i < n && src[i] !== q) {
      if (src[i] === '\\') {
        buf += src[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (src[i] === '\n') line++;
      buf += src[i++];
    }
    i++;
    push(start);
  };
  const template = (): void => {
    let start = line;
    i++;
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') {
        buf += src[i + 1] ?? '';
        i += 2;
      } else if (src[i] === '$' && src[i + 1] === '{') {
        push(start);
        i += 2;
        code(true);
        start = line;
      } else {
        if (src[i] === '\n') line++;
        buf += src[i++];
      }
    }
    i++;
    push(start);
  };
  const code = (inTemplate: boolean): void => {
    let depth = 0;
    while (i < n) {
      const c = src[i]!;
      if (c === '\n') {
        line++;
        i++;
      } else if (c === '/' && src[i + 1] === '/') {
        while (i < n && src[i] !== '\n') i++;
      } else if (c === '/' && src[i + 1] === '*') {
        i += 2;
        while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
          if (src[i] === '\n') line++;
          i++;
        }
        i += 2;
      } else if (c === "'" || c === '"') {
        quoted(c);
      } else if (c === '`') {
        template();
      } else if (c === '{') {
        depth++;
        i++;
      } else if (c === '}') {
        i++;
        if (inTemplate && depth === 0) return;
        depth--;
      } else {
        // JSX text: letters between a tag's `>` and the next `<` or `{`.
        const jsx = c === '>' ? /^>([^<>{}`'"\n]*[A-Za-z][^<>{}`'"\n]*)(?=[<{])/.exec(src.slice(i, i + 400)) : null;
        if (jsx) {
          out.push({ text: jsx[1]!, line });
          i += jsx[0].length;
        } else {
          i++;
        }
      }
    }
  };
  code(false);
  return out;
}

function sourcesUnder(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourcesUnder(path, acc);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) acc.push(path);
  }
  return acc;
}

describe('the opponent\'s name in the legacy games\' own text (DEC-5; CL-02)', () => {
  const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
  /** The name as prose writes it. Lower-case `claude` is the seat's internal id, never drawn. */
  const NAMED = /\b(Claude|CLAUDE)\b/;
  /**
   * Where the name is right: the labelled real-model opt-in ("Real Claude", hidden in the hub),
   * and the two prompts that tell the real model which side it plays.
   */
  const ALLOWED = [/real claude/i, /^, Claude $/, /O = you \(Claude\)/];
  const hardCoded = (dir: string): string[] =>
    sourcesUnder(join(SRC, dir)).flatMap((file) =>
      screenText(readFileSync(file, 'utf8'))
        .filter((t) => NAMED.test(t.text) && !ALLOWED.some((ok) => ok.test(t.text)))
        .map((t) => `${relative(SRC, file)}:${t.line}: ${t.text.trim().slice(0, 80)}`),
    );

  it('reads strings, template text and JSX text, and skips comments and identifiers', () => {
    const found = screenText(
      [
        "const CLAUDE = 'O'; // Claude plays O",
        '/* CLAUDE in a comment */',
        'const a = `${spin} CLAUDE IS THINKING${dots}`;',
        'const b = <Text bold>Claude wins</Text>;',
        "const c = turn === 'claude' ? CLAUDE : HUMAN;",
      ].join('\n'),
    );
    expect(found.filter((t) => NAMED.test(t.text))).toEqual([
      { text: ' CLAUDE IS THINKING', line: 3 },
      { text: 'Claude wins', line: 4 },
    ]);
  });

  // The classic Tic-Tac-Toe's turn banner read 'CLAUDE IS THINKING' for the built-in bot: a fixed
  // word in a template, on screen for under a second, which the screen checks of the idle board
  // never saw. Every game takes the name from opponentName() instead.
  it('is never a fixed "Claude": each game asks opponentName()', () => {
    expect(hardCoded('games')).toEqual([]);
  });

  it('is fixed nowhere in the shared legacy widgets either, outside the real-model card', () => {
    expect(hardCoded('ui')).toEqual([]);
  });
});

describe('the classic games menu (DEC-16)', () => {
  it('lists only games that are not on the engine yet', () => {
    const engineIds = ENGINE_GAMES.map((g) => g.meta.id);
    expect([...PORTED_IDS].sort()).toEqual([...engineIds].sort());
    for (const id of engineIds) expect(MENU_GAMES.map((g) => g.id)).not.toContain(id);
    expect(MENU_GAMES.length).toBe(GAMES.filter((g) => !engineIds.includes(g.id)).length);
    // Every classic game has an engine port now, so the legacy menu is empty.
    expect(MENU_GAMES).toEqual([]);
  });

  it('keeps every legacy game reachable by id (the hub\'s `ducky classic` and old hooks use them)', () => {
    // The 0.2 Ink games. This set never grows: every new game is written for the engine only and has no
    // Ink version, so a stream that adds a game does not edit this test (CR-09).
    const LEGACY_IDS = ['snake', 'token-muncher', 'byte-runner', 'block-drop', 'cloud-hopper', 'chess', 'four-in-a-row', 'tic-tac-toe', 'sudoku', 'merge-up', 'bug-sweeper', 'rps', 'hangman'];
    for (const id of LEGACY_IDS) expect(GAMES.some((g) => g.id === id), id).toBe(true);
    // A port keeps its Ink version reachable; an engine-only game has none to keep.
    for (const id of PORTED_IDS) if (LEGACY_IDS.includes(id)) expect(GAMES.some((g) => g.id === id), id).toBe(true);
  });
});
