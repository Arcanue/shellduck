/**
 * Puts the audio units together, the same way in every thread.
 *
 * The engine runs on a worker thread, and the worker is started from source text (`eval: true`), as
 * the presenter's writer worker is (src/engine/render/writer-worker.ts explains why: one bundle, no
 * second entry file, the same under tsx, vitest, the tsdown bundles and Bun). So every piece of the
 * engine is a **unit**: one function that references nothing outside its own body and receives the
 * other units as arguments. `unitsSource()` is the text that builds them all; the worker evaluates
 * it, and so does `loadUnits()` in this thread (the tests, `AudioSinkProvider.open()` and the tools),
 * so there is exactly one way the units ever run and a unit that reaches for a module binding fails
 * in the tests, not in a user's worker.
 *
 * Data (cue patches, moods, the music pack's index) never rides in the source: it goes through
 * `workerData` or messages.
 */

import { dspUnit, type DspLib } from './dsp.js';
import { engineUnit, type EngineHost, type EngineLib } from './engine.js';
import { mixerUnit, type MixerLib } from './mixer.js';
import { musicUnit, type MusicLib } from './music.js';
import { sinksUnit, type SinkHost, type SinksLib } from './sinks.js';
import { nodeHostUnit, workerMain } from './worker.js';

/** Every unit, built. The sinks and the engine are built for a host (Node, or a test's). */
export interface AudioUnits {
  readonly dsp: DspLib;
  readonly music: MusicLib;
  readonly mixer: MixerLib;
  sinksFor(host: SinkHost): SinksLib;
  engineFor(host: EngineHost): EngineLib;
  readonly nodeHost: typeof nodeHostUnit;
}

/**
 * What the eval'd text starts with: strict mode, and `__name`, the helper esbuild-based runners (tsx)
 * insert into function bodies to keep their names. A plain string, so no tool rewrites it.
 */
export const UNITS_PRELUDE = `'use strict';\nvar __name = (fn) => fn;\n`;

const text = (unit: (...args: never[]) => unknown): string => `(${unit.toString()})`;

/** The statements that build every unit and return them. */
export function unitsSource(): string {
  return [
    `const dsp = ${text(dspUnit)}();`,
    `const music = ${text(musicUnit)}(dsp);`,
    `const mixer = ${text(mixerUnit)}(dsp, music);`,
    `const sinksUnit = ${text(sinksUnit)};`,
    `const engineUnit = ${text(engineUnit)};`,
    `const nodeHost = ${text(nodeHostUnit)};`,
    'const sinksFor = (host) => sinksUnit(host);',
    'const engineFor = (host) => engineUnit(dsp, music, mixer, sinksUnit(host), host);',
    'return { dsp, music, mixer, sinksFor, engineFor, nodeHost };',
  ].join('\n');
}

/** The audio worker's whole source: the units, then `workerMain` with the Node modules it needs. */
export function workerSource(): string {
  return `${UNITS_PRELUDE}const units = (function () {\n${unitsSource()}\n})();\n${text(workerMain)}(require('node:worker_threads'), require('node:child_process'), require('node:fs'), units);\n`;
}

let loaded: AudioUnits | undefined;

/** The units, built in this thread from their source text (once). */
export function loadUnits(): AudioUnits {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- our own source text, the same text the worker evaluates.
  loaded ??= new Function(`${UNITS_PRELUDE}${unitsSource()}`)() as AudioUnits;
  return loaded;
}
