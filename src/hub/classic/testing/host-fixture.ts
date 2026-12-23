/**
 * A stand-in hub for the classic hand-over harness test (classic.harness.test.ts): opens the engine
 * terminal session, draws a marker screen, and on `c` runs a classic game through ClassicRunner with
 * the real node deps. After the child exits it draws "HUB BACK: <outcome>" (and again on every
 * repaint request). `q` restores the terminal and exits.
 *
 *   node --import tsx src/hub/classic/testing/host-fixture.ts <legacyId> <self as JSON>
 *
 * Run only inside the pty harness, never on a terminal in use.
 */

import { createNodeTermIO, openTerminal } from '../../../engine/index.js';
import { ClassicRunner, nodeClassicDeps, processStdin, type ClassicOutcome } from '../index.js';

const [legacyId = 'snake', selfJson = '[]'] = process.argv.slice(2);
const self = JSON.parse(selfJson) as string[];
const io = createNodeTermIO();
const session = await openTerminal(io, { cache: null });
session.enter();

let screen = 'HUB SCREEN: press c for classic, q to quit';
const draw = (): void => io.write(`\x1b[2J\x1b[H${screen}`);
draw();

const describe = (o: ClassicOutcome): string => (o.kind === 'failed' ? `failed (${o.message}) ${o.detail.replace(/\s+/g, ' ')}` : o.kind);
const runner = new ClassicRunner(
  {
    terminal: session,
    stdin: processStdin,
    writeRaw: (t) => io.write(t),
    afterResume: (o) => {
      screen = `HUB BACK: ${describe(o)}`;
      draw();
    },
  },
  nodeClassicDeps(),
);

session.onEvent((ev) => {
  if (ev.type === 'resize') draw();
  if (ev.type !== 'key' || ev.action === 'release') return;
  if (ev.key === 'c' && runner.running === undefined) {
    void runner.run({ legacyId, self, env: process.env, cwd: process.cwd(), title: 'Classic' });
  } else if (ev.key === 'q' && runner.running === undefined) {
    session.restore();
    void session.closed.then(() => process.exit(0));
  }
});
