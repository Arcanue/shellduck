/**
 * Assertions for harness tests. They throw `HarnessAssertionError` with a readable report (the
 * expected and actual region side by side, the restore problems with the tail of the output), so
 * vitest shows what the screen looked like rather than "expected false to be true". No vitest
 * import: the same helpers work from scripts.
 */

import type { Rect } from '../contracts/geometry.js';
import { checkRestore, type RestoreOptions, type RestoreReport } from './restore.js';
import type { Recording } from './recording.js';
import type { ScreenSnapshot } from './screen.js';

/** A harness assertion failed. */
export class HarnessAssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HarnessAssertionError';
  }
}

/** Result of comparing two regions. */
export interface RegionDiff {
  readonly equal: boolean;
  /** Zero-based rows (relative to the region) that differ. */
  readonly rows: readonly number[];
  /** A side-by-side report of the differing rows ('' when equal). */
  readonly report: string;
}

function normalize(lines: readonly string[] | string, width: number, height: number): string[] {
  const arr = typeof lines === 'string' ? lines.split('\n') : [...lines];
  const out: string[] = [];
  for (let y = 0; y < height; y++) out.push((arr[y] ?? '').padEnd(width));
  return out;
}

/** Compares two lists of lines (padded to the region width, so trailing spaces never matter). */
export function diffLines(expected: readonly string[] | string, actual: readonly string[] | string, width: number): RegionDiff {
  const exp = typeof expected === 'string' ? expected.split('\n') : expected;
  const height = Math.max(exp.length, typeof actual === 'string' ? actual.split('\n').length : actual.length);
  const e = normalize(expected, width, height);
  const a = normalize(actual, width, height);
  const rows: number[] = [];
  for (let y = 0; y < height; y++) if (e[y]!.trimEnd() !== a[y]!.trimEnd()) rows.push(y);
  if (rows.length === 0) return { equal: true, rows, report: '' };
  const lines = [`${rows.length} of ${height} rows differ:`];
  for (const y of rows) {
    lines.push(`  row ${y}`);
    lines.push(`    expected │${e[y]}│`);
    lines.push(`    actual   │${a[y]}│`);
  }
  return { equal: false, rows, report: lines.join('\n') };
}

/** Compares the same region of two screens. */
export function compareRegions(a: ScreenSnapshot, b: ScreenSnapshot, region: Rect): RegionDiff {
  return diffLines(a.region(region), b.region(region), region.width);
}

/**
 * Asserts that a region of the screen shows `expected` (a string with '\n' between rows, or one
 * string per row). Trailing spaces are ignored.
 */
export function expectRegion(screen: ScreenSnapshot, region: Rect, expected: readonly string[] | string): void {
  const d = diffLines(expected, screen.region(region), region.width);
  if (!d.equal) {
    throw new HarnessAssertionError(`region ${region.x},${region.y} ${region.width}×${region.height} does not match.\n${d.report}`);
  }
}

/** Asserts that two screens are identical in a region (e.g. before and after a resize round trip). */
export function expectSameRegion(a: ScreenSnapshot, b: ScreenSnapshot, region: Rect): void {
  const d = compareRegions(a, b, region);
  if (!d.equal) throw new HarnessAssertionError(`screens differ in region ${region.x},${region.y} ${region.width}×${region.height}.\n${d.report}`);
}

/** Asserts that the screen shows `text` somewhere. */
export function expectText(screen: ScreenSnapshot, text: string | RegExp): void {
  if (!screen.contains(text)) {
    throw new HarnessAssertionError(`screen does not show ${String(text)}. Screen:\n${screen.text()}`);
  }
}

/** Asserts the terminal was restored at exit (see restore.ts); returns the report. */
export function expectRestored(input: Recording | Uint8Array, opts?: RestoreOptions): RestoreReport {
  const report = checkRestore(input, opts);
  if (!report.ok) {
    throw new HarnessAssertionError(
      `the terminal was not restored:\n${report.problems.map((p) => `  - ${p}`).join('\n')}\nlast output bytes:\n  ${report.tail}`,
    );
  }
  return report;
}

/** Asserts the app never sent anything the impersonated terminal would print as garbage. */
export function expectNoViolations(rec: Recording): void {
  const v = rec.events.filter((e) => e.type === 'violation');
  if (v.length > 0) {
    const lines = v.map((e) => (e.type === 'violation' ? `  - ${e.what.toUpperCase()} at ${e.t} ms: ${JSON.stringify(e.detail)}` : ''));
    throw new HarnessAssertionError(`${v.length} protocol violation(s) for profile ${rec.start.profile}:\n${lines.join('\n')}`);
  }
}
