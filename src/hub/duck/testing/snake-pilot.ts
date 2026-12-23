/**
 * Plays the real Snake to a score from the keyboard alone, for the whole-hub pty scenarios
 * (duck.harness.test.ts): it reads the garden off the screen, as a player does, and steers with the
 * arrow keys until the snake has eaten an apple; the snake then runs on into the hedge and the run
 * ends with a score. No save is touched and the game is told nothing but keys.
 *
 * A pty on a shared machine cannot promise that a key lands within one move of the snake (145 ms),
 * so the pilot does not need it to:
 * - It reads the screen without colour (`NO_COLOR`), where the garden is plain glyphs: `@` the
 *   head, `o` the body, `.` the tail, `*` the apple (surface-render-garden.ts).
 * - Every command is two turns sent together, up or down and then left or right. The game queues
 *   two turns (logic.ts MAX_QUEUE) and takes one per move, so the snake changes row by exactly one
 *   and runs on along the new row, whenever the keys land. Only how far it has run along the old
 *   row by then is open, and the plan leaves room for that: it turns onto the apple's row when the
 *   apple will be ahead either way (behind the head as it runs, so that it turns back over it, or
 *   several cells in front), and it keeps away from the hedge while it closes in.
 * - After the apple the snake needs no key at all to end the run.
 *
 * `planTurns` and `createPilot` are pure; snake-pilot.test.ts runs them against the real game and
 * its renderer: every seed tried reaches its apple with keys up to a third of a second late. A
 * longer stall can still put the snake into the hedge first; `pilotSnake` then plays the next run.
 */

/** The garden's size in cells (module-state.ts WORLD_W × WORLD_H). */
export const GARDEN_W = 28;
export const GARDEN_H = 18;

export type Dir = 'up' | 'down' | 'left' | 'right';

export interface Cell {
  readonly x: number;
  readonly y: number;
}

/** What the screen shows of a run. */
export interface Garden {
  /** The score in the hedge's top edge (0 while it shows none). */
  readonly score: number;
  /** A card (READY?, PAUSED, GAME OVER) lies over the garden: what is under it cannot be read. */
  readonly card: boolean;
  readonly head: Cell | undefined;
  /** Where the snake is heading: from the body cell behind the head. */
  readonly dir: Dir | undefined;
  readonly apple: Cell | undefined;
}

const STEP: Readonly<Record<Dir, Cell>> = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };

/**
 * Finds the hedge: the one box on the screen whose inside is 28 × 18 garden cells, each a whole
 * number of columns and rows (2 × 1 in the hub at 120 × 40).
 */
function findHedge(lines: readonly string[]): { readonly top: number; readonly left: number; readonly right: number; readonly bottom: number; readonly cw: number; readonly ch: number } | undefined {
  for (const [top, row] of lines.entries()) {
    for (const m of row.matchAll(/╭[^╭╮]*╮/g)) {
      const left = m.index;
      const right = left + m[0].length - 1;
      const cw = (right - left - 1) / GARDEN_W;
      if (!Number.isInteger(cw) || cw < 1) continue;
      const bottom = lines.findIndex((l, y) => y > top && l[left] === '╰' && l[right] === '╯');
      const ch = (bottom - top - 1) / GARDEN_H;
      if (bottom > top && Number.isInteger(ch) && ch >= 1) return { top, left, right, bottom, cw, ch };
    }
  }
  return undefined;
}

/**
 * Reads the garden from the rows of a screen without colour, or undefined when Snake is not on it.
 * The score is a number in the hedge's top edge (0 while it shows none).
 */
export function readGarden(lines: readonly string[]): Garden | undefined {
  const hedge = findHedge(lines);
  if (hedge === undefined) return undefined;
  const { top, left, right, bottom, cw, ch } = hedge;
  // The number no word stands before: "SNAKE  10 · Lv 1 · len 4 · best 30", or " Level 1 ─ 10 ─ Best 30 ".
  const score = Number(/\d+/.exec(lines[top]!.slice(left, right).replace(/\b(?:level|lv|len|best|golden) \d+/gi, ''))?.[0] ?? 0);
  let card = false;
  for (let y = top + 1; y < bottom && !card; y++) card = /[╭╮╰╯]/.test((lines[y] ?? '').slice(left + 1, right));
  const glyph = (x: number, y: number): string => (x < 0 || y < 0 || x >= GARDEN_W || y >= GARDEN_H ? ' ' : ((lines[top + 1 + y * ch] ?? '')[left + 1 + x * cw] ?? ' '));
  const find = (ch0: string): Cell[] => {
    const out: Cell[] = [];
    for (let y = 0; y < GARDEN_H; y++) for (let x = 0; x < GARDEN_W; x++) if (glyph(x, y) === ch0) out.push({ x, y });
    return out;
  };
  if (card) return { score, card, head: undefined, dir: undefined, apple: undefined };
  const heads = find('@');
  const apples = find('*');
  const head = heads.length === 1 ? heads[0] : undefined;
  let dir: Dir | undefined;
  if (head !== undefined) {
    // The cell the head came from: the one body cell next to it (the tail, for a snake of two).
    for (const mark of ['o', '.']) {
      const from = (Object.keys(STEP) as Dir[]).filter((d) => glyph(head.x - STEP[d].x, head.y - STEP[d].y) === mark);
      if (from.length === 1) dir = from[0];
      if (from.length > 0) break;
    }
  }
  return { score, card, head, dir, apple: apples.length === 1 ? apples[0] : undefined };
}

/** Columns the apple must be in front by for "turn onto its row and run on" to hold when keys land late. */
const SAFE_AHEAD = 4;
/** Cells past the apple's column that running by it first needs. */
const PASS_ROOM = 4;
/** Cells kept between the head and the hedge it runs towards, beside two for every row still to go. */
const HEDGE_MARGIN = 3;

/**
 * The turns to send now, together, for a snake at `head` heading `dir` with the apple at `apple`:
 * none (it runs on), or up/down and then left/right (one row over, then along it).
 */
export function planTurns(head: Cell, dir: Dir, apple: Cell): readonly Dir[] {
  // Heading up or down when a command is planned means the last one was cut short: level out towards the side with more room.
  if (dir === 'up' || dir === 'down') return [head.x >= GARDEN_W / 2 ? 'left' : 'right'];
  const fwd = dir === 'right' ? 1 : -1;
  const back: Dir = dir === 'right' ? 'left' : 'right';
  /** How far in front of the head the apple's column is (0 or less: level with it or behind). */
  const ahead = (apple.x - head.x) * fwd;
  const room = dir === 'right' ? GARDEN_W - 1 - head.x : head.x;
  const roomBack = GARDEN_W - 1 - room;
  const dy = apple.y - head.y;
  const toward: Dir = dy < 0 ? 'up' : 'down';
  if (dy === 0) {
    // On its row: in front, it is eaten on the way to the hedge. Behind: off the row and round.
    if (ahead > 0) return [];
    return [head.y >= GARDEN_H / 2 ? 'up' : 'down', back];
  }
  if (Math.abs(dy) === 1) {
    // Level with it or past it: onto its row and back over it, wherever the keys land.
    if (ahead <= 0) return [toward, back];
    if (ahead >= SAFE_AHEAD) return [toward, dir];
    // A little in front: run past it first when there is room for that, else turn now.
    return room - ahead >= PASS_ROOM ? [] : [toward, dir];
  }
  // Two rows or more away: one row closer, and along it away from the apple's column while the
  // hedge on that side is far enough (the apple stays behind, which is the sure way in).
  const need = HEDGE_MARGIN + 2 * (Math.abs(dy) - 1);
  if (ahead <= 0) return [toward, room >= need ? dir : back];
  return [toward, roomBack >= need ? back : dir];
}

/** How long a command may stay unanswered before the pilot plans again. */
export const PILOT_PATIENCE_MS = 1500;

/** The pilot of one run: what to press for each look at the screen. */
export interface Pilot {
  /** The turns to send now (none: wait), for the garden as it looks at `nowMs`. */
  decide(garden: Garden, nowMs: number): readonly Dir[];
}

/**
 * A pilot. It sends nothing while its last command is still on its way through the snake (the row
 * changed and the snake runs along it again), nothing under a card, and nothing once the snake has scored.
 */
export function createPilot(): Pilot {
  let pending: { readonly row: number | undefined; readonly dir: Dir; readonly until: number } | undefined;
  return {
    decide(g, nowMs) {
      if (g.card || g.score > 0 || g.head === undefined || g.dir === undefined || g.apple === undefined) return [];
      if (pending !== undefined) {
        const done = g.dir === pending.dir && (pending.row === undefined || g.head.y === pending.row);
        if (!done && nowMs < pending.until) return [];
        pending = undefined;
      }
      const turns = planTurns(g.head, g.dir, g.apple);
      if (turns.length > 0) pending = { row: turns.length === 2 ? g.head.y + STEP[turns[0]!].y : undefined, dir: turns[turns.length - 1]!, until: nowMs + PILOT_PATIENCE_MS };
      return turns;
    },
  };
}

/** What the pilot needs of a pty session (engine/testing/pty.ts `PtySession`). */
export interface PilotScreen {
  snapshot(): Promise<{ readonly lines: readonly string[]; readonly inSyncUpdate: boolean }>;
  /** Runs harness DSL commands. */
  run(dsl: string): Promise<void>;
}

/** How a piloted run went. */
export interface PilotedRun {
  /** The score the run ended with (above 0). */
  readonly score: number;
  /** Runs it took: 1, or more when a run ended on the hedge before its apple (the machine stalled) and was played again. */
  readonly runs: number;
  /** Turn keys sent in the run that scored. */
  readonly keys: number;
  /** The apple of that run lay straight ahead from the start: no turn was needed. */
  readonly straight: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Plays Snake from its READY? card to a GAME OVER with a score, by keys alone. The hub must run
 * without colour (`NO_COLOR=1`) and show Snake's ready card. A run that ends without a score (a
 * stall longer than the plan's margins) is played again from the game-over card, at most
 * `maxRuns` times in all; every one of them is a real, finished run the hub books.
 */
export async function pilotSnake(app: PilotScreen, options: { readonly maxRuns?: number; readonly timeoutMs?: number } = {}): Promise<PilotedRun> {
  const maxRuns = options.maxRuns ?? 3;
  const deadline = Date.now() + (options.timeoutMs ?? 90_000);
  const screen = async (): Promise<readonly string[] | undefined> => {
    const s = await app.snapshot();
    return s.inSyncUpdate ? undefined : s.lines;
  };
  for (let run = 1; run <= maxRuns; run++) {
    // Any arrow starts the run; right is the way the snake already faces.
    await app.run('key "right"');
    const pilot = createPilot();
    let score: number | undefined;
    let keys = 0;
    let straight: boolean | undefined;
    while (score === undefined) {
      if (Date.now() > deadline) throw new Error(`pilotSnake: no game over after ${options.timeoutMs ?? 90_000} ms (run ${run})`);
      const lines = await screen();
      if (lines === undefined) {
        await sleep(5);
        continue;
      }
      const g = readGarden(lines);
      // The card comes up a moment after the crash. (The score is read from the edge: a card may count up to it.)
      if (g !== undefined && lines.some((l) => l.includes('GAME OVER'))) {
        score = g.score;
        break;
      }
      if (g !== undefined) {
        if (straight === undefined && !g.card && g.head !== undefined && g.apple !== undefined && g.dir === 'right') straight = g.apple.y === g.head.y && g.apple.x > g.head.x;
        const turns = pilot.decide(g, Date.now());
        // Both presses go out back to back, so the game has the two turns before its next move.
        if (turns.length > 0) await app.run([...turns.map((t) => `press "${t}"`), ...turns.map((t) => `release "${t}"`)].join('; '));
        keys += turns.length;
      }
      await sleep(12);
    }
    if (score > 0) return { score, runs: run, keys, straight: straight === true };
    // The card takes "play again" a second after the crash (module-state.ts RETRY_DELAY).
    await sleep(1200);
    await app.run('key "enter"');
    for (let i = 0; i < 200; i++) {
      const lines = await screen();
      if (lines !== undefined && lines.some((l) => l.includes('READY?'))) break;
      await sleep(25);
    }
  }
  throw new Error(`pilotSnake: no run of ${maxRuns} reached an apple`);
}
