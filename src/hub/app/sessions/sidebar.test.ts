import { afterEach, describe, expect, it, vi } from 'vitest';

import { HUB_ACTIONS } from '../../contracts/index.js';
import { playViewLayout } from '../layout.js';
import { DEMO_SESSIONS, type FakeSessionSpec } from '../testing/fakes.js';
import { renderShell, type RenderedShell } from '../testing/render-shell.js';
import { panelPitch, SIDEBAR_AGE_TICK_MS } from './sidebar.js';

let open: RenderedShell[] = [];
function shell(...args: Parameters<typeof renderShell>): RenderedShell {
  const s = renderShell(...args);
  open.push(s);
  return s;
}
afterEach(() => {
  for (const s of open) s.done();
  open = [];
  vi.useRealTimers();
});

/** The panel's cells of each row. */
function panel(s: RenderedShell, size: { readonly width: number; readonly height: number } = { width: 120, height: 36 }): string[] {
  const r = playViewLayout(size, 'panel').sidebar!;
  return s.lines().map((l) => [...l].slice(r.x, r.x + r.width).join('').trimEnd());
}
const GONE: FakeSessionSpec = { agent: 'codex', id: 's-gone', state: 'gone', ago: 30, cwd: '/Users/pip/code/finished-thing', title: 'Bye' };

describe('the play sidebar', () => {
  it('is every session in two lines, its project and its state in words, and nothing else', () => {
    const s = shell('play-panel', { width: 120, height: 36 });
    expect(panel(s).filter((l) => l !== '').map((l) => l.trim())).toEqual(['▲ web-app', 'needs you', '◆ ducky-games', 'done', '● infra', 'working 31 s', '● api-server', 'working 4 min', '○ notes', 'idle 2 h']);
  });

  it('packs the rows when they do not all fit, and counts what is left out', () => {
    expect(panelPitch(24, 5)).toBe(3);
    expect(panelPitch(24, 10)).toBe(2);
    expect(panelPitch(24, 20)).toBe(1);
    const many = (n: number): FakeSessionSpec[] => Array.from({ length: n }, (_, i) => ({ agent: 'claude', id: `s-${i}`, state: 'working', ago: i, cwd: `/w/project-${i}` }));
    for (const n of [5, 10, 20, 40]) {
      const s = shell('play-panel', { width: 80, height: 24, services: { sessions: many(n) } });
      const rows = panel(s, { width: 80, height: 24 });
      const named = rows.filter((l) => l.includes('project-')).length;
      const more = /\+(\d+) more/.exec(rows.join('\n'))?.[1];
      expect(named + Number(more ?? 0), `${n} sessions`).toBe(n);
      s.done();
    }
    // The strip too.
    const strip = shell('play', { width: 80, height: 24, services: { sessions: many(40) } });
    expect(strip.text()).toMatch(/\+19$/m);
  });

  it('with nobody there it is the strip; opened with F2 it says so', () => {
    const s = shell('play-panel', { width: 120, height: 36, services: { sessions: [] } });
    expect(s.text()).not.toContain('No sessions');
    s.ui.root.fire(HUB_ACTIONS.sidebar);
    s.ui.paint();
    expect(panel(s).filter((l) => l !== '').map((l) => l.trim())).toEqual(['No sessions']);
  });
});

describe('play sidebar rows (SE-10)', () => {
  it('keeps the glyph and a space before a long project name at 80×24', () => {
    const long: FakeSessionSpec = { agent: 'claude', id: 's-long', state: 'needs-input', ago: 70, cwd: '/Users/pip/code/project-number-forty-two-with-a-long-name', title: 'Asks' };
    const s = shell('play-panel', { width: 80, height: 24, services: { sessions: [long] } });
    const row = panel(s, { width: 80, height: 24 }).find((l) => l.includes('project-num'))!;
    expect(row).toMatch(/^ {2}▲ project-num.*…$/);
  });

  it('ticks the ages coarsely while shown', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = shell('play-panel', { width: 120, height: 36 });
    const age = (): string => panel(s)[panel(s).findIndex((l) => l.includes('infra')) + 1]!.trim();
    expect(age()).toBe('working 31 s');
    s.services.clock.advance(60_000);
    // Not before the coarse tick...
    vi.advanceTimersByTime(SIDEBAR_AGE_TICK_MS - 1_000);
    expect(age()).toBe('working 31 s');
    // ...then the new age shows without any other change.
    vi.advanceTimersByTime(1_100);
    expect(age()).toBe('working 1 min');
  });
});

describe('play sidebar: gone sessions and visibility (SE-05, SE-04)', () => {
  it('lists a gone session last and says it ended; a click says so too, no pause, no jump', () => {
    const s = shell('play-panel', { width: 120, height: 36, services: { sessions: [GONE, ...DEMO_SESSIONS] } });
    const toasts: string[] = [];
    s.services.bus.onNotice((n) => void (n.type === 'toast' && toasts.push(n.toast.text)));
    const rows = panel(s);
    const goneAt = rows.findIndex((l) => l.includes('finished-thing'));
    const notesAt = rows.findIndex((l) => l.includes('notes'));
    expect(goneAt).toBeGreaterThan(notesAt);
    expect(rows[goneAt + 1]!.trim()).toBe('ended');
    const at = s.find('finished-thing')!;
    s.ui.click(at.x + 1, at.y);
    expect(s.sent('session.jump')).toEqual([]);
    expect(s.sent('game.pause')).toEqual([]);
    expect(toasts).toEqual(['Codex in finished-thing has ended; there is no window to switch to.']);
  });

  it('holds "sessions on screen" while shown (panel or strip), not while hidden', () => {
    const s = shell('play-panel', { width: 120, height: 36 });
    expect(s.services.registry.visible).toBe(true);
    s.ui.root.fire(HUB_ACTIONS.sidebar);
    s.ui.paint();
    expect(s.services.registry.visible).toBe(false);
    const hidden = shell('play-hidden', { width: 120, height: 36 });
    expect(hidden.services.registry.visible).toBe(false);
    const strip = shell('play', { width: 120, height: 36 });
    expect(strip.services.registry.visible).toBe(true);
  });
});
