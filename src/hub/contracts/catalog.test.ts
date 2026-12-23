import { describe, expect, it } from 'vitest';
import { BORROWED_NAME_PATTERN } from './catalog.js';
import { hex, type AnyGameModule, type GameCatalogEntry, type GameMeta } from '../../engine/contracts/index.js';
import { classicHubEntry, DEFAULT_GAME_ACCENT, engineHubEntry, isVersus, shelfForKind, shelfGames, validateHubCatalog, type HubGameEntry, type HubGameInfo } from './catalog.js';

const META: GameMeta = {
  id: 'pond-dash',
  title: 'Pond Dash',
  tagline: 'Hop the lily pads.',
  kind: 'action',
  pacing: 'realtime',
  players: { min: 1, max: 2 },
  modes: ['solo', 'lan'],
  net: 'lockstep',
  simHz: 30,
  minTier: 'B',
  needsReleaseEvents: false,
  minCols: 40,
  minRows: 15,
  simAbi: 'pond-dash/1',
  saveVersion: 1,
};

const engine = (meta: GameMeta = META): GameCatalogEntry => ({ meta, load: async () => ({ meta }) as unknown as AnyGameModule });

const info = (over: Partial<HubGameInfo> = {}): HubGameInfo => ({
  id: 'reed-maze',
  title: 'Reed Maze',
  tagline: 'Find the way out.',
  description: 'A maze.',
  shelf: 'puzzle',
  pacing: 'turn-based',
  players: { min: 1, max: 1 },
  modes: ['solo'],
  vsProviders: false,
  controls: 'Arrows move',
  minTier: 'C',
  minCols: 40,
  minRows: 16,
  accent: hex('#336699'),
  icon: { g0: 'M' },
  ...over,
});

describe('hub catalog entries', () => {
  it('maps engine kinds to shelves', () => {
    expect(shelfForKind('arcade')).toBe('arcade');
    expect(shelfForKind('action')).toBe('action');
    expect(shelfForKind('word')).toBe('puzzle');
    expect(shelfForKind('party')).toBe('party');
    expect(shelfForKind('quick')).toBe('party');
    expect(shelfForKind('board')).toBe('board');
  });

  it('builds an engine entry from meta, with defaults', async () => {
    const e = engineHubEntry(engine(), { controls: 'Arrows hop' });
    expect(e.runtime.kind).toBe('engine');
    expect(e.preview).toBe('live');
    expect(e.info).toMatchObject({ id: 'pond-dash', shelf: 'action', description: 'Hop the lily pads.', accent: DEFAULT_GAME_ACCENT, icon: { g0: 'P' }, vsProviders: false });
    if (e.runtime.kind === 'engine') expect((await e.runtime.load()).meta.id).toBe('pond-dash');
    expect(isVersus(e.info)).toBe(true);
  });

  it('builds a classic entry with a title-card preview', () => {
    const e = classicHubEntry(info());
    expect(e.runtime).toEqual({ kind: 'classic', legacyId: 'reed-maze' });
    expect(e.preview).toBe('title');
    expect(isVersus(e.info)).toBe(false);
  });
});

describe('shelfGames', () => {
  const list: HubGameEntry[] = [
    classicHubEntry(info({ id: 'b-game', title: 'Beta', shelf: 'board', players: { min: 1, max: 2 }, modes: ['vs-ai'] })),
    classicHubEntry(info({ id: 'a-game', title: 'Alpha', shelf: 'puzzle' })),
    engineHubEntry(engine(), { controls: 'x' }),
  ];
  const ctx = { favorites: new Set(['a-game']), recent: ['pond-dash', 'gone-game', 'a-game'], continue: ['b-game'] };

  it('sorts category shelves by title and keeps user shelves in recency order', () => {
    expect(shelfGames(list, 'all', ctx).map((e) => e.info.id)).toEqual(['a-game', 'b-game', 'pond-dash']);
    expect(shelfGames(list, 'puzzle', ctx).map((e) => e.info.id)).toEqual(['a-game']);
    expect(shelfGames(list, 'recent', ctx).map((e) => e.info.id)).toEqual(['pond-dash', 'a-game']);
    expect(shelfGames(list, 'continue', ctx).map((e) => e.info.id)).toEqual(['b-game']);
    expect(shelfGames(list, 'favorites', ctx).map((e) => e.info.id)).toEqual(['a-game']);
    expect(shelfGames(list, 'versus', ctx).map((e) => e.info.id)).toEqual(['b-game', 'pond-dash']);
  });
});

describe('validateHubCatalog', () => {
  it('accepts a good catalog', () => {
    expect(validateHubCatalog([classicHubEntry(info()), engineHubEntry(engine(), { controls: 'x' })], new Set(['reed-maze']))).toEqual([]);
  });

  it('reports ids, duplicates, sizes, icons, borrowed names and runtime mismatches', () => {
    const problems = validateHubCatalog(
      [
        classicHubEntry(info({ id: 'Bad Id' })),
        classicHubEntry(info()),
        classicHubEntry(info()),
        classicHubEntry(info({ id: 'x-1', minCols: 0, icon: { g0: '§' } })),
        classicHubEntry(info({ id: 'x-2', tagline: 'Like Tetris but wetter' })),
        { ...engineHubEntry(engine(), { controls: 'x' }), info: info({ id: 'other' }) },
        classicHubEntry(info({ id: 'x-3' }), 'missing'),
      ],
      new Set(['reed-maze', 'x-1', 'x-2', 'Bad Id']),
    );
    expect(problems.join('\n')).toMatch(/kebab-case/);
    expect(problems.join('\n')).toMatch(/duplicate id/);
    expect(problems.join('\n')).toMatch(/minimum size/);
    expect(problems.join('\n')).toMatch(/icon.g0/);
    expect(problems.join('\n')).toMatch(/names another game/);
    expect(problems.join('\n')).toMatch(/meta.id is "pond-dash"/);
    expect(problems.join('\n')).toMatch(/no legacy game "missing"/);
  });
});

describe('BORROWED_NAME_PATTERN (O12)', () => {
  it('catches names of existing games and leaves genre words alone', () => {
    for (const bad of ['Connect Four', 'connect-4 clone', 'TETRIS', 'Pac-Man', 'like Minesweeper', 'Bomberman arena', 'Duck Hunt', 'light cycles from Tron', 'Othello', 'Space Invaders']) {
      expect(BORROWED_NAME_PATTERN.test(bad), bad).toBe(true);
    }
    for (const ok of ['Snake', 'Chess', 'Sudoku', 'Four in a Row', 'Reversi', 'Block Drop', 'Bug Sweeper', 'electronic', 'Wake Riders', 'Hangman']) {
      expect(BORROWED_NAME_PATTERN.test(ok), ok).toBe(false);
    }
  });
});
