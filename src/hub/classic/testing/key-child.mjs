// A tiny "classic game" for the hand-over harness test: raw mode, prints READY, echoes each key it
// reads as GOT <key>, and exits on x (code 0) or ! (code 3, after a line on stderr). It also leaves
// the alternate screen and mouse tracking on when it crashes, like a game that died mid-frame.
// With --slow it first prints CHILD STARTING and stays in cooked mode for a while, like a game that
// takes time to load (the gap where a Ctrl+Z stops the whole process group).
if (process.argv.includes('--slow')) {
  process.stdout.write('CHILD STARTING\r\n');
  await new Promise((resolve) => setTimeout(resolve, 1500));
}
process.stdin.setRawMode(true);
process.stdout.write('\x1b[?1049h\x1b[2J\x1b[HCHILD READY\r\n');
process.stdin.on('data', (b) => {
  const s = b.toString('utf8');
  process.stdout.write(`GOT ${JSON.stringify(s)}\r\n`);
  if (s.includes('x')) {
    process.stdin.setRawMode(false);
    process.stdout.write('\x1b[?1049l');
    process.exit(0);
  }
  if (s.includes('!')) {
    process.stdout.write('\x1b[?1000h\x1b[?1006h');
    process.stderr.write('kaboom: the child fell over\n');
    process.exit(3);
  }
});
