/**
 * Test helpers for the audio code: the fake players (child processes that take what a real player
 * takes and play nothing) as sink specs, and readers for what they recorded. Nothing here makes a
 * sound, and nothing here is shipped (the bundles never import `testing/`).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SinkSpec } from '../units/sinks.js';

const HERE = import.meta.dirname;

/** A PCM stream sink whose "player" is fake-pcm-sink.mjs. `flags` are its command-line flags. */
export function fakePcmSpec(log: string, flags: readonly string[] = [], options: { readonly leadMs?: number; readonly blockMs?: number; readonly ready?: string; readonly position?: 'none' | 'ffplay' | 'pw-cat'; readonly channels?: 1 | 2 } = {}): Extract<SinkSpec, { kind: 'process' }> {
  return {
    kind: 'process',
    id: 'fake-pcm',
    command: process.execPath,
    args: [join(HERE, 'fake-pcm-sink.mjs'), '--log', log, ...flags],
    rate: 48_000,
    channels: options.channels ?? 2,
    ...(options.leadMs !== undefined ? { leadMs: options.leadMs } : {}),
    ...(options.blockMs !== undefined ? { blockMs: options.blockMs } : {}),
    ...(options.ready !== undefined ? { ready: options.ready } : {}),
    ...(options.position !== undefined ? { position: options.position } : {}),
  };
}

/** A clip sink whose helper is fake-clip-helper.mjs. */
export function fakeHelperSpec(log: string, flags: readonly string[] = []): Extract<SinkSpec, { kind: 'clip-helper' }> {
  return { kind: 'clip-helper', id: 'fake-helper', command: process.execPath, args: [join(HERE, 'fake-clip-helper.mjs'), '--log', log, ...flags] };
}

/** The path of the fake one-clip player (it logs to SUDOCADE_FAKE_PLAYER_LOG). */
export const FAKE_CLIP_PLAYER = join(HERE, 'fake-clip-player.mjs');

/** What fake-pcm-sink.mjs has received so far. */
export interface FakePcmLog {
  readonly bytes: number;
  readonly nonZero: number;
  readonly chunks: number;
  readonly ended: boolean;
  readonly firstNonZero: number;
}

export function readPcmLog(file: string): FakePcmLog {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as FakePcmLog;
  } catch {
    return { bytes: 0, nonZero: 0, chunks: 0, ended: false, firstNonZero: -1 };
  }
}

/** The lines of an NDJSON file (the record sink's, or a fake helper's), or [] when it does not exist yet. */
export function readLines<T = Record<string, unknown>>(file: string): T[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T);
}

/** Waits until `check` returns something truthy, or throws after `timeoutMs`. */
export async function until<T>(check: () => T | undefined | null | false, timeoutMs = 4000, what = 'condition'): Promise<T> {
  const start = performance.now();
  for (;;) {
    const value = check();
    if (value !== undefined && value !== null && value !== false) return value;
    if (performance.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
