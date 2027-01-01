// The one script that plays REAL sound: an audition of what the hub's audio engine makes, through
// the sink the hub would use on this machine. It is run by hand, by a person with speakers; no test
// and no gate runs it. (The automated tests only ever use fake sinks.)
//
//   npx tsx scripts/music/audition.mts                    every hub cue, then each mood for a while
//   npx tsx scripts/music/audition.mts --cues             the cues only (--cues nav.move,ui.confirm: those)
//   npx tsx scripts/music/audition.mts --music            the moods only (--music hub,arcade: those)
//   npx tsx scripts/music/audition.mts --seconds 20       how long each mood plays (default 8)
//   npx tsx scripts/music/audition.mts --source pack      music from the music pack when installed
//                                                         (default: procedural, the built-in songs)
//   npx tsx scripts/music/audition.mts --all              the kit and game cues too, not only the hub's
//   npx tsx scripts/music/audition.mts --list             print the cue ids and moods, play nothing
//   npx tsx scripts/music/audition.mts --wav <dir>        play nothing: write every cue and one loop of
//                                                         every mood as WAV files into <dir>, to open in
//                                                         an editor or to compare two versions
//
// What to listen for: every cue is short and none is harsh; moving through a list fast does not
// machine-gun (the rate limit); each mood loops without a click at the seam (listen across at least
// two passes: `--seconds 40`); the music dips under an alert and comes back; nothing clips.
//
// Environment, as in the hub: SUDOCADE_AUDIO_BACKEND=<sink id> insists on one sink (jxa, ffplay, mpv,
// afplay, pw-cat, pacat, aplay, pwsh); SUDOCADE_AUDIO=off|bell|alerts|sfx|full caps the mode;
// SUDOCADE_FAKE_AUDIO=<file> records what would be played instead of playing it. Without a terminal
// (piped, CI) sound is off and the script says so: only `--list` and `--wav` work there.
// Ctrl+C stops it at once and closes the player.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { CUES, HUB_CUE_IDS } from '../../src/audio/cues.ts';
import { CORE_MOODS, JINGLES, MOODS, TRACK_MOODS, type MoodId } from '../../src/audio/moods.ts';
import { findPack, packageRootOf } from '../../src/audio/pack.ts';
import { createAudioPort, DEFAULT_AUDIO_SETTINGS } from '../../src/audio/port.ts';
import { builtinSinkProviders } from '../../src/audio/providers.ts';
import { loadUnits } from '../../src/audio/units/compose.ts';

const args = process.argv.slice(2);
const has = (flag: string): boolean => args.includes(flag);
/** The value after a flag, when it is not another flag. */
const value = (flag: string): string | undefined => {
  const at = args.indexOf(flag);
  const next = at < 0 ? undefined : args[at + 1];
  return next === undefined || next.startsWith('--') ? undefined : next;
};
const list = (flag: string): string[] | undefined => value(flag)?.split(',').map((s) => s.trim()).filter((s) => s !== '');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The music track that plays each mood (the first one of the table). */
const trackOf = (mood: string): string | undefined => Object.entries(TRACK_MOODS).find(([, m]) => m === mood)?.[0];
const LOOPING = (Object.keys(MOODS) as MoodId[]).filter((m) => MOODS[m].loop);
const ONE_SHOTS = Object.keys(JINGLES) as (keyof typeof JINGLES)[];
const cueIds = list('--cues') ?? (has('--all') ? Object.keys(CUES) : [...HUB_CUE_IDS]);
const moodIds = list('--music') ?? [...CORE_MOODS];
const seconds = Math.max(1, Number(value('--seconds') ?? 8) || 8);
const unknown = [...cueIds.filter((id) => !(id in CUES)).map((id) => `cue ${id}`), ...moodIds.filter((id) => !(id in MOODS)).map((id) => `mood ${id}`)];
if (unknown.length > 0) {
  console.error(`Unknown: ${unknown.join(', ')}. Run with --list to see what there is.`);
  process.exit(2);
}

if (has('--list')) {
  console.log(`Hub cues (${HUB_CUE_IDS.length}):  ${HUB_CUE_IDS.join(' ')}`);
  console.log(`Other cues (--all):  ${Object.keys(CUES).filter((id) => !(HUB_CUE_IDS as readonly string[]).includes(id)).join(' ')}`);
  console.log(`Moods that loop:  ${LOOPING.join(' ')}`);
  console.log(`Jingles (once):  ${ONE_SHOTS.join(' ')}`);
  process.exit(0);
}

const wavDir = value('--wav');
if (has('--wav')) {
  if (wavDir === undefined) {
    console.error('--wav needs a folder: npx tsx scripts/music/audition.mts --wav /tmp/sudocade-audition');
    process.exit(2);
  }
  // No sink and no worker: the same synthesis code, rendered here and written to disk.
  const { dsp, music } = loadUnits();
  const out = resolve(wavDir);
  mkdirSync(join(out, 'cues'), { recursive: true });
  mkdirSync(join(out, 'music'), { recursive: true });
  const RATE = 48_000;
  for (const id of has('--cues') || !has('--music') ? cueIds : []) {
    const pcm = dsp.renderPatch(CUES[id]!.patch, RATE);
    writeFileSync(join(out, 'cues', `${id.replaceAll('/', '_')}.wav`), dsp.wav(dsp.toInt16(pcm), RATE, 1));
  }
  for (const id of has('--music') || !has('--cues') ? moodIds : []) {
    const pcm = music.renderLoop(MOODS[id as MoodId], { rate: RATE, period: 1 });
    writeFileSync(join(out, 'music', `${id}.wav`), dsp.wav(dsp.toInt16(pcm), RATE, 2));
    console.log(`  ${id}: ${(pcm.length / 2 / RATE).toFixed(1)} s${MOODS[id as MoodId].loop ? ' (a loop: play it twice end to end to hear the seam)' : ''}`);
  }
  console.log(`Wrote WAV files to ${out} (nothing was played).`);
  process.exit(0);
}

const source = value('--source') === 'pack' ? 'pack' : 'procedural';
const pack = source === 'pack' ? findPack({ env: process.env, ...(packageRootOf(import.meta.dirname) !== undefined ? { packageRoot: packageRootOf(import.meta.dirname)! } : {}) }) : undefined;
const port = createAudioPort({
  providers: builtinSinkProviders(),
  environment: { env: process.env, platform: process.platform, isTTY: process.stdout.isTTY === true },
  settings: { ...DEFAULT_AUDIO_SETTINGS, musicSource: source },
  pack: pack?.tracks ?? null,
  bell: () => void process.stdout.write('\x07'),
  log: (line) => console.log(`  [audio] ${line}`),
});
let stopping = false;
const stop = async (code: number): Promise<never> => {
  if (!stopping) {
    stopping = true;
    await port.dispose().catch(() => undefined);
  }
  process.exit(code);
};
process.on('SIGINT', () => void stop(130));
process.on('SIGTERM', () => void stop(143));

await port.whenReady();
const selection = port.selection();
if (!port.status.available) {
  console.error(`No sound here: ${selection?.why ?? 'no sink'}.`);
  console.error('`npx tsx src/main.ts doctor audio` says what was looked for; --wav <dir> writes files instead.');
  await stop(1);
}
console.log(`Playing through ${port.status.backend}: ${selection?.why ?? ''}`);
if (source === 'pack') console.log(pack !== undefined ? `Music pack: ${pack.ids.length} tracks in ${pack.dir}` : 'No music pack installed: the built-in songs play.');

if (has('--cues') || !has('--music')) {
  console.log(`\nCues (${cueIds.length})`);
  for (const id of cueIds) {
    console.log(`  ${id}`);
    port.cue(id as never);
    await sleep(900);
  }
  console.log('  nav.move, thirty times in a third of a second (its rate limit lets about eight sound)');
  for (let i = 0; i < 30; i++) {
    port.cue('nav.move');
    await sleep(10);
  }
  await sleep(600);
}

if (has('--music') || !has('--cues')) {
  console.log(`\nMusic (${seconds} s each; the ${source === 'pack' && pack !== undefined ? 'music pack' : 'built-in songs'})`);
  for (const id of moodIds) {
    if ((ONE_SHOTS as readonly string[]).includes(id)) {
      console.log(`  ${id} (a jingle, once)`);
      port.jingle(id as keyof typeof JINGLES);
      await sleep(4500);
      continue;
    }
    const track = trackOf(id);
    if (track === undefined) continue;
    console.log(`  ${id} (${track})`);
    port.music(track as never);
    await sleep(seconds * 1000);
  }
  if (moodIds.some((id) => !(ONE_SHOTS as readonly string[]).includes(id))) {
    console.log('  an alert over the music (the music dips, then returns)');
    port.alert('attention');
    await sleep(2500);
    console.log('  paused (quieter and duller), then resumed');
    port.pause(true);
    await sleep(2500);
    port.pause(false);
    await sleep(2000);
  }
  port.music(null, { fadeMs: 600 });
  await sleep(900);
}
console.log('\nDone.');
await stop(0);
