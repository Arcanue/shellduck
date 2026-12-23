// Gate helper (c6-exits.mts): loaded with NODE_OPTIONS=--import, throws an uncaught exception in the
// hub's main thread after $GATE_CRASH_MS (default 3000), to exercise the crash exit path.
import { isMainThread } from 'node:worker_threads';

if (isMainThread && process.argv.includes('hub')) {
  setTimeout(() => {
    throw new Error('gate: injected crash');
  }, Number(process.env.GATE_CRASH_MS ?? 3000));
}
