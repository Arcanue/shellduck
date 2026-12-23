/**
 * The audio worker: what runs on the thread, and the Node the engine is given.
 *
 * Both functions are units (units/compose.ts): they are shipped as source text, so their bodies use
 * only their arguments and the globals every Node thread has (`performance`, timers, `process`).
 */

import type { EngineHost, EngineInit, EngineLib, EngineMessage, EngineReply } from './engine.js';

type ChildProcessModule = typeof import('node:child_process');
type FsModule = typeof import('node:fs');
type WorkerThreadsModule = typeof import('node:worker_threads');

/** The engine's host on real Node: child processes, files, the clock and timers. */
export function nodeHostUnit(cp: ChildProcessModule, fs: FsModule, post: (reply: EngineReply) => void): EngineHost {
  return {
    // In a session of its own (not on Windows, where that opens a console): Terminal.app puts the command
    // line of the newest process on its tty in the window's title. The helpers end with their stdin.
    spawn: (command, args, options) => cp.spawn(command, [...args], { stdio: options.stdio as never, windowsHide: options.windowsHide, detached: process.platform !== 'win32' }) as never,
    appendFile: (path, text) => fs.appendFileSync(path, text),
    writeFile(path, bytes) {
      // Whole or not at all: a reader never meets half a file.
      const tmp = `${path}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, path);
    },
    mkdir: (path) => void fs.mkdirSync(path, { recursive: true }),
    now: () => performance.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (timer) => clearTimeout(timer as never),
    setImmediate: (fn) => void setImmediate(fn),
    readFile(path) {
      try {
        return fs.readFileSync(path);
      } catch {
        return null;
      }
    },
    exists(path) {
      try {
        return fs.statSync(path).isFile();
      } catch {
        return false;
      }
    },
    post,
  };
}

/** The worker's main: builds the engine from `workerData` and feeds it the port's messages. */
export function workerMain(wt: WorkerThreadsModule, cp: ChildProcessModule, fs: FsModule, units: { nodeHost: typeof nodeHostUnit; engineFor(host: EngineHost): EngineLib }): void {
  const port = wt.parentPort;
  if (port === null) return;
  const host = units.nodeHost(cp, fs, (reply) => {
    // Samples for a sink on the main thread are handed over, not copied.
    if (reply.op === 'bridge' && reply.call === 'pcm') port.postMessage(reply, [reply.samples.buffer as ArrayBuffer]);
    else port.postMessage(reply);
  });
  const engine = units.engineFor(host).create(wt.workerData as EngineInit);
  port.on('message', (message: EngineMessage) => engine.handle(message));
}
