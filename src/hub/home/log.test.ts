import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { utf8Length } from '../contracts/home.js';
import { makeTempHome, type TempHome } from '../ipc/testing/helpers.js';
import { createLogWriter, cutUtf8, formatLogLine } from './log.js';

let home: TempHome | undefined;

afterEach(async () => {
  await home?.cleanup();
  home = undefined;
});

const TOKEN = 'a'.repeat(64);

describe('formatLogLine', () => {
  it('redacts tokens, keys and secret fields, and removes control characters', () => {
    const line = formatLogLine(0, 'warn', `token ${TOKEN} key sk-abcdefghijklmnopqrstuv bearer: Bearer abc.def.ghi \u001b[31mred\u202e`, {
      token: TOKEN,
      apiKey: 'x',
      nested: { cookie: 'c', ok: `fine ${TOKEN}` },
    });
    expect(line.startsWith('1970-01-01T00:00:00.000Z WARN  ')).toBe(true);
    expect(line.endsWith('\n')).toBe(true);
    expect(line).not.toContain(TOKEN);
    expect(line).not.toContain('sk-abc');
    expect(line).not.toContain('abc.def.ghi');
    expect(line).not.toContain('\u001b');
    expect(line).not.toContain('\u202e');
    expect(line).toContain('"token":"[redacted]"');
    expect(line).toContain('"apiKey":"[redacted]"');
    expect(line).toContain('"cookie":"[redacted]"');
    expect(line).toContain('fine [token]');
  });

  it('caps a line in bytes, never splitting a character', () => {
    const line = formatLogLine(0, 'info', '🦆'.repeat(5_000), undefined, 200);
    expect(utf8Length(line)).toBeLessThanOrEqual(201);
    expect(line.endsWith('…\n')).toBe(true);
    expect(line).not.toContain('\ufffd');
  });

  it('cuts UTF-8 by bytes', () => {
    expect(cutUtf8('abc', 3)).toBe('abc');
    expect(cutUtf8('abcdef', 5)).toBe('ab…');
    expect(cutUtf8('ééé', 5)).toBe('é…');
    expect(cutUtf8('abc', 2)).toBe('');
  });
});

describe('createLogWriter', () => {
  it('appends lines in order with mode 0600 and filters by level', async () => {
    home = await makeTempHome('sudocade-log-');
    await mkdir(home.paths.log, { recursive: true });
    let t = 0;
    const log = createLogWriter({ path: home.paths.hubLog, now: () => ++t, minLevel: 'info' });
    log.debug('hidden');
    log.info('one');
    log.warn('two', { n: 2 });
    log.error(`three ${TOKEN}`);
    await log.flush();
    const text = await readFile(home.paths.hubLog, 'utf8');
    const lines = text.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/INFO  one$/);
    expect(lines[1]).toMatch(/WARN  two \{"n":2\}$/);
    expect(lines[2]).toMatch(/ERROR three \[token\]$/);
    if (process.platform !== 'win32') expect((await stat(home.paths.hubLog)).mode & 0o777).toBe(0o600);
    await log.close();
    log.info('after close');
    await log.flush();
    expect(await readFile(home.paths.hubLog, 'utf8')).toBe(text);
  });

  it('rotates past maxBytes and keeps `keep` old files', async () => {
    home = await makeTempHome('sudocade-log-');
    await mkdir(home.paths.log, { recursive: true });
    const log = createLogWriter({ path: home.paths.hubLog, now: () => 0, maxBytes: 400, keep: 2 });
    for (let i = 0; i < 60; i++) {
      log.info(`line ${i} ${'x'.repeat(40)}`);
      if (i % 7 === 0) await log.flush();
    }
    await log.flush();
    const names = (await readdir(home.paths.log)).sort();
    expect(names).toEqual(['hub.log', 'hub.log.1', 'hub.log.2']);
    for (const n of names) expect((await stat(`${home.paths.log}/${n}`)).size).toBeLessThanOrEqual(400);
    const newest = await readFile(home.paths.hubLog, 'utf8');
    expect(newest).toContain('line 59 ');
    expect(log.dropped).toBe(0);
  });

  it('never throws when the directory is missing (lines are dropped and counted)', async () => {
    home = await makeTempHome('sudocade-log-');
    const log = createLogWriter({ path: home.paths.hubLog });
    log.info('lost');
    await log.flush();
    expect(log.dropped).toBe(1);
  });
});
