// Gates G2 and G3, headless: the four fighters over a round robin at each bot level, the levels
// against each other, the pinned golden replays, a 10,000-frame sync self-test (save, load, step,
// hash with one byte per player per frame), and a scan of the simulation sources for floats and
// clocks. The rules' table tests are run by fighter-units.mts.
//
// Balance bands (measured, finish pass): at 50 rounds per ordered pair (100 matches per pairing,
// about 2 s per level) every fighter's share is 38-65% at every level and no pairing is worse than
// 80/20; at Hard, the level closest to good play, shares are 40-60% and no pairing is worse than
// 70/30. Easy and Normal bots have habits (Normal Quill out-zones Normal Mandy about 7 to 3), so
// their bands are wider. Fewer rounds than 50 are noise: 40 matches per pairing swing by 8 points.
//
//   npx tsx scripts/gate/fighter-sim.mts [roundsPerPairing=50]   -> $SUDOCADE_GATE_OUT/fighter-sim.json
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, log, writeResult } from './lib.mts';
import { botButtons } from '../../src/games/beak-brawl/bot.ts';
import { FIGHT_BYTES, hashFight, loadFight, saveFight } from '../../src/games/beak-brawl/codec.ts';
import { FIGHTERS } from '../../src/games/beak-brawl/fighters.ts';
import { checkGolden } from '../../src/games/beak-brawl/golden.ts';
import { fightOver, stepFight } from '../../src/games/beak-brawl/sim.ts';
import { newFight } from '../../src/games/beak-brawl/state.ts';
import { formatWinTable, levelDuel, roundRobin } from '../../src/games/beak-brawl/tournament.ts';

const rounds = Number(process.argv[2] ?? 50);
const out: any = { fighters: FIGHTERS.map((f) => f.name) };

// G2: nobody dominated, nobody useless, at each level.
out.roundRobin = [];
for (const level of [0, 1, 2]) {
  const t = roundRobin(level, rounds, 4242 + level);
  const min = Math.min(...t.share);
  const max = Math.max(...t.share);
  let worstPairing = 0;
  for (let a = 0; a < t.wins.length; a++) {
    for (let b = 0; b < t.wins.length; b++) {
      const decided = t.wins[a]![b]! + t.wins[b]![a]!;
      if (a !== b && decided > 0) worstPairing = Math.max(worstPairing, Math.round((t.wins[a]![b]! * 100) / decided));
    }
  }
  const band = level === 2 ? { min: 40, max: 60, pairing: 70 } : { min: 38, max: 65, pairing: 80 };
  out.roundRobin.push({ level, share: t.share, worstPairing, band, table: formatWinTable(t), ok: min >= band.min && max <= band.max && worstPairing <= band.pairing });
  log('level', level, 'share', t.share.join(' '), 'worst pairing', worstPairing);
}
out.levelDuel = {
  hardOverNormal: levelDuel(2, 1, 4, 99),
  normalOverEasy: levelDuel(1, 0, 4, 99),
};
out.levelDuel.ok = out.levelDuel.hardOverNormal.high > out.levelDuel.hardOverNormal.low && out.levelDuel.normalOverEasy.high > out.levelDuel.normalOverEasy.low;

// G3: golden replays.
out.golden = checkGolden();

// G3: sync self-test: every frame saved, restored into a twin and stepped there; hashes equal.
let frames = 0;
let fights = 0;
let mismatches = 0;
let saveLength = true;
while (frames < 10_000) {
  const f = newFight({ seed: 100 + fights, stage: fights & 1, fighters: [fights % 4, (fights * 3 + 1) % 4], levels: [fights % 3, 2] });
  fights++;
  while (!fightOver(f) && frames < 10_000) {
    const b0 = botButtons(f, 0) & 0xff;
    const b1 = botButtons(f, 1) & 0xff;
    const bytes = saveFight(f);
    if (bytes.length !== FIGHT_BYTES) saveLength = false;
    const twin = loadFight(bytes);
    if (hashFight(twin) !== hashFight(f)) mismatches++;
    stepFight(f, b0, b1);
    stepFight(twin, b0, b1);
    if (hashFight(twin) !== hashFight(f)) mismatches++;
    frames++;
  }
}
out.sync = { frames, fights, mismatches, saveLengthFixed: saveLength, inputBytesPerPlayerPerFrame: 1 };

// G3: no float, no clock in the simulation sources.
const SIM_FILES = ['sim.ts', 'codec.ts', 'state.ts', 'data.ts', 'fighters.ts', 'bot.ts'];
const bad: string[] = [];
for (const name of SIM_FILES) {
  const text = readFileSync(join(REPO, 'src/games/beak-brawl', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, "''");
  for (const [re, what] of [[/Date\.now|performance\.now|new Date|setTimeout|setInterval/, 'a clock'], [/Math\.random/, 'Math.random'], [/Math\.(sqrt|sin|cos|pow|atan2|hypot|fround)\b/, 'float maths'], [/\d\.\d/, 'a float literal']] as const) {
    if (re.test(text)) bad.push(`${name}: ${what}`);
  }
}
out.noFloatNoClock = { files: SIM_FILES, problems: bad };

out.ok = out.roundRobin.every((r: any) => r.ok) && out.levelDuel.ok && out.golden.length === 0 && mismatches === 0 && saveLength && bad.length === 0;
writeResult('fighter-sim.json', out);
console.log(out.roundRobin.map((r: any) => `level ${r.level}\n${r.table}`).join('\n'));
process.exit(out.ok ? 0 : 1);
