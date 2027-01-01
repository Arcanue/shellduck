// Gate tool of stream p2-core: the exit criteria G1-G6 as the harness suites that prove them, run one
// criterion at a time (two workers, so a busy machine does not turn a timing test red) with a JSON
// result per criterion. Every suite drives `sudocade hub` in the pty harness with a temporary HOME and
// SUDOCADE_HOME, the recording audio sink and the fake claude and codex of tests/providers; none plays
// a sound, opens a window or reaches a model.
//
//   npx tsx scripts/gate/p2-core-suites.mts [G1,G3,...]          -> $SUDOCADE_GATE_OUT/p2-core-suites.json
//   SUDOCADE_SHOTS=<dir> keeps the PNGs the suites take.
//
// The pty journeys of the built bundle are scripts/gate/p2-core-dist.mts; the sound's CPU is
// scripts/music/cpu-budget.mts (run here as part of G4 unless P2_SKIP_CPU=1).
import { spawn } from 'node:child_process';

import { REPO, log, writeResult } from './lib.mts';

interface Criterion {
  readonly id: string;
  readonly what: string;
  readonly files: readonly string[];
  readonly extra?: readonly string[];
}

const CRITERIA: readonly Criterion[] = [
  { id: 'G1', what: 'the duck hatches and levels up from real play; a 0-score run earns 0; all of it survives a restart', files: ['src/hub/duck/duck.harness.test.ts', 'src/hub/duck/rules.test.ts', 'src/hub/duck/host.test.ts'] },
  { id: 'G2', what: 'Continue: save and return, switch games, continue each, across a restart', files: ['src/hub/duck/duck.harness.test.ts', 'src/hub/library.test.ts', 'src/hub/game-host.test.ts'] },
  { id: 'G3', what: 'Tic-Tac-Toe against Claude and Codex through fake CLIs; fallbacks with a toast; no process left behind (the opponent and the audio player, after a quit, SIGHUP, SIGTERM and SIGKILL of the hub)', files: ['src/hub/providers/providers.harness.test.ts', 'src/providers', 'src/hub/providers', 'src/hub/exit-children.harness.test.ts'] },
  { id: 'G4', what: 'sound: cues in navigation and play, none in previews; mute and volumes persist; silent without a sink; CPU in budget', files: ['src/hub/audio', 'src/audio'], extra: ['cpu'] },
  { id: 'G5', what: 'a 0.2 home migrates once with a backup and shows on My Duck', files: ['src/hub/store', 'src/hub/duck/duck.harness.test.ts'] },
  { id: 'G6', what: 'the Phase 1 journeys: open, play, pause, the sessions column, jump, terminal restore', files: ['src/hub/hub.harness.test.ts', 'src/hub/sessions', 'src/hub/app'] },
];

const only = (process.argv[2] ?? '').split(',').filter((s) => s !== '');
const results: Record<string, unknown> = {};
let failed = false;

function run(cmd: string, args: readonly string[], env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolveRun) => {
    const child = spawn(cmd, args, { cwd: REPO, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    child.stderr.on('data', (d) => (out += String(d)));
    child.on('close', (code) => resolveRun({ code: code ?? 1, out }));
  });
}

for (const c of CRITERIA) {
  if (only.length > 0 && !only.includes(c.id)) continue;
  log(c.id, c.what);
  const r = await run('npx', ['vitest', 'run', ...c.files, '--maxWorkers=2', '--reporter=dot']);
  const summary = /Tests\s+([^\n]+)/.exec(r.out)?.[1]?.trim() ?? 'no summary';
  const entry: Record<string, unknown> = { what: c.what, files: c.files, status: r.code === 0 ? 'pass' : 'fail', tests: summary };
  if (r.code !== 0) {
    failed = true;
    entry.tail = r.out.split('\n').slice(-40).join('\n');
  }
  if (c.extra?.includes('cpu') && process.env.P2_SKIP_CPU !== '1') {
    const cpu = await run('npx', ['tsx', 'scripts/music/cpu-budget.mts', '120x40'], { SUDOCADE_GATE_SOURCE: '1' });
    entry.cpu = { status: cpu.code === 0 ? 'pass' : 'fail', tail: cpu.out.split('\n').slice(-12).join('\n') };
    if (cpu.code !== 0) failed = true;
  }
  results[c.id] = entry;
  log(c.id, entry.status, summary);
}
writeResult('p2-core-suites.json', results);
process.exit(failed ? 1 : 0);
