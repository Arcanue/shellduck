// Ports gate G5: each versus game (Four in a Row, Rock Paper Scissors, Chess, Hangman) plays against the
// local bot at three levels and exposes the agent seat interface. Headless (no terminal, no tokens):
//   1. a person-like seat 0 (inputs taken from candidates()) against the bot at easy, normal and hard: the match
//      progresses and, where a match is short, ends in a result;
//   2. a hard bot against an easy bot (what attract previews show) ends in a result;
//   3. candidates() + publicState() play a whole match with no bot at all (the seam a Claude or Codex seat uses):
//      every candidate has a unique id, label, finite score and an input the game accepts.
//   npx tsx scripts/gate/ports-g5.mts   -> $SUDOCADE_GATE_OUT/ports-g5.json ; exit 1 on a failed check
import { runSimulation } from '../../src/engine/game/sim.js';
import type { BotLevel, GameEvent, GameModule, SeatInfo } from '../../src/engine/contracts/index.js';
import { writeResult } from './lib.mts';

type Any = GameModule<any, any>;
const GAMES: { id: string; steps: number; result: boolean }[] = [
  { id: 'four-in-a-row', steps: 9000, result: true },
  { id: 'rps', steps: 9000, result: true },
  { id: 'hangman', steps: 9000, result: true },
  { id: 'chess', steps: 3000, result: false },
];
const LEVELS: BotLevel[] = ['easy', 'normal', 'hard'];

const bots = (a: BotLevel, b: BotLevel): SeatInfo[] => [
  { kind: 'bot', name: 'A', level: a },
  { kind: 'bot', name: 'B', level: b },
];
const results = (events: readonly { event: GameEvent }[]) => events.map((e) => e.event).filter((e): e is Extract<GameEvent, { type: 'result' }> => e.type === 'result');

const report: any[] = [];
for (const g of GAMES) {
  const game = ((await import(`../../src/games/${g.id}/engine.js`)) as { default: Any }).default;
  const r: any = { id: g.id, levels: {}, failed: [] as string[] };
  const fail = (m: string): void => { r.failed.push(m); };
  if (typeof game.bot !== 'function') fail('no bot()');
  if (typeof game.candidates !== 'function' || typeof game.publicState !== 'function') fail('no candidates()/publicState()');
  // A person-like seat 0 (driven by candidates, which also checks the inputs they carry) against the bot at each level.
  const person = (_frame: number, state: any): { player: number; input: unknown }[] => {
    const cands = game.candidates!(state, 0);
    if (cands.length === 0) return [];
    return [{ player: 0, input: cands[(_frame >> 3) % cands.length]!.input }];
  };
  for (const level of LEVELS) {
    const t = Date.now();
    const sim = runSimulation({ game, seed: 7, steps: g.steps, opts: { seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level }], mode: 'vs-ai' }, inputs: person as any, hashEvery: 300 });
    const res = results(sim.events);
    const distinct = new Set(sim.hashes.map((h) => h.hash)).size;
    r.levels[level] = { results: res.length, distinctCheckpoints: distinct, wallMs: Date.now() - t };
    if (distinct < 3) fail(`${level}: the match did not progress (${distinct} distinct checkpoints)`);
    if (g.result && res.length === 0) fail(`${level}: no result in ${g.steps} steps`);
  }
  // Bot against bot at different strengths (what attract previews show).
  const mixed = runSimulation({ game, seed: 11, steps: g.steps, opts: { seats: bots('hard', 'easy'), mode: 'vs-ai' } });
  r.mixed = { results: results(mixed.events).length };
  if (g.result && r.mixed.results === 0) fail('hard vs easy: no result');
  // Agent seats: play with candidates only.
  let offered = 0;
  let bad = 0;
  const seen = new Set<string>();
  const agent = runSimulation({
    game, seed: 5, steps: g.steps, bots: false,
    opts: { seats: [{ kind: 'provider', name: 'A', provider: 'claude' }, { kind: 'provider', name: 'B', provider: 'codex' }], mode: 'vs-ai' },
    inputs: (_frame: number, state: any) => {
      const out: { player: number; input: unknown }[] = [];
      for (const player of [0, 1]) {
        const cands = game.candidates!(state, player);
        if (cands.length === 0) continue;
        offered++;
        const ids = new Set(cands.map((c) => c.id));
        if (ids.size !== cands.length || cands.some((c) => typeof c.label !== 'string' || c.label === '' || !Number.isFinite(c.score))) bad++;
        const text = game.publicState!(state, player);
        if (typeof text !== 'string' || text.length === 0) bad++;
        else seen.add(text.slice(0, 40));
        const best = player === 0 ? cands.reduce((a, b) => (b.score > a.score ? b : a)) : cands[(_frame >> 2) % cands.length]!;
        out.push({ player, input: best.input });
      }
      return out as any;
    },
  });
  const ares = results(agent.events);
  r.agent = { offered, bad, results: ares.length, distinctStates: seen.size };
  if (offered === 0) fail('agent seats were never offered candidates');
  if (bad > 0) fail(`${bad} malformed candidate lists or public states`);
  if (g.result && ares.length === 0) fail(`candidates-only match produced no result in ${g.steps} steps`);
  r.pass = r.failed.length === 0;
  console.log(JSON.stringify({ id: g.id, pass: r.pass, failed: r.failed, agent: r.agent }));
  report.push(r);
}
writeResult('ports-g5.json', report);
process.exitCode = report.every((r) => r.pass) ? 0 : 1;
