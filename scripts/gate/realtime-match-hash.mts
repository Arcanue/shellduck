// Replays the recorded Wake Riders matches (src/games/wake-riders/golden.ts: an all-computer tour, a
// person mashing keys through cards and rematches, a four-seat LAN match with bot pilots; 5400 steps
// each) and prints one JSON line with every checkpoint hash and one digest of them. Node and Bun
// must print the same line (scripts/gate/realtime-g3.mts compares them).
//
//   npx tsx scripts/gate/realtime-match-hash.mts      bun scripts/gate/realtime-match-hash.mts
import { WAKE_GOLDEN, replayGolden } from '../../src/games/wake-riders/golden.js';

const runs = WAKE_GOLDEN.map((run) => ({ name: run.name, hashes: replayGolden(run) }));
// FNV-1a over the hashes, little-endian bytes, as a short digest to compare at a glance.
let digest = 0x811c9dc5;
for (const run of runs) for (const h of run.hashes) for (let k = 0; k < 4; k++) digest = Math.imul(digest ^ ((h >>> (8 * k)) & 0xff), 0x01000193) >>> 0;
const runtime = typeof (globalThis as { Bun?: { version: string } }).Bun === 'undefined' ? `node ${process.versions.node}` : `bun ${(globalThis as unknown as { Bun: { version: string } }).Bun.version}`;
process.stdout.write(`${JSON.stringify({ runtime, digest: digest.toString(16).padStart(8, '0'), runs })}\n`);
