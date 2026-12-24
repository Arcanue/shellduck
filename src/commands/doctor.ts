/**
 * `ducky doctor [topic] [--json] [--bench]`: on macOS and Windows, first a few lines naming this terminal, what
 * works in it and the one setting that would improve it (src/hub/windows/doctor.ts). Then what it
 * supports in detail (identity, tier,
 * glyph tier, keyboard, mouse, colour, graphics, Unicode widths, budgets, probe timings, VT input)
 * and, with `--bench`, measures the frame path for 5 s (src/engine/app/bench.ts). Then the Hub
 * section: the home and endpoint, whether a hub answers (`hello`), private-directory problems with
 * the fix, run/hub.json and whether its pid lives, the launcher, and the log's last lines
 * (redacted). Then the Audio section (src/audio/doctor.ts): the sink the hub would use for sound and
 * why, the other sinks, the volumes, where the music comes from. Topics: `terminal`, `hub` or `audio`
 * alone; `audio-test` is `audio` plus a short test tone, the only way doctor makes a sound. Every hub
 * error message points here.
 *
 * In a terminal it runs the same probe `ducky play` does, then restores before printing (the probe
 * never enters the alternate screen, so nothing flashes). With `--bench` it plays Cloud Hopper in
 * attract mode full-window for 5 s and prints the numbers afterwards. Off a terminal (piped, CI) it
 * reports an environment-only estimate and benches headless.
 */

import { open as openFile, lstat, stat } from 'node:fs/promises';
import type { AudioDoctorReport } from '../audio/doctor.js';
import type { ProvidersDoctorReport } from '../providers/doctor.js';
import type { AnyGameModule, BenchReport, CellPresenter, DoctorReport, DuckyTerminalSession, GameSession, OpenTerminalOptions, PlayGameOptions, PlayOutcome, TermIO, TerminalCaps } from '../engine/index.js';
import type { CommandIO } from './io.js';
import type { DoctorArgs } from './router.js';

/** Topics `ducky doctor <topic>` reports on alone. */
export const DOCTOR_TOPICS = ['terminal', 'hub', 'audio', 'audio-test', 'providers', 'network'] as const;

/** How many lines of the hub log the Hub section shows. */
export const HUB_LOG_TAIL_LINES = 8;

/** The game the bench flies (any engine game with a bot works; this one is in every build). */
export const BENCH_GAME_ID = 'cloud-hopper';

/** What the command needs from the world (tests inject fakes; `defaultDoctorDeps` is production). */
export interface DoctorDeps {
  readonly version: string;
  readonly termIO: () => TermIO;
  readonly openTerminal: (io: TermIO, options?: OpenTerminalOptions) => Promise<DuckyTerminalSession>;
  readonly capsFromEnvironment: (io: TermIO) => TerminalCaps;
  readonly loadGame: (id: string) => Promise<AnyGameModule>;
  readonly play: (options: PlayGameOptions) => Promise<PlayOutcome>;
  readonly headlessBench: (game: AnyGameModule) => Promise<BenchReport>;
  readonly liveBench: (game: AnyGameModule, io: TermIO, play: DoctorDeps['play']) => Promise<BenchReport | { readonly error: string }>;
  readonly report: typeof import('../engine/app/doctor.js');
  /** The Hub section (undefined: not reported). */
  readonly hub?: () => Promise<HubDoctorReport>;
  /** The Audio section (undefined: not reported, and `audio` is no topic). `tone`: play the test tone. */
  readonly audio?: (options: { readonly tone: boolean }) => Promise<AudioDoctorReport>;
  /** The Providers section (undefined: not reported, and `providers` is no topic). Runs each CLI's version and sign-in commands, never a model request. */
  readonly providers?: () => Promise<ProvidersDoctorReport>;
  /** The Network section: LAN play's settings and this computer's networks (read-only, opens no socket). */
  readonly network?: () => Promise<readonly NetworkDoctorLine[]>;
  /** The lines that name this terminal and say what works in it (undefined: not reported). */
  readonly summary?: Pick<typeof import('../hub/windows/doctor.js'), 'terminalSummary' | 'formatTerminalSummary'>;
  /** For the VT-input line (default: the TermIO's own, else the real process). */
  readonly platform?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** The lines about this terminal, on the platforms whose terminals are known. */
async function summaryDeps(): Promise<Pick<DoctorDeps, 'summary'>> {
  if (process.platform === 'darwin' || process.platform === 'win32') return { summary: await import('../hub/windows/doctor.js') };
  if (process.platform !== 'linux') return {};
  const [doctor, windows, { runnerForEnv }] = await Promise.all([import('../hub/windows/doctor.js'), import('../hub/windows/index.js'), import('../hub/fake-runner.js')]);
  return { summary: await doctor.linuxSummary({ env: process.env, runner: runnerForEnv(process.env, () => windows.createNodeRunner()), pid: process.pid }) };
}

/** Production dependencies, loaded lazily. */
export async function defaultDoctorDeps(version: string): Promise<DoctorDeps> {
  const [engine, catalog, report] = await Promise.all([import('../engine/index.js'), import('../games/catalog.js'), import('../engine/app/doctor.js')]);
  return {
    version,
    termIO: () => engine.createNodeTermIO(),
    openTerminal: (io, options) => engine.openTerminal(io, options),
    capsFromEnvironment: (io) => engine.capsFromEnvironment(io),
    loadGame: (id) => catalog.loadEngineGame(id),
    play: (options) => engine.playGame(options),
    headlessBench: (game) => engine.runHeadlessBench({ game }),
    liveBench: (game, io, play) => liveBench(game, io, play, engine),
    report,
    hub: () => collectHubDoctor({ env: process.env, platform: process.platform, version }),
    providers: () => collectProvidersSection({ env: process.env, platform: process.platform, version }),
    audio: (options) => collectAudioSection({ env: process.env, platform: process.platform, tone: options.tone, ...(process.stdout.isTTY ? { bell: () => void process.stdout.write('\x07') } : {}) }),
    ...(await summaryDeps()),
    network: async () => (await import('../hub/net/doctor-collect.js')).collectLanDoctor({ env: process.env, platform: process.platform }),
  };
}

/**
 * Collects the Audio section for the home in `env`: the sound settings of its config.json (read
 * only), the music pack in the home or beside this package, and the sinks of this machine. It makes
 * no sound unless `tone` is set. Never throws.
 */
export async function collectAudioSection(deps: { readonly env: Readonly<Record<string, string | undefined>>; readonly platform: string; readonly tone: boolean; readonly homedir?: string; readonly bell?: () => void }): Promise<AudioDoctorReport> {
  const [audio, pack, homeMod, homeContract, store] = await Promise.all([import('../audio/doctor.js'), import('../audio/pack.js'), import('../hub/home/index.js'), import('../hub/contracts/home.js'), import('../hub/home/settings-store.js')]);
  const uid = homeMod.currentUid();
  const paths = homeContract.duckyPaths(homeMod.homeEnvOf({ env: deps.env, platform: deps.platform, ...(deps.homedir !== undefined ? { homedir: deps.homedir } : {}), ...(uid !== undefined ? { uid } : {}) }));
  const settings = (await store.readSettingsOnce(paths.config)).settings.audio;
  const packageRoot = pack.packageRootOf(import.meta.dirname);
  return audio.collectAudioDoctor({ env: deps.env, platform: deps.platform, settings, duckyHome: paths.home, ...(packageRoot !== undefined ? { packageRoot } : {}), tone: deps.tone, ...(deps.bell !== undefined ? { bell: deps.bell } : {}) });
}

/** Collects the Providers section: the version and sign-in commands of the Claude and Codex CLIs. Never throws. */
export async function collectProvidersSection(deps: { readonly env: Readonly<Record<string, string | undefined>>; readonly platform: string; readonly version: string; readonly cwd?: string }): Promise<ProvidersDoctorReport> {
  const [doctor, index, os] = await Promise.all([import('../providers/doctor.js'), import('../providers/index.js'), import('node:os')]);
  // The probe runs in an empty directory of the system temp folder: it needs no project.
  return doctor.collectProvidersDoctor({ env: deps.env, cwd: deps.cwd ?? os.tmpdir(), platform: deps.platform, version: deps.version, allowCli: index.mayStartClis(deps.env) });
}

/** One line of the Network section (`src/hub/net/doctor.ts` writes them). */
export interface NetworkDoctorLine {
  readonly label: string;
  readonly value: string;
  readonly level: 'ok' | 'info' | 'warn';
}

/** The Network section as text for people. */
export function formatNetworkDoctor(lines: readonly NetworkDoctorLine[]): string[] {
  return ['Network (LAN play)', ...lines.map((l) => `  ${l.label.padEnd(18)}${l.level === 'warn' ? 'check: ' : ''}${l.value}`)];
}

/** One directory the hub needs private, and what to do about it. */
export interface HubDirReport {
  readonly path: string;
  readonly exists: boolean;
  readonly ok: boolean;
  readonly problems: readonly string[];
  /** The command or step that fixes it. */
  readonly fix?: string;
}

/** The Hub section of `ducky doctor` (also under `hub` in `--json`). Never holds the token. */
export interface HubDoctorReport {
  readonly home: { readonly path: string; readonly source: 'default' | 'env'; readonly warning?: string };
  readonly endpoint: string;
  /**
   * absent: nothing listens; answering: a hub said hello; not-answering: something holds the endpoint
   * but did not answer; denied: the endpoint is not ours; unchecked: the socket directory is not
   * private, so doctor did not connect (it changes nothing).
   */
  readonly state: 'absent' | 'answering' | 'not-answering' | 'denied' | 'unchecked';
  readonly hub?: { readonly version: string; readonly pid: number; readonly protocol: number; readonly upgrade: string };
  readonly dirs: readonly HubDirReport[];
  readonly hubInfo: { readonly present: boolean; readonly pid?: number; readonly version?: string; readonly alive?: boolean };
  readonly launcher: { readonly path: string; readonly present: boolean };
  readonly log: { readonly path: string; readonly present: boolean; readonly lastLines: readonly string[] };
}

/** What collecting the Hub section needs (tests pass a temporary home). */
export interface HubDoctorDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly version: string;
  readonly homedir?: string;
  readonly uid?: number;
  readonly isAlive?: (pid: number) => boolean;
  readonly connectTimeoutMs?: number;
}

/** The last `n` lines of a log file, each redacted and cleaned; [] when it cannot be read. */
async function logTail(path: string, n: number, clean: (line: string) => string): Promise<{ present: boolean; lines: string[] }> {
  let handle: Awaited<ReturnType<typeof openFile>> | undefined;
  try {
    handle = await openFile(path, 'r');
    const size = (await handle.stat()).size;
    const want = Math.min(size, 32 * 1024);
    const buf = Buffer.alloc(want);
    await handle.read(buf, 0, want, size - want);
    const lines = buf.toString('utf8').split('\n');
    // The first line may be cut by the window; drop it unless the window is the whole file.
    if (want < size) lines.shift();
    return { present: true, lines: lines.filter((l) => l.trim() !== '').slice(-n).map(clean) };
  } catch {
    return { present: false, lines: [] };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** The fix for a directory that is not private, from what it is (never follows a symlink). */
async function dirFix(dir: string, uid: number | undefined, quote: (word: string) => string): Promise<string | undefined> {
  try {
    const s = await lstat(dir);
    if (s.isSymbolicLink()) return `replace the symbolic link with a directory of your own: rm ${quote(dir)} && mkdir -m 700 ${quote(dir)}`;
    if (!s.isDirectory()) return `move the file out of the way: mv ${quote(dir)} ${quote(`${dir}.bak`)}`;
    if (uid !== undefined && s.uid !== uid) return `it belongs to another user (uid ${s.uid}): remove it as that user, or set DUCKY_HOME to a directory of your own`;
    if ((s.mode & 0o077) !== 0) return `chmod 700 ${quote(dir)} (\`ducky open\` and \`ducky status\` also tighten it themselves)`;
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Collects the Hub section. Read-only: it creates, tightens and removes nothing, and connects only
 * when the socket directory is private (a client connect would tighten it). Never throws.
 */
export async function collectHubDoctor(deps: HubDoctorDeps): Promise<HubDoctorReport> {
  const [homeMod, homeContract, ipc, launcher] = await Promise.all([import('../hub/home/index.js'), import('../hub/contracts/home.js'), import('../hub/ipc/index.js'), import('../hub/home/launcher.js')]);
  const uid = deps.uid ?? homeMod.currentUid();
  const homeEnv = homeMod.homeEnvOf({ env: deps.env, platform: deps.platform, ...(deps.homedir !== undefined ? { homedir: deps.homedir } : {}), ...(uid !== undefined ? { uid } : {}) });
  const resolved = homeContract.resolveDuckyHome(homeEnv);
  const paths = homeContract.duckyPaths(homeEnv);
  const owner = { platform: deps.platform, ...(uid !== undefined ? { uid } : {}) };
  const quote = deps.platform === 'win32' ? (w: string) => `"${w}"` : launcher.shQuote;

  const dirPaths = [paths.home, paths.run, ...(paths.endpoint.kind === 'unix' && paths.endpoint.dir !== paths.run ? [paths.endpoint.dir] : [])];
  const dirs: HubDirReport[] = [];
  for (const dir of dirPaths) {
    const check = await homeMod.checkPrivateDir(dir, owner);
    const fix = check.exists && !check.ok ? await dirFix(dir, uid, quote) : undefined;
    dirs.push({ path: dir, exists: check.exists, ok: check.ok, problems: check.exists ? check.problems : [], ...(fix !== undefined ? { fix } : {}) });
  }

  let state: HubDoctorReport['state'] = 'absent';
  let hub: HubDoctorReport['hub'];
  const socketDir = dirs.find((d) => d.path === (paths.endpoint.kind === 'unix' ? paths.endpoint.dir : paths.run));
  if (socketDir !== undefined && socketDir.exists && !socketDir.ok) state = 'unchecked';
  else {
    const call = await ipc.callHub('hello', { client: 'ducky-doctor', version: deps.version }, { paths, owner, connectTimeoutMs: deps.connectTimeoutMs ?? 500, timeoutMs: 2000, tokenWaitMs: 500 });
    if (call.kind === 'ok') {
      state = 'answering';
      hub = { version: homeContract.cleanLogText(call.result.hubVersion, 40), pid: call.result.pid, protocol: call.result.protocol, upgrade: call.result.upgrade };
    } else if (call.kind === 'unreachable') state = call.reason === 'denied' ? 'denied' : call.reason === 'timeout' ? 'not-answering' : 'absent';
    else state = 'not-answering';
  }

  const info = await ipc.readHubInfo(paths).catch(() => undefined);
  const isAlive = deps.isAlive ?? homeMod.isProcessAlive;
  const hubInfo = info === undefined ? { present: false } : { present: true, pid: info.pid, version: homeContract.cleanLogText(info.version, 40), alive: isAlive(info.pid) };
  const launcherPresent = await stat(paths.launcher).then(
    (s) => s.isFile(),
    () => false,
  );
  const tail = await logTail(paths.hubLog, HUB_LOG_TAIL_LINES, (line) => homeContract.cleanLogText(homeContract.redactText(line), 300));
  return {
    home: { path: paths.home, source: resolved.source, ...(resolved.warning !== undefined ? { warning: homeContract.cleanLogText(resolved.warning, 200) } : {}) },
    endpoint: paths.endpoint.path,
    state,
    ...(hub !== undefined ? { hub } : {}),
    dirs,
    hubInfo,
    launcher: { path: paths.launcher, present: launcherPresent },
    log: { path: paths.hubLog, present: tail.present, lastLines: tail.lines },
  };
}

function hubRow(label: string, value: string): string {
  return `  ${label.padEnd(18)}${value}`;
}

const HUB_STATE_TEXT: Readonly<Record<HubDoctorReport['state'], string>> = Object.freeze({
  absent: 'no hub running',
  answering: 'answering',
  'not-answering': 'something holds the endpoint but does not answer: close the hub window, or end its process',
  denied: 'the endpoint is not yours (permission denied)',
  unchecked: 'not checked: the socket directory is not private (see below)',
});

/** The Hub section as text for people. */
export function formatHubDoctor(r: HubDoctorReport): string[] {
  const lines = ['Hub'];
  lines.push(hubRow('Home', `${r.home.path} (${r.home.source === 'env' ? 'DUCKY_HOME' : 'default'})`));
  if (r.home.warning !== undefined) lines.push(hubRow('', r.home.warning));
  lines.push(hubRow('Endpoint', r.endpoint));
  lines.push(hubRow('State', r.hub !== undefined ? `answering: hub ${r.hub.version}, pid ${r.hub.pid}, protocol ${r.hub.protocol}${r.hub.upgrade === 'client-newer' ? ' (older than this ducky)' : ''}` : HUB_STATE_TEXT[r.state]));
  const info = r.hubInfo;
  lines.push(hubRow('hub.json', !info.present ? 'none' : `pid ${info.pid ?? '?'}, version ${info.version ?? '?'}, ${info.alive === true ? 'running' : 'not running (left over; the next hub replaces it)'}`));
  lines.push(hubRow('Launcher', `${r.launcher.path} (${r.launcher.present ? 'present' : 'missing: `ducky open` writes it'})`));
  const bad = r.dirs.filter((d) => d.exists && !d.ok);
  if (bad.length === 0) lines.push(hubRow('Directories', 'private'));
  for (const d of bad) {
    lines.push(hubRow('Directory', `${d.path}: ${d.problems.join('; ')}`));
    if (d.fix !== undefined) lines.push(hubRow('  fix', d.fix));
  }
  lines.push(hubRow('Log', `${r.log.path}${r.log.present ? '' : ' (none yet)'}`));
  if (r.log.lastLines.length > 0) {
    lines.push('  Last log lines');
    for (const line of r.log.lastLines) lines.push(`    ${line}`);
  }
  return lines;
}

/**
 * The live bench: attract mode at 30 fps in this terminal, a 2 s warm-up then 5 s measured frame by
 * frame.
 * Exported for tests (which pass a fake `play`).
 */
export async function liveBench(
  game: AnyGameModule,
  io: TermIO,
  play: DoctorDeps['play'],
  engine: Pick<typeof import('../engine/index.js'), 'createBenchMeter' | 'processCpu' | 'BENCH_DURATION_MS' | 'BENCH_FPS' | 'BENCH_WARMUP_MS'>,
  now: () => number = () => performance.now(),
): Promise<BenchReport | { readonly error: string }> {
  let meter: ReturnType<typeof engine.createBenchMeter> | undefined;
  let presenter: CellPresenter | undefined;
  let session: GameSession | undefined;
  const outcome = await play({
    game,
    io,
    attract: true,
    fps: engine.BENCH_FPS,
    // The run covers the warm-up too; the meter measures only the window after it.
    durationMs: engine.BENCH_WARMUP_MS + engine.BENCH_DURATION_MS,
    onStart: (handle) => {
      presenter = handle.presenter;
      session = handle.session;
      meter = engine.createBenchMeter({ kind: 'live', game: game.meta.id, size: handle.term.size, targetFps: engine.BENCH_FPS, now, cpu: engine.processCpu, warmupMs: engine.BENCH_WARMUP_MS });
      meter.start();
    },
    onFrame: (stats) => meter?.frame(stats),
  });
  if (meter === undefined || outcome.end?.reason !== 'stopped' || outcome.signal !== undefined) {
    return { error: outcome.message ?? (outcome.signal !== undefined ? `interrupted by ${outcome.signal}` : 'the benchmark was interrupted') };
  }
  if (session !== undefined) meter.skippedByLoop(session.loopStats.skippedRenders);
  const fences = presenter?.fenceStats;
  if (fences?.meanMs !== undefined) meter.fences(fences.meanMs, fences.maxMs ?? fences.meanMs);
  return meter.finish();
}

/** Runs the command and returns the process exit code. */
export async function runDoctor(args: DoctorArgs, io: CommandIO, version: string, deps?: DoctorDeps): Promise<number> {
  const unknown = (topics: readonly string[]): number => {
    const message = `Unknown doctor topic "${args.topic}". Topics: ${topics.join(', ')}.`;
    if (args.json) io.out(JSON.stringify({ ok: false, error: message }));
    else io.err(message);
    return 2;
  };
  if (args.topic !== undefined && !(DOCTOR_TOPICS as readonly string[]).includes(args.topic)) return unknown(DOCTOR_TOPICS);
  const d = deps ?? (await defaultDoctorDeps(version));
  if (args.topic === 'audio' || args.topic === 'audio-test') {
    // A build that cannot report on sound has no such topic.
    if (d.audio === undefined) return unknown(DOCTOR_TOPICS.filter((t) => t !== 'audio' && t !== 'audio-test' && (t !== 'providers' || d.providers !== undefined)));
    const audio = await d.audio({ tone: args.topic === 'audio-test' });
    if (args.json) io.out(JSON.stringify({ version: d.report.DOCTOR_REPORT_VERSION, duckyVersion: d.version, audio }, null, 2));
    else {
      const { formatAudioDoctor } = await import('../audio/doctor.js');
      io.out(`Shellduck ${d.version} doctor`);
      io.out('');
      for (const line of formatAudioDoctor(audio)) io.out(line);
    }
    return 0;
  }
  if (args.topic === 'providers') {
    if (d.providers === undefined) return unknown(DOCTOR_TOPICS.filter((t) => t !== 'providers' && ((t !== 'audio' && t !== 'audio-test') || d.audio !== undefined)));
    const providers = await d.providers();
    if (args.json) io.out(JSON.stringify({ version: d.report.DOCTOR_REPORT_VERSION, duckyVersion: d.version, providers }, null, 2));
    else {
      const { formatProvidersDoctor } = await import('../providers/doctor.js');
      io.out(`Shellduck ${d.version} doctor`);
      io.out('');
      for (const line of formatProvidersDoctor(providers)) io.out(line);
    }
    return 0;
  }
  if (args.topic === 'hub') {
    const hub = d.hub !== undefined ? await d.hub() : undefined;
    if (args.json) io.out(JSON.stringify({ version: d.report.DOCTOR_REPORT_VERSION, duckyVersion: d.version, ...(hub !== undefined ? { hub } : {}) }, null, 2));
    else {
      io.out(`Shellduck ${d.version} doctor`);
      io.out('');
      for (const line of hub !== undefined ? formatHubDoctor(hub) : ['Hub', '  (not available)']) io.out(line);
    }
    return 0;
  }
  if (args.topic === 'network') {
    const network = d.network !== undefined ? await d.network() : undefined;
    if (args.json) io.out(JSON.stringify({ version: d.report.DOCTOR_REPORT_VERSION, duckyVersion: d.version, ...(network !== undefined ? { network } : {}) }, null, 2));
    else {
      io.out(`Shellduck ${d.version} doctor`);
      io.out('');
      for (const line of network !== undefined ? formatNetworkDoctor(network) : ['Network (LAN play)', '  (not available)']) io.out(line);
    }
    return 0;
  }
  const withHub = args.topic === undefined && d.hub !== undefined;
  const tio = d.termIO();
  const vtInput = d.report.vtInputReport(d.platform ?? tio.platform ?? process.platform, d.env ?? tio.env ?? process.env);
  const env = d.env ?? tio.env ?? process.env;
  let report: DoctorReport;
  let caps: TerminalCaps;
  let benchError: string | undefined;
  if (tio.isTTY) {
    // Always a fresh probe, saved for the next launch: doctor is how a stale or wrong cache entry
    // gets fixed, so it must never just echo it back. The probe never enters the alternate screen.
    const term = await d.openTerminal(tio, { useCache: false });
    // Late replies (a slow first answer) still land and upgrade the facts; and restoring only once
    // nothing is in flight keeps the replies out of the user's shell.
    await term.settle();
    const size = term.size;
    term.restore();
    await term.closed;
    let bench: BenchReport | undefined;
    if (args.bench) {
      const result = await d.liveBench(await d.loadGame(BENCH_GAME_ID), tio, d.play);
      if ('error' in result) benchError = result.error;
      else bench = result;
    }
    caps = term.caps;
    report = d.report.doctorReport({
      caps,
      duckyVersion: d.version,
      profile: term.profile,
      facts: term.facts,
      size,
      repaint: term.repaint,
      vtInput,
      ...(bench !== undefined ? { bench } : {}),
    });
  } else {
    caps = d.capsFromEnvironment(tio);
    const bench = args.bench ? await d.headlessBench(await d.loadGame(BENCH_GAME_ID)) : undefined;
    report = d.report.doctorReport({ caps, duckyVersion: d.version, vtInput, ...(bench !== undefined ? { bench } : {}) });
  }
  const summary = d.summary?.terminalSummary(caps, env, d.platform ?? process.platform);
  const hub = withHub ? await d.hub!() : undefined;
  // The whole report never plays the test tone: that is `ducky doctor audio-test` alone.
  const audio = args.topic === undefined && d.audio !== undefined ? await d.audio({ tone: false }) : undefined;
  const providers = args.topic === undefined && d.providers !== undefined ? await d.providers() : undefined;
  const network = args.topic === undefined && d.network !== undefined ? await d.network() : undefined;
  if (args.json) io.out(JSON.stringify({ ...report, ...(summary !== undefined ? { summary } : {}), ...(benchError !== undefined ? { benchError } : {}), ...(hub !== undefined ? { hub } : {}), ...(audio !== undefined ? { audio } : {}), ...(providers !== undefined ? { providers } : {}), ...(network !== undefined ? { network } : {}) }, null, 2));
  else {
    const lines = d.report.formatDoctorReport(report);
    if (summary !== undefined) lines.splice(2, 0, ...d.summary!.formatTerminalSummary(summary, d.platform ?? process.platform), '', 'Details');
    // The Hub section goes before the tips, after the terminal's own sections; the Audio section after it.
    const tipsAt = lines.lastIndexOf('Tips');
    const hubLines = [...(hub !== undefined ? ['', ...formatHubDoctor(hub)] : []), ...(audio !== undefined ? ['', ...(await import('../audio/doctor.js')).formatAudioDoctor(audio)] : []), ...(providers !== undefined ? ['', ...(await import('../providers/doctor.js')).formatProvidersDoctor(providers)] : []), ...(network !== undefined ? ['', ...formatNetworkDoctor(network)] : [])];
    const at = tipsAt > 0 ? tipsAt - 1 : lines.length;
    for (const line of [...lines.slice(0, at), ...hubLines, ...lines.slice(at)]) io.out(line);
    if (benchError !== undefined) io.err(`Benchmark did not finish: ${benchError}`);
  }
  return benchError !== undefined ? 1 : 0;
}
