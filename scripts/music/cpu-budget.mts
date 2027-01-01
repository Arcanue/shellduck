// What sound costs the hub, measured the way scripts/gate/c7-budget.mts measures the hub: the work
// of the WHOLE hub process (its audio worker thread included) in millions of instructions a second,
// over a window (macOS; its share of a core is written down too, but the same work reads three times as
// high on a slow core: src/engine/testing/work-counters.ts), with
// the hub in the harness pty and a throwaway home. No sound is made: the hub's player is the
// recording sink (SUDOCADE_FAKE_AUDIO), and the stream engine feeds a fake player that plays nothing.
//
//   SUDOCADE_GATE_SOURCE=1 npx tsx scripts/music/cpu-budget.mts [WxH]      (default 120x40; AUDIO_WINDOW_MS=10000)
//     -> $SUDOCADE_GATE_OUT/audio-cpu-<WxH>.json   (without SUDOCADE_GATE_SOURCE it measures dist: build first)
//
// Part 1, the hub, twice: sound off (SUDOCADE_AUDIO=off) and sound on (music looping, a cue for every
// key). Phases: a screen nobody touches (Sessions), a shelf with the Snake demo (engine.md §8, "Hub
// idle with a preview"), and moving through that shelf four times a second. The sink the hub uses on
// macOS takes clips and loops, as the recording sink does, so this is that path's cost in the hub.
//
// Part 2, the stream engine (the path of pw-cat, pacat, aplay, ffplay, the Windows helper): the
// audio port in this process, mixing music and a cue four times a second into a fake player's stdin
// in real time. The work of this process (main thread and audio worker) over the window.
//
// The tool fails (exit 1) when the hub with sound is over the budget in the preview phase, or sound
// adds more than SOUND_MAY_ADD to any phase, or the stream engine takes more than STREAM_BUDGET.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAudioPort } from '../../src/audio/port.ts';
import type { BuiltinSinkProvider } from '../../src/audio/providers.ts';
import { fakePcmSpec, readPcmLog } from '../../src/audio/testing/fakes.ts';
import { readWorkCounters, workBetween } from '../../src/engine/testing/work-counters.ts';
import { SUDOCADE, GATE_ENV, quitHub, showInShelf, waitForHome, cleanup, hubPid, log, makeHome, sleep, spawnPty, writeResult } from '../gate/lib.mts';

const WINDOW = Number(process.env.AUDIO_WINDOW_MS ?? 10_000);
const [cols, rows] = (process.argv[2] ?? '120x40').split('x').map(Number) as [number, number];
/** engine.md §8: hub idle with a preview. All three in millions of instructions a second. */
const PREVIEW_BUDGET = 400;
/** What sound may add to a phase. */
const SOUND_MAY_ADD = 60;
const STREAM_BUDGET = 130;
const failures: string[] = [];

/** Millions of instructions a second, and the share of a core beside it. */
interface Cost {
  readonly m: number;
  readonly cpuPct: number;
}

interface Phases {
  still: Cost | null;
  preview: Cost | null;
  moving: Cost | null;
}

/** What process `pid` does while `during` runs. */
async function costOf(pid: number, during: () => Promise<unknown>): Promise<Cost | null> {
  const [a, t0] = [await readWorkCounters(pid), performance.now()];
  await during();
  const [b, t1] = [await readWorkCounters(pid), performance.now()];
  const rate = workBetween(a, b, (t1 - t0) / 1000);
  return rate === undefined ? null : { m: rate.mInstructionsPerSec, cpuPct: rate.cpuPct };
}

async function hub(sound: boolean): Promise<Phases> {
  const h = makeHome(sound ? 'audio-on' : 'audio-off');
  const record = join(h.dir, 'audio.ndjson');
  writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: 1, audio: { musicSource: 'procedural' } }));
  const env = { ...GATE_ENV, ...h.env, ...(sound ? { SUDOCADE_FAKE_AUDIO: record } : { SUDOCADE_AUDIO: 'off' }) };
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile: 'ghostty', env, timeoutMs: 600_000 });
  try {
    await waitForHome(app);
    // Let the start settle: every cue is prepared and the music loop rendered before anything is measured.
    await sleep(6000);
    const pid = hubPid(h)!;
    const cost = (during?: () => Promise<void>): Promise<Cost | null> =>
      costOf(pid, async () => {
        const end = performance.now() + WINDOW;
        while (during !== undefined && performance.now() < end) await during();
        await sleep(Math.max(0, end - performance.now()));
      });
    await app.key('2');
    await app.waitForText('Nobody is working', { timeoutMs: 5000 });
    await sleep(500);
    const still = await cost();
    await app.key('1');
    await showInShelf(app, 'Snake');
    await sleep(1500);
    const preview = await cost();
    let down = true;
    const moving = await cost(async () => {
      await app.key(down ? 'down' : 'up');
      down = !down;
      await sleep(250);
    });
    await quitHub(app, 'q').catch(() => undefined);
    return { still, preview, moving };
  } finally {
    await app.close().catch(() => undefined);
    cleanup(h);
  }
}

async function stream(): Promise<{ cost: Cost | null; secondsOfAudio: number }> {
  const dir = mkdtempSync(join(tmpdir(), 'sudocade-audio-cpu-'));
  const pcm = join(dir, 'pcm.json');
  const provider: BuiltinSinkProvider = { id: 'fake-pcm', priority: 100, probe: async () => ({ ok: true }), open: () => Promise.reject(new Error('unused')), spec: () => fakePcmSpec(pcm) };
  const port = createAudioPort({ providers: [provider], environment: { env: {}, platform: process.platform, isTTY: true }, settings: { master: 0.8, music: 0.5, effects: 0.7, muted: false, musicSource: 'procedural', quietUnfocused: true, duckOnAlert: true } });
  try {
    await port.whenReady();
    if (!port.status.available) throw new Error('the fake player did not start');
    port.music('bgm.arcade');
    await sleep(2000);
    const bytes0 = readPcmLog(pcm).bytes;
    const cost = await costOf(process.pid, async () => {
      const t0 = performance.now();
      while (performance.now() - t0 < WINDOW) {
        port.cue('nav.move');
        await sleep(250);
      }
    });
    return { cost, secondsOfAudio: +((readPcmLog(pcm).bytes - bytes0) / (48_000 * 4)).toFixed(2) };
  } finally {
    await port.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

log(`audio cpu: ${cols}x${rows}, ${WINDOW} ms a phase`);
const off = await hub(false);
log('hub, sound off', off);
const on = await hub(true);
log('hub, sound on ', on);
const engine = await stream();
log('stream engine ', engine);

for (const name of ['still', 'preview', 'moving'] as const) {
  const a = off[name];
  const b = on[name];
  if (a === null || b === null) failures.push(`${name}: not measured`);
  else if (b.m - a.m > SOUND_MAY_ADD) failures.push(`${name}: sound adds ${(b.m - a.m).toFixed(0)} M instructions a second (${a.m} -> ${b.m})`);
}
if (on.preview !== null && on.preview.m > PREVIEW_BUDGET) failures.push(`preview with sound: ${on.preview.m} M instructions a second, over ${PREVIEW_BUDGET} M`);
if (engine.cost === null) failures.push('stream engine: not measured');
else if (engine.cost.m > STREAM_BUDGET) failures.push(`stream engine: ${engine.cost.m} M instructions a second, over ${STREAM_BUDGET} M`);
// The stream engine keeps real time: about one second of audio for each second of the window.
if (Math.abs(engine.secondsOfAudio - WINDOW / 1000) > 1) failures.push(`stream engine: ${engine.secondsOfAudio} s of audio in a ${WINDOW / 1000} s window`);

const result = { size: `${cols}x${rows}`, windowMs: WINDOW, budgets: { preview: PREVIEW_BUDGET, soundMayAdd: SOUND_MAY_ADD, stream: STREAM_BUDGET }, hubSoundOff: off, hubSoundOn: on, streamEngine: engine, failures };
writeResult(`audio-cpu-${cols}x${rows}.json`, result);
console.log(JSON.stringify(result, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
