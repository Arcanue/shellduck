import { describe, expect, it } from 'vitest';

import { fitNews, tabPlaces } from './tab-bar.js';

describe('the tabs', () => {
  it('fit every window from 60 columns up, side by side', () => {
    for (let width = 60; width <= 240; width++) {
      const places = tabPlaces(width);
      expect(places).toHaveLength(7);
      places.forEach((p, i) => {
        const next = places[i + 1];
        // Neighbours may share the cell of air between them, never a letter.
        if (next !== undefined) expect(p.x + p.width - 1, `${width} ${p.label}`).toBeLessThanOrEqual(next.x);
        else expect(p.x + p.width, `${width}`).toBeLessThanOrEqual(width - 6);
      });
    }
  });
});

describe('what is going on, at the right', () => {
  const news = [
    { mark: '!', says: ['web-app needs you', 'needs you', '1'] },
    { mark: '>', says: ['Chess paused', 'Chess'] },
    { says: ['muted'] },
  ];
  const shown = (room: number): string => fitNews(news, room).map(({ news: n, text }) => `${n.mark ?? ''}${text === '' ? '' : ' '}${text}`.trim()).join('   ');

  it('says everything where there is room; short of it, all that is going on, the most important in full', () => {
    expect(shown(60)).toBe('! web-app needs you   > Chess paused   muted');
    expect(shown(40)).toBe('! web-app needs you   > Chess   muted');
    expect(shown(31)).toBe('! web-app needs you   >   muted');
    expect(shown(15)).toBe('! 1   >   muted');
    expect(shown(12)).toBe('! 1   >');
    expect(shown(3)).toBe('! 1');
    expect(shown(1)).toBe('!');
    expect(shown(0)).toBe('');
  });

  it('never takes more than its room', () => {
    for (let room = 0; room <= 80; room++) expect(shown(room).length).toBeLessThanOrEqual(room);
  });
});
