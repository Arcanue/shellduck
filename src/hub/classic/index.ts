/**
 * Classic games from the hub: a legacy Ink game run as `sudocade classic <id>` on the hub's terminal
 * (hub.md §9.4). The integrator wires `ClassicRunner` into src/hub/main.ts with the hub's terminal
 * session, its stdin, and quiesce/afterResume hooks around the presenter:
 *
 *   const runner = new ClassicRunner({ terminal: session, stdin: processStdin, quiesce, afterResume,
 *     writeRaw: (t) => session.io.write(t) }, nodeClassicDeps());
 *   const outcome = await runner.run({ legacyId, self, env, cwd, title });
 */

export {
  CLASSIC_ENV,
  CLASSIC_ID,
  ClassicRunner,
  classicArgv,
  sanitize,
  stderrDetail,
  type ClassicChild,
  type ClassicDeps,
  type ClassicHost,
  type ClassicLaunch,
  type ClassicOutcome,
  type SignalGuard,
  type SpawnChild,
} from './runner.js';
export { guardedSignals, nodeClassicDeps, processSignalGuard, processStdin, spawnInherited, type SignalTarget } from './node.js';
