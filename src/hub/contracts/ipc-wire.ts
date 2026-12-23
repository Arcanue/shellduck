/**
 * The transport layer of IPC v1, independent of the messages: the line cap, the NDJSON line
 * splitter and package version comparison. Re-exported by ipc.ts; import from there.
 */

import { utf8Length } from './home.js';

/** Longest line either side accepts, in UTF-8 bytes (newline excluded). */
export const MAX_LINE_BYTES = 64 * 1024;

// ─── Versions ────────────────────────────────────────────────────────────────────────────────────

/** Which side of a connection runs the newer package. */
export type UpgradeDirection = 'same' | 'client-newer' | 'hub-newer';

/**
 * Compares two semver strings (`1.2.3`, `0.3.0-alpha.1`): negative when `a` is older. A pre-release
 * is older than its release; pre-release parts compare numerically when both are numbers. Unparsable
 * versions compare equal to everything (never trigger a restart loop).
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa === undefined || pb === undefined) return 0;
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i]! - pb.core[i]!;
  if (pa.pre.length === 0 || pb.pre.length === 0) return pb.pre.length - pa.pre.length;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function parseSemver(v: string): { core: number[]; pre: string[] } | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (m === null) return undefined;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] === undefined ? [] : m[4].split('.') };
}

/** Which side is newer. */
export function upgradeDirection(clientVersion: string, hubVersion: string): UpgradeDirection {
  const c = compareVersions(clientVersion, hubVersion);
  return c > 0 ? 'client-newer' : c < 0 ? 'hub-newer' : 'same';
}

// ─── Lines ───────────────────────────────────────────────────────────────────────────────────────

/** Splits a byte-or-string stream into lines with a size cap. */
export interface LineSplitter {
  /** Feeds a chunk (decoded as UTF-8 text) and returns the complete lines it finished. */
  push(chunk: string): string[];
  /** True once a line went over the cap; the connection should be answered `too-large` and closed. */
  readonly overflow: boolean;
  /** Text after the last newline (an incomplete line). */
  readonly pending: string;
}

/** A LineSplitter for NDJSON (blank lines and a trailing '\r' are dropped). */
export function createLineSplitter(maxBytes: number = MAX_LINE_BYTES): LineSplitter {
  let buf = '';
  let overflow = false;
  return {
    push(chunk) {
      if (overflow) return [];
      buf += chunk;
      const lines: string[] = [];
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (utf8Length(line) > maxBytes) {
          overflow = true;
          buf = '';
          return lines;
        }
        if (line.trim() !== '') lines.push(line);
        nl = buf.indexOf('\n');
      }
      if (utf8Length(buf) > maxBytes) {
        overflow = true;
        buf = '';
      }
      return lines;
    },
    get overflow() {
      return overflow;
    },
    get pending() {
      return buf;
    },
  };
}
