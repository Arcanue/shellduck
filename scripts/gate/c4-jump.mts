// Gate criterion 4 (jump): a click in the sessions column -> the game pauses -> window chain -> the Ghostty adapter's
// argv carries the session's tty, inside the real runHubMain with a scripted command runner
// (hub-scripted.mts: answers `pgrep ghostty`, `ps`, `plutil` and the Ghostty focus AppleScript as if
// Ghostty 1.4 ran; nothing is executed, no window moves). Then `sudocade open` (as /play would) comes
// back to the same paused game.
//
//   npx tsx scripts/gate/c4-jump.mts     -> $SUDOCADE_GATE_OUT/c4-jump.json
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { waitForHome, playGame, settled, spawnPty, makeHome, dump, sleep, cleanup, restoreCheck, echoCheck, hubLog, sudocadeOpen, writeResult, GATE_DIR, GATE_ENV, REPO } from './lib.mts';
const h = makeHome('c4j');
const runs = join(h.dir, 'gate-runs.ndjson');
writeFileSync(runs, '');
const now = Date.now();
mkdirSync(join(h.sudocade, 'sessions'), { recursive: true, mode: 0o700 });
const rec = (id: string, state: string, cwd: string, tty: string, extra: object = {}) => {
  const p = join(h.sudocade, 'sessions', `claude-${id}.json`);
  writeFileSync(p + '.tmp', JSON.stringify({ v: 1, agent: 'claude', id, seq: now, state, since: now - 60_000, cwd, tty, env: { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' }, source: 'mod', ...extra }));
  renameSync(p + '.tmp', p);
};
rec('api', 'needs-permission', '/work/api-server', '/dev/ttys042', { waitingFor: 'Bash: npm test' });
rec('web', 'working', '/work/web-app', '/dev/ttys043');
const env: Record<string, string> = { ...GATE_ENV, ...h.env, GATE_RUNS: runs };
// hub-scripted.mts injects its own runner (it never starts a program except read-only `ps`), so the
// fake-runner switches are not needed there.
delete env.SUDOCADE_NO_WINDOWS;
delete env.SUDOCADE_FAKE_RUNNER;
const app = await spawnPty([process.execPath, '--import', 'tsx', join(GATE_DIR, 'hub-scripted.mts')], { cols: 120, rows: 40, profile: 'ghostty', env, cwd: REPO, timeoutMs: 120_000 });
const out: any = {};
try {
  await waitForHome(app);
  await playGame(app, 'Cloud Hopper');
  await app.waitForText('GET READY', { timeoutMs: 8000 });
  await app.key('space');
  // The column over the game names every session. (The key row names the one F3 jumps to: look above it.)
  const s = await settled(app, (x) => x.contains('web-app'), { timeoutMs: 5000, what: 'the sessions column' });
  const y = s.lines.slice(0, -1).findIndex((l) => l.includes('api-server'));
  const row = y < 0 ? undefined : { x: [...s.lines[y]!.slice(0, s.lines[y]!.indexOf('api-server'))].length, y };
  const t0 = Date.now();
  writeFileSync(runs, '');
  await app.click(row!.x, row!.y);
  await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 4000 });
  out.pauseMs = Date.now() - t0;
  for (let i = 0; i < 60 && !hubLog(h).includes('windows: claude-api'); i++) await sleep(100);
  out.jumpLog = hubLog(h).split('\n').filter((l) => l.includes('windows: claude-api'));
  const calls = readFileSync(runs, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  out.calls = calls.filter((c: any) => c.argv[0] !== 'ps' || c.argv.includes('812'));
  out.focusArgvTail = calls.filter((c: any) => c.focus).map((c: any) => c.argv.slice(3));
  await sleep(600);
  const p = await app.snapshot();
  out.precisionShown = /exact|◉/.test(p.text());
  await dump(app, 'c4j-after-jump', true);
  // The user is in the agent's window now (hub unfocused), comes back with /play from another session.
  await app.focus(false);
  await app.key('2'); // (keys still go to the pty; the menu stays open over the paused game)
  await sleep(300);
  writeFileSync(runs, '');
  const op = await sudocadeOpen(h, ['--json', '--from', 'claude', '--session', 'web'], { GATE_RUNS: runs });
  out.reopen = op.out.trim();
  const again = await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 5000 });
  out.reopenPaused = again.contains('Resume');
  out.selfFocus = readFileSync(runs, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c: any) => c.argv[0] !== 'ps').map((c: any) => c.argv.slice(0, 4));
  await dump(app, 'c4j-reopen', true);
  await app.focus(true);
  await app.key('ctrl+c');
  await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 }).catch(() => undefined);
  await app.key('ctrl+c');
  const exit = await app.waitForExit({ timeoutMs: 10_000 });
  out.exit = { code: exit.code, restore: restoreCheck(app).ok, echo: echoCheck(app) ?? null };
} finally {
  await app.close();
  cleanup(h);
}
console.log(JSON.stringify(out, null, 1));
writeResult('c4-jump.json', out);
