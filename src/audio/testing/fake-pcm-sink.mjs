// A fake PCM player for the audio tests: it reads raw samples on stdin, as pw-cat, aplay or ffplay
// would, plays nothing, and writes what it received to a JSON file. Flags make it misbehave the ways
// a real player can:
//   --log <file>          where to write { bytes, nonZero, chunks, ended }
//   --die-after <bytes>   exit with code 1 once that many bytes arrived
//   --stall-after <bytes> stop reading (and stay alive) once that many bytes arrived
//   --close-after <bytes> close its end of stdin (the writer gets EPIPE) and stay alive
//   --exit <code>         exit at once with that code
//   --ready-after <ms>    print "ready" on stderr after that long (and read nothing before)
//   --ffplay              print ffplay's status line for the position it has "played" (real time)
//   --streaming           print pw-cat's "stream state changed" line at the first sample
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const log = value('--log');
const dieAfter = Number(value('--die-after') ?? Infinity);
const stallAfter = Number(value('--stall-after') ?? Infinity);
const closeAfter = Number(value('--close-after') ?? Infinity);
const readyAfter = value('--ready-after');
const state = { bytes: 0, nonZero: 0, chunks: 0, ended: false, firstNonZero: -1 };
const save = () => {
  if (log !== undefined) writeFileSync(log, JSON.stringify(state));
};
if (value('--exit') !== undefined) process.exit(Number(value('--exit')));
save();

let carry = -1;
const onData = (chunk) => {
  state.chunks++;
  // Samples are 16-bit little-endian; a chunk may split one.
  let i = 0;
  if (carry >= 0 && chunk.length > 0) {
    if ((carry | (chunk[0] << 8)) !== 0) state.nonZero++;
    carry = -1;
    i = 1;
  }
  for (; i + 1 < chunk.length; i += 2) {
    if (chunk[i] !== 0 || chunk[i + 1] !== 0) {
      if (state.firstNonZero < 0) state.firstNonZero = state.bytes + i;
      state.nonZero++;
    }
  }
  if (i < chunk.length) carry = chunk[i];
  if (state.bytes === 0 && flag('--streaming')) process.stderr.write('stream state changed paused -> streaming\n');
  state.bytes += chunk.length;
  save();
  if (state.bytes >= dieAfter) process.exit(1);
  if (state.bytes >= closeAfter) {
    process.stdin.destroy();
    setInterval(() => {}, 1000);
  }
  if (state.bytes >= stallAfter) {
    process.stdin.pause();
    process.stdin.removeListener('data', onData);
    setInterval(() => {}, 1000);
  }
};
const begin = () => {
  process.stdin.on('data', onData);
  process.stdin.on('end', () => {
    state.ended = true;
    save();
    process.exit(0);
  });
  if (flag('--ffplay')) {
    const t0 = performance.now();
    setInterval(() => process.stderr.write(`${((performance.now() - t0) / 1000).toFixed(2).padStart(7)} M-A:  0.000 fd=   0 aq=    0KB vq=    0KB sq=    0B \r`), 33);
  }
};
if (readyAfter !== undefined) {
  setTimeout(() => {
    process.stderr.write('ready\n');
    begin();
  }, Number(readyAfter));
} else begin();
