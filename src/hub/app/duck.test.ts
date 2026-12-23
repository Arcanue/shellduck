import { describe, expect, it } from 'vitest';

import { memoryDuckPort } from './duck.js';

describe('the duck of a shell without a progress store', () => {
  it('renames, re-breeds and flips Zen for real, and tells its listeners', () => {
    const port = memoryDuckPort({ name: 'Pip', level: 7, stage: 'Fledgling', xp: 640, xpToNext: 860 });
    let changes = 0;
    const off = port.subscribe(() => changes++);
    expect(port.view()).toMatchObject({ hatched: true, stageId: 'fledgling', next: { level: 8, xpLeft: 220 }, games: {} });
    expect(port.rename('  Sir   Quacks-a-Lot the Third ')).toBe(true);
    expect(port.view().name).toBe('Sir Quacks-a-Lot');
    expect(port.rename('   ')).toBe(false);
    port.setBreed('pekin');
    port.setBreed('pekin');
    port.setBreed('no-such-breed');
    expect(port.view()).toMatchObject({ breed: 'pekin', breedLabel: 'Pekin' });
    port.setZen(true);
    port.setZen(true);
    expect(port.view().zen).toBe(true);
    expect(port.hatch('Bo', 'call')).toBe(false);
    expect(changes).toBe(3);
    off();
    port.setZen(false);
    expect(changes).toBe(3);
    // An egg hatches into a duckling of the chosen breed.
    const egg = memoryDuckPort({ name: 'Egg', level: 1, stage: 'Egg', xp: 0, xpToNext: 60, hatched: false });
    expect(egg.view().stageId).toBe('egg');
    expect(egg.rename('Bo')).toBe(false);
    expect(egg.hatch('', 'pekin')).toBe(false);
    expect(egg.hatch('Bo', 'pekin')).toBe(true);
    expect(egg.view()).toMatchObject({ hatched: true, name: 'Bo', breed: 'pekin', stageId: 'duckling', stage: 'Duckling' });
  });
});
