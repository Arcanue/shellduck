import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InlineSink, createSinkHooks, errorCode, fdWriter, isFatalWriteCode, writeAllSync, type WriterFailure } from './present-sink.js';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

const dirs: string[] = [];
function tempFile(): { file: string; fd: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sudocade-sink-'));
  dirs.push(dir);
  const file = path.join(dir, 'out');
  return { file, fd: fs.openSync(file, 'w') };
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('InlineSink', () => {
  it('writes raw bytes and frames in order and reports frames as written', () => {
    const got: string[] = [];
    const hooks = createSinkHooks();
    const written: number[] = [];
    hooks.onWritten = (id) => written.push(id);
    const sink = new InlineSink((b) => got.push(new TextDecoder().decode(b)), hooks);
    sink.writeRaw(bytes('A'));
    sink.submitFrame(bytes('F1'), 1);
    sink.writeRaw(bytes('B'));
    sink.submitFrame(bytes('F2'), 2);
    expect(got).toEqual(['A', 'F1', 'B', 'F2']);
    expect(written).toEqual([1, 2]);
    expect(sink.written()).toBe(2);
    expect(sink.reclaimLast()).toBe(false);
    expect(sink.backlogged).toBe(false);
  });

  it('reports failures: fatal ones stop all output, others only lose that write', async () => {
    const failures: WriterFailure[] = [];
    const hooks = createSinkHooks();
    hooks.onFailure = (f) => failures.push(f);
    let mode: 'ok' | 'again' | 'pipe' = 'ok';
    const got: string[] = [];
    const sink = new InlineSink((b) => {
      if (mode === 'again') throw Object.assign(new Error('busy'), { code: 'ENOSPC' });
      if (mode === 'pipe') throw Object.assign(new Error('gone'), { code: 'EPIPE' });
      got.push(new TextDecoder().decode(b));
    }, hooks);
    mode = 'again';
    sink.submitFrame(bytes('X'), 1);
    expect(failures).toEqual([{ code: 'ENOSPC', message: 'busy', fatal: false }]);
    expect(sink.written()).toBe(0);
    mode = 'ok';
    sink.submitFrame(bytes('Y'), 2);
    mode = 'pipe';
    sink.submitFrame(bytes('Z'), 3);
    expect(failures[1]).toMatchObject({ code: 'EPIPE', fatal: true });
    mode = 'ok';
    sink.submitFrame(bytes('W'), 4);
    sink.writeRaw(bytes('R'));
    await sink.close(bytes('T'));
    expect(got).toEqual(['Y']);
  });

  it('close writes the teardown, then nothing more', async () => {
    const got: string[] = [];
    const sink = new InlineSink((b) => got.push(new TextDecoder().decode(b)), createSinkHooks());
    await sink.close(bytes('bye'));
    sink.submitFrame(bytes('late'), 1);
    expect(got).toEqual(['bye']);
  });
});

describe('fd writes', () => {
  it('writeAllSync and fdWriter write every byte to a file descriptor', () => {
    const { file, fd } = tempFile();
    const big = new Uint8Array(300_000).map((_, i) => 0x61 + (i % 26));
    writeAllSync(fd, big);
    fdWriter(fd)(bytes('!'));
    fs.closeSync(fd);
    const back = fs.readFileSync(file);
    expect(back.length).toBe(300_001);
    expect(back[299_999]).toBe(big[299_999]);
    expect(String.fromCharCode(back[300_000]!)).toBe('!');
  });

  it('classifies errors', () => {
    expect(errorCode(Object.assign(new Error('x'), { code: 'EPIPE' }))).toBe('EPIPE');
    expect(errorCode(new Error('x'))).toBe('EIO');
    expect(errorCode(null)).toBe('EIO');
    expect(isFatalWriteCode('EPIPE')).toBe(true);
    expect(isFatalWriteCode('EBADF')).toBe(true);
    expect(isFatalWriteCode('ENOSPC')).toBe(false);
    let thrown: unknown;
    try {
      writeAllSync(987654, bytes('x'));
    } catch (err) {
      thrown = err;
    }
    expect(errorCode(thrown)).toBe('EBADF');
  });
});
