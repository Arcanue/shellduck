// Builds the music pack's loop files from the raw tracks (decision O7).
//
// The raw tracks (assets/music/raw/*.mp3, described by assets/music/manifest.json) are separately
// licensed and git-ignored. The hub plays music without a decoder, so this turns each track into a
// 16-bit PCM WAV at 48 kHz that loops without a seam (src/audio/loopcut.ts), and writes
// `loops.json` beside them. The output folder is git-ignored too: NO PACK TRACK EVER ENTERS GIT.
//
//   npx tsx scripts/music/build-loops.mts [--raw <dir>] [--out <dir>] [--only <id>]
//
//     --raw   where the mp3 files are     (default: assets/music/raw)
//     --out   where the loops are written (default: assets/music/loops)
//     --only  build one track
//
// It needs ONE of these to decode mp3: `ffmpeg` (any platform), or `afconvert` (part of macOS).
// When neither is there it says so and exits with 2; the hub then simply keeps playing its own
// procedural music. Install ffmpeg (macOS: `brew install ffmpeg`; Debian/Ubuntu: `sudo apt install
// ffmpeg`; Windows: `winget install ffmpeg`) and run this again.
//
// At run time the hub looks for the loops in $SUDOCADE_MUSIC_DIR, then ~/.sudocade/music/loops, then
// assets/music/loops of the package (src/audio/pack.ts).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { cutLoop, readWav, writeWav } from '../../src/audio/loopcut.ts';
import { tracksToBuild, type PackManifest } from '../../src/audio/pack.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const rawDir = resolve(option('--raw') ?? join(ROOT, 'assets', 'music', 'raw'));
const outDir = resolve(option('--out') ?? join(ROOT, 'assets', 'music', 'loops'));
const only = option('--only');
const RATE = 48_000;

const onPath = (command: string): boolean => (process.env.PATH ?? '').split(delimiter).some((dir) => dir !== '' && existsSync(join(dir, command)));
const decoder = onPath('ffmpeg') ? 'ffmpeg' : onPath('afconvert') ? 'afconvert' : undefined;
if (decoder === undefined) {
  console.error('build-loops: neither ffmpeg nor afconvert was found, so the mp3 tracks cannot be decoded.');
  console.error('  Install ffmpeg (macOS: brew install ffmpeg; Debian/Ubuntu: sudo apt install ffmpeg; Windows: winget install ffmpeg) and run this again.');
  console.error('  Nothing else is needed: without the loops the hub plays its built-in procedural music.');
  process.exit(2);
}

interface ManifestTrack {
  readonly id: string;
  readonly loop: boolean;
  readonly prompt?: string;
}
const manifest = JSON.parse(readFileSync(join(ROOT, 'assets', 'music', 'manifest.json'), 'utf8')) as { tracks: ManifestTrack[] };
const scratch = mkdtempSync(join(tmpdir(), 'sudocade-loops-'));

/** The track as interleaved stereo 16-bit samples at 48 kHz. */
function decode(file: string): Int16Array {
  if (decoder === 'ffmpeg') {
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', file, '-f', 's16le', '-ac', '2', '-ar', String(RATE), '-'], { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] });
    return new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.byteLength & ~3)));
  }
  const wav = join(scratch, 'decoded.wav');
  const run = spawnSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${RATE}`, '-c', '2', file, wav], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (run.status !== 0) throw new Error(`afconvert failed on ${file}`);
  const decoded = readWav(readFileSync(wav));
  if (decoded === undefined || decoded.rate !== RATE) throw new Error(`afconvert wrote something unexpected for ${file}`);
  return decoded.samples;
}

try {
  if (!existsSync(rawDir)) {
    console.error(`build-loops: no raw tracks at ${rawDir}. The pack is a separate download (assets/music/LICENSE.md); pass --raw <dir> if it is elsewhere.`);
    process.exit(2);
  }
  mkdirSync(outDir, { recursive: true });
  const built: PackManifest['loops'][number][] = [];
  const previous = existsSync(join(outDir, 'loops.json')) ? ((JSON.parse(readFileSync(join(outDir, 'loops.json'), 'utf8')) as PackManifest).loops ?? []) : [];
  console.log(`build-loops: decoding with ${decoder}, ${rawDir} -> ${outDir}`);
  // Only tracks some music plays for: a dropped game's track (O13) gets no loop file.
  for (const track of tracksToBuild(manifest.tracks)) {
    if (only !== undefined && track.id !== only) {
      const kept = previous.find((p) => p.id === track.id);
      if (kept !== undefined && existsSync(join(outDir, kept.file))) built.push(kept);
      continue;
    }
    const source = join(rawDir, `${track.id}.mp3`);
    if (!existsSync(source)) {
      console.log(`  ${track.id.padEnd(16)} skipped: ${source} is missing`);
      continue;
    }
    const bpm = /(\d{2,3})\s*BPM/i.exec(track.prompt ?? '');
    const pcm = decode(source);
    const cut = cutLoop(pcm, { rate: RATE, loop: track.loop, ...(bpm !== null ? { bpm: Number(bpm[1]) } : {}) });
    const file = `${track.id}.wav`;
    // Whole or not at all: the hub may be reading the old file.
    writeFileSync(join(outDir, `${file}.tmp`), writeWav(cut.samples, RATE));
    renameSync(join(outDir, `${file}.tmp`), join(outDir, file));
    const seconds = Math.round((cut.frames / RATE) * 100) / 100;
    built.push({ id: track.id, file, loop: track.loop, frames: cut.frames, seconds, ...(cut.bars !== undefined ? { bars: cut.bars } : {}), ...(bpm !== null ? { bpm: Number(bpm[1]) } : {}) });
    console.log(`  ${track.id.padEnd(16)} ${String(seconds).padStart(6)} s  ${track.loop ? `loop, ${cut.bars ?? '?'} bars, seam match ${(cut.match ?? 0).toFixed(2)}` : 'one-shot'}  gain ${cut.gain.toFixed(2)}  (source ${(pcm.length / 2 / RATE).toFixed(2)} s)`);
  }
  const index: PackManifest = { v: 1, rate: RATE, loops: built };
  writeFileSync(join(outDir, 'loops.json.tmp'), `${JSON.stringify(index, null, 2)}\n`);
  renameSync(join(outDir, 'loops.json.tmp'), join(outDir, 'loops.json'));
  console.log(`build-loops: ${built.length} track${built.length === 1 ? '' : 's'} in ${join(outDir, 'loops.json')}. These files are separately licensed: do not commit them.`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
