/**
 * Splash Arena's events: what a step produced for the outside world (sounds, music, scores, counters,
 * achievements, the result). The simulation stores them as integer quads in the state (sim.ts
 * `EV_*`), so snapshots carry them and the simulation stays integers-only; `drainSplash` turns them
 * into GameEvents.
 */

import type { CueId, GameEvent, GameResultEvent, HubCueId, KitCueId, MusicTrackId } from '../../engine/contracts/index.js';
import { SPLASH_ID } from './meta.js';
import { GRID_W, MAX_DUCKS, type SplashState } from './rules.js';
import { Ach, Cue, EV_ACHIEVEMENT, EV_CUE, EV_MUSIC, EV_RESULT, EV_SCORE, EV_STAT } from './sim.js';

const own = (name: string): CueId => `${SPLASH_ID}/${name}`;

/** The game's own cues. */
export const CUE = Object.freeze({
  count: own('count'),
  go: own('go'),
  drop: own('drop'),
  burst: own('burst'),
  chain: own('chain'),
  reed: own('reed'),
  pickup: own('pickup'),
  shield: own('shield'),
  kick: own('kick'),
  soak: own('soak'),
  tide: own('tide'),
  round: own('round'),
  match: own('match'),
  comeBack: own('return'),
});

/** The cue of each `Cue` number in sim.ts. Pause, resume and the card sounds are the hub's own. */
const CUE_BY_NUMBER: readonly CueId[] = Object.freeze(buildCueTable());

function buildCueTable(): CueId[] {
  const table: CueId[] = [];
  table[Cue.Count] = CUE.count;
  table[Cue.Go] = CUE.go;
  table[Cue.Drop] = CUE.drop;
  table[Cue.Burst] = CUE.burst;
  table[Cue.Chain] = CUE.chain;
  table[Cue.Reed] = CUE.reed;
  table[Cue.Pickup] = CUE.pickup;
  table[Cue.Shield] = CUE.shield;
  table[Cue.Kick] = CUE.kick;
  table[Cue.Soak] = CUE.soak;
  table[Cue.Tide] = CUE.tide;
  table[Cue.Round] = CUE.round;
  table[Cue.Match] = CUE.match;
  table[Cue.Return] = CUE.comeBack;
  table[Cue.Pause] = 'game.pause';
  table[Cue.Resume] = 'game.resume';
  table[Cue.Move] = 'nav.move';
  table[Cue.Select] = 'ui.confirm';
  return table;
}

/** Every cue the game may emit (for the audio engine to pre-render). */
export const CUES: readonly CueId[] = Object.freeze([...new Set(CUE_BY_NUMBER)]);

/** The kit sound each cue of the game's own stands in for until Splash Arena has its own patches. */
export const CUE_KIT_FALLBACK: Readonly<Record<string, KitCueId | HubCueId>> = Object.freeze({
  [CUE.count]: 'sfx.countdown',
  [CUE.go]: 'sfx.jump',
  [CUE.drop]: 'sfx.step',
  [CUE.burst]: 'sfx.explode',
  [CUE.chain]: 'sfx.explode',
  [CUE.reed]: 'sfx.hit',
  [CUE.pickup]: 'sfx.powerup',
  [CUE.shield]: 'sfx.land',
  [CUE.kick]: 'sfx.shoot',
  [CUE.soak]: 'sfx.hurt',
  [CUE.tide]: 'sfx.laser',
  [CUE.round]: 'sfx.coin',
  [CUE.match]: 'sfx.win',
  [CUE.comeBack]: 'sfx.jump',
});

export const MUSIC: MusicTrackId = 'bgm.party';

/** Counters, in the order of `Stat` in sim.ts. They count what the people at the keyboard did, not the bots. */
export const STAT_KEYS: readonly string[] = Object.freeze(['rounds', 'seeds', 'reeds', 'soaks', 'chains', 'pickups']);

/** Achievement ids, in the order of `Ach` in sim.ts (stored as `splash-arena/<id>`). */
export const ACHIEVEMENT_IDS: readonly string[] = Object.freeze(buildAchievementIds());

function buildAchievementIds(): string[] {
  const ids: string[] = [];
  ids[Ach.ChainReaction] = 'chain-reaction';
  ids[Ach.CleanSweep] = 'clean-sweep';
  ids[Ach.TideRider] = 'tide-rider';
  return ids;
}

/** Stereo position of column `x`: the left bank is -0.8, the right bank 0.8. */
function pan(x: number): number {
  const mid = (GRID_W - 1) / 2;
  return Math.max(-0.8, Math.min(0.8, ((x - mid) / mid) * 0.8));
}

/**
 * `GameEvents.drain`: the events of the last step, in order. Clears them from the state and changes
 * nothing else.
 */
export function drainSplash(state: SplashState): readonly GameEvent[] {
  const ev = state.ev;
  if (ev.length === 0) return [];
  const out: GameEvent[] = [];
  for (let k = 0; k + 3 < ev.length; k += 4) {
    const a = ev[k + 1]!;
    const b = ev[k + 2]!;
    const c = ev[k + 3]!;
    switch (ev[k]) {
      case EV_CUE: {
        const cue = CUE_BY_NUMBER[a];
        if (cue === undefined) break;
        // Positioned cues carry their column; a chain climbs a semitone a link.
        if (b > 0 && c > 0) out.push({ type: 'cue', cue, pan: pan(b), pitch: c });
        else if (b > 0) out.push({ type: 'cue', cue, pan: pan(b) });
        else out.push({ type: 'cue', cue });
        break;
      }
      case EV_MUSIC:
        out.push({ type: 'music', track: a === 0 ? null : MUSIC });
        break;
      case EV_SCORE:
        out.push({ type: 'score', player: a, score: b });
        break;
      case EV_STAT: {
        const key = STAT_KEYS[a];
        if (key !== undefined) out.push({ type: 'stat', key, delta: b });
        break;
      }
      case EV_ACHIEVEMENT: {
        const id = ACHIEVEMENT_IDS[a];
        if (id !== undefined) out.push({ type: 'achievement', id });
        break;
      }
      case EV_RESULT: {
        // Neutral: the same event on every peer. `winner` names the seat; the host turns that into
        // each player's own win or loss.
        const scores: number[] = [];
        let soaks = 0;
        for (let i = 0; i < MAX_DUCKS && i < state.ducksN; i++) {
          scores.push((b >> (4 * i)) & 15);
          soaks += (c >> (6 * i)) & 63;
        }
        const result: GameResultEvent = {
          type: 'result',
          outcome: 'win',
          winner: a,
          scores,
          stats: { rounds: state.round, ducks: state.ducksN, soaks, winnerSoaks: (c >> (6 * a)) & 63, bestChain: state.chainBest },
        };
        out.push(result);
        break;
      }
      default:
        break;
    }
  }
  ev.length = 0;
  return out;
}

/**
 * Base XP for a finished match: for taking part, for each round won, and for winning the match.
 * `player` is the local seat (the result itself is neutral).
 */
export function splashXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  const rounds = result.stats?.['rounds'] ?? 0;
  if (!(Number.isFinite(rounds) && rounds > 0)) return 0;
  const won = result.scores?.[player] ?? 0;
  const ducks = Math.max(2, Math.min(MAX_DUCKS, result.stats?.['ducks'] ?? 2));
  const winner = result.winner === player;
  return Math.floor(8 + Math.min(5, rounds) * 2 + Math.max(0, won) * 8 + (winner ? 20 + (ducks - 2) * 10 : 0));
}
