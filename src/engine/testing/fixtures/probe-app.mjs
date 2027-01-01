#!/usr/bin/env node
// A tiny full-screen app for the harness's own tests: it does what a real app does to a terminal
// (raw mode, alternate screen, queries, modes, teardown on signals) and logs what it receives, so
// tests can check the pty host's replies and key encodings byte for byte.
//
// Environment:
//   FIXTURE_OUT       file to append JSON lines to: {start, pid}, {in: hex}, {resize}, {signal}
//   FIXTURE_WRITE     JSON string written right after start (enter sequence, queries, mode sets)
//   FIXTURE_TEARDOWN  JSON string written before exiting (default: a full teardown)
//   FIXTURE_NO_TEARDOWN=1  exit on SIGTERM without restoring anything (to test the checker)
// Exits 0 on Ctrl+C (legacy 0x03 or kitty CSI 99;5u), SIGTERM and SIGHUP; SIGTSTP tears down and
// stops, SIGCONT re-enters.

import fs from 'node:fs';

const out = process.env.FIXTURE_OUT;
const log = (obj) => {
  if (out) fs.appendFileSync(out, `${JSON.stringify(obj)}\n`);
};
const write = (s) => fs.writeSync(1, s);
const DEFAULT_TEARDOWN =
  '\x1b[<u\x1b[?9001l\x1b[?1016l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l\x1b[?1004l\x1b[?2004l' +
  '\x1b[?2048l\x1b[?2031l\x1b[?2033l\x1b[?2026l\x1b[0m\x1b[0 q\x1b[?25h\x1b[23;0t\x1b[?1049l';
const teardown = process.env.FIXTURE_NO_TEARDOWN ? '' : process.env.FIXTURE_TEARDOWN ? JSON.parse(process.env.FIXTURE_TEARDOWN) : DEFAULT_TEARDOWN;
const startup = process.env.FIXTURE_WRITE ? JSON.parse(process.env.FIXTURE_WRITE) : '';

let chunks = 0;
const status = () => write(`\x1b[2;1H\x1b[2Kchunks: ${chunks}  size: ${process.stdout.columns}x${process.stdout.rows}`);

function quit(code) {
  write(teardown);
  process.stdin.setRawMode(false);
  process.exit(code);
}

process.stdin.setRawMode(true);
log({
  start: true,
  size: [process.stdout.columns, process.stdout.rows],
  env: {
    TERM: process.env.TERM ?? null,
    TERM_PROGRAM: process.env.TERM_PROGRAM ?? null,
    COLORTERM: process.env.COLORTERM ?? null,
    CI: process.env.CI ?? null,
    SUDOCADE_HOME: process.env.SUDOCADE_HOME ?? null,
    SUDOCADE_NO_WINDOWS: process.env.SUDOCADE_NO_WINDOWS ?? null,
    CLAUDE_GAME_HOME: process.env.CLAUDE_GAME_HOME ?? null,
    CLAUDE_GAME_NO_LAUNCH: process.env.CLAUDE_GAME_NO_LAUNCH ?? null,
  },
  pid: process.pid,
});
write(startup);
write('\x1b[1;1HREADY');
status();

process.stdin.on('data', (d) => {
  chunks++;
  log({ in: d.toString('hex') });
  status();
  const s = d.toString('latin1');
  if (s.includes('\x03') || /\x1b\[99;5(:1)?u/.test(s)) quit(0);
});
process.stdout.on('resize', () => {
  log({ resize: [process.stdout.columns, process.stdout.rows] });
  status();
});
process.on('SIGTERM', () => {
  log({ signal: 'TERM' });
  quit(0);
});
process.on('SIGHUP', () => {
  log({ signal: 'HUP' });
  quit(0);
});
process.on('SIGTSTP', () => {
  log({ signal: 'TSTP' });
  write(teardown);
  process.stdin.setRawMode(false);
  process.kill(process.pid, 'SIGSTOP');
});
process.on('SIGCONT', () => {
  log({ signal: 'CONT' });
  process.stdin.setRawMode(true);
  write(startup);
  status();
});
