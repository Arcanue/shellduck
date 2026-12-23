// A fake of the macOS clip helper for the audio tests: it speaks the same wire protocol (64-byte
// ASCII headers, then a payload of the announced length), plays nothing, and appends every command it
// understood to a file as a line of JSON.
//   --log <file>        where to append
//   --die-after <n>     exit with code 1 after n commands
//   --exit <code>       exit at once
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
const value = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const log = value('--log');
const dieAfter = Number(value('--die-after') ?? Infinity);
if (value('--exit') !== undefined) process.exit(Number(value('--exit')));
process.stdout.write('ready\n');

let buffer = Buffer.alloc(0);
let commands = 0;
const record = (entry) => {
  if (log !== undefined) appendFileSync(log, `${JSON.stringify(entry)}\n`);
  if (++commands >= dieAfter) process.exit(1);
};
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    if (buffer.length < 64) return;
    const [op, id, a, b, c, length] = buffer.subarray(0, 64).toString('ascii').trim().split(' ');
    const n = Number(length);
    if (buffer.length < 64 + n) return;
    const payload = buffer.subarray(64, 64 + n);
    buffer = buffer.subarray(64 + n);
    const entry = { op, id, a: Number(a), b: Number(b), c: Number(c), bytes: n };
    if (op === 'L') entry.riff = payload.subarray(0, 4).toString('ascii');
    if (op === 'F') entry.path = payload.toString('utf8');
    record(entry);
  }
});
process.stdin.on('end', () => {
  record({ op: 'eof' });
  process.exit(0);
});
