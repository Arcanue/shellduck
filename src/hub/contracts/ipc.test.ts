import { describe, expect, it } from 'vitest';
import { capSessionSummaries, IPC_LIMITS, LAUNCHER_RESTART_LIMIT, toSessionSummary, type SessionSummary, type StatusReport } from './ipc.js';
import { countSessions } from './sessions.js';
import {
  compareVersions,
  createLineSplitter,
  encodeLine,
  errorResponse,
  HUB_OPS,
  HUB_PROTOCOL_VERSION,
  makeRequest,
  MAX_LINE_BYTES,
  okResponse,
  parseHubInfo,
  parseRequest,
  parseServerMessage,
  upgradeDirection,
} from './ipc.js';

const TOKEN = 'a'.repeat(64);
const base = { id: 'r1', token: TOKEN };
const line = (o: unknown): string => JSON.stringify(o);

describe('requests', () => {
  it('round-trips every op through encode and parse', () => {
    const requests = [
      makeRequest('hello', { client: 'sudocade-open', version: '0.3.0' }, base),
      makeRequest('focus', { from: 'claude', session: 's-1' }, base),
      makeRequest('focus', { from: 'codex', game: 'cloud-hopper' }, base),
      makeRequest('open', { from: 'shell', game: 'snake' }, base),
      makeRequest('pause', { reason: 'session-jump' }, base),
      makeRequest('status', {}, base),
      makeRequest('subscribe', { topics: ['sessions', 'game'] }, base),
      makeRequest('sessions-changed', { agent: 'codex', session: 'th_1' }, base),
      makeRequest('restart', { reason: 'upgrade', clientVersion: '0.3.1' }, base),
      makeRequest('quit', { force: true }, base),
    ];
    expect(new Set(requests.map((r) => r.op))).toEqual(new Set(HUB_OPS));
    for (const r of requests) {
      const encoded = encodeLine(r);
      expect(encoded.endsWith('\n')).toBe(true);
      expect(parseRequest(encoded.trimEnd())).toEqual({ ok: true, request: r });
    }
  });

  it('rejects malformed input with the right codes', () => {
    expect(parseRequest('nope')).toMatchObject({ ok: false, id: null, error: { code: 'bad-request' } });
    expect(parseRequest(line({ v: 1, op: 'status', token: TOKEN }))).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    expect(parseRequest(line({ v: 1, id: 'x', op: 'status', token: 'short' }))).toMatchObject({ ok: false, id: 'x', error: { code: 'unauthorized' } });
    expect(parseRequest(line({ v: 1, id: 'x', op: 'dance', token: TOKEN }))).toMatchObject({ error: { code: 'unknown-op' } });
    expect(parseRequest(line({ v: 1, id: 'x', op: 'open', token: TOKEN, from: 'shell' }))).toMatchObject({ error: { code: 'bad-request' } });
    expect(parseRequest(line({ v: 1, id: 'x', op: 'open', token: TOKEN, from: 'shell', game: '../x' }))).toMatchObject({ error: { code: 'bad-request' } });
    expect(parseRequest(line({ v: 1, id: 'x', op: 'focus', token: TOKEN, from: 'browser' }))).toMatchObject({ error: { code: 'bad-request' } });
    expect(parseRequest(line({ v: 1, id: 'x', op: 'subscribe', token: TOKEN, topics: ['everything'] }))).toMatchObject({ error: { code: 'bad-request' } });
    expect(parseRequest('x'.repeat(MAX_LINE_BYTES + 1))).toMatchObject({ error: { code: 'too-large' } });
  });

  it('answers version-mismatch except for frozen ops', () => {
    const future = { v: 2, id: 'x', token: TOKEN };
    expect(parseRequest(line({ ...future, op: 'status' }), { version: '0.3.0' })).toMatchObject({ ok: false, error: { code: 'version-mismatch', protocol: HUB_PROTOCOL_VERSION, hubVersion: '0.3.0' } });
    expect(parseRequest(line({ ...future, op: 'hello', client: 'c', version: '9.0.0' })).ok).toBe(true);
    expect(parseRequest(line({ ...future, op: 'restart', reason: 'upgrade' })).ok).toBe(true);
    expect(parseRequest(line({ ...future, op: 'quit' })).ok).toBe(true);
  });

  it('drops unknown fields', () => {
    const r = parseRequest(line({ v: 1, id: 'x', op: 'status', token: TOKEN, evil: true }));
    expect(r.ok && Object.keys(r.request).sort()).toEqual(['id', 'op', 'token', 'v']);
  });
});

describe('server messages', () => {
  it('parses responses and events', () => {
    const ok = okResponse<'quit'>('r1', { quitting: true });
    expect(parseServerMessage(encodeLine(ok).trimEnd())).toEqual({ kind: 'response', response: ok });
    const err = errorResponse(null, 'unauthorized', 'bad token');
    expect(parseServerMessage(line(err))).toEqual({ kind: 'response', response: err });
    expect(parseServerMessage(line({ v: 1, event: 'hub-closing', reason: 'restart' }))?.kind).toBe('event');
    expect(parseServerMessage(line({ v: 1, event: 'party' }))).toBeUndefined();
    expect(parseServerMessage('[]')).toBeUndefined();
    expect(parseServerMessage(line({ v: 1, id: 'x', ok: false, error: 'nope' }))).toBeUndefined();
  });

  it('refuses to encode an oversized message', () => {
    expect(() => encodeLine(makeRequest('hello', { client: 'x'.repeat(MAX_LINE_BYTES), version: '1.0.0' }, base))).toThrow(RangeError);
  });
});

describe('line splitter', () => {
  it('splits across chunks and drops blank lines', () => {
    const s = createLineSplitter(100);
    expect(s.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(s.push(':2}\r\n\n')).toEqual(['{"b":2}']);
    expect(s.pending).toBe('');
  });

  it('flags overflow, complete or partial', () => {
    const s = createLineSplitter(8);
    expect(s.push('123456789\nok\n')).toEqual([]);
    expect(s.overflow).toBe(true);
    expect(s.push('more\n')).toEqual([]);
    const p = createLineSplitter(8);
    p.push('1234567890');
    expect(p.overflow).toBe(true);
  });

  it('counts bytes, not UTF-16 units', () => {
    const s = createLineSplitter(4);
    expect(s.push('éé\n')).toEqual(['éé']);
    expect(s.push('ééé\n')).toEqual([]);
    expect(s.overflow).toBe(true);
  });
});

describe('versions', () => {
  it('compares semver with pre-releases', () => {
    expect(compareVersions('0.3.0', '0.3.0')).toBe(0);
    expect(compareVersions('0.3.1', '0.3.0')).toBeGreaterThan(0);
    expect(compareVersions('0.3.0-alpha.0', '0.3.0')).toBeLessThan(0);
    expect(compareVersions('0.3.0-alpha.2', '0.3.0-alpha.10')).toBeLessThan(0);
    expect(compareVersions('0.3.0-alpha', '0.3.0-alpha.1')).toBeLessThan(0);
    expect(compareVersions('1.0.0-1', '1.0.0-beta')).toBeLessThan(0);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('garbage', '1.0.0')).toBe(0);
    expect(upgradeDirection('0.4.0', '0.3.9')).toBe('client-newer');
    expect(upgradeDirection('0.3.0', '0.3.0')).toBe('same');
    expect(upgradeDirection('0.2.0', '0.3.0')).toBe('hub-newer');
  });
});

describe('hub.json', () => {
  const info = { v: 1, pid: 4321, startedAt: 1, version: '0.3.0', protocol: 1, token: TOKEN, endpoint: '/x/run/hub.sock', platform: 'darwin', title: 'Sudocade', appId: 'dev.sudocade.hub', terminal: { program: 'ghostty', tty: '/dev/ttys003', junk: 1 } };

  it('validates and normalizes', () => {
    expect(parseHubInfo(info)).toEqual({ ...info, terminal: { program: 'ghostty', tty: '/dev/ttys003' } });
    expect(parseHubInfo({ ...info, token: 'x' })).toBeUndefined();
    expect(parseHubInfo({ ...info, pid: 0 })).toBeUndefined();
    expect(parseHubInfo({ ...info, v: 2 })).toBeUndefined();
    expect(parseHubInfo('x')).toBeUndefined();
  });
});

describe('session summaries', () => {
  it('summarises a view with cleaned text', () => {
    const s = toSessionSummary({
      key: 'claude-c1',
      shown: 'needs-permission',
      seen: false,
      hidden: false,
      precision: 'tab',
      record: { v: 1, agent: 'claude', id: 'c1', seq: 2, state: 'needs-permission', since: 1, cwd: '/w/api\u202E', env: {}, source: 'mod', title: 't\u001b[2J', waitingFor: 'permission to use Bash' },
    });
    expect(s).toEqual({ key: 'claude-c1', agent: 'claude', id: 'c1', state: 'needs-permission', since: 1, project: 'api', seen: false, title: 't [2J', waitingFor: 'permission to use Bash', precision: 'tab' });
  });

  it('cuts a long list so the reply still fits one line', () => {
    const one: SessionSummary = { key: 'k', agent: 'claude', id: 'i', state: 'idle', since: 0, project: 'p', seen: true, title: '🦆'.repeat(200), waitingFor: 'x'.repeat(200) };
    const list = Array.from({ length: 200 }, (_, i) => ({ ...one, key: `k${i}` }));
    const capped = capSessionSummaries(list);
    expect(capped.truncated).toBe(true);
    expect(capped.list.length).toBeGreaterThan(10);
    const report: StatusReport = { v: 1, hub: { running: false }, sessions: { counts: countSessions([]), list: capped.list, truncated: true } };
    expect(() => encodeLine(okResponse<'status'>('1', report))).not.toThrow();
    expect(capSessionSummaries(list.slice(0, 2))).toEqual({ list: list.slice(0, 2), truncated: false });
  });

  it('keeps the limits sane', () => {
    expect(IPC_LIMITS.maxSubscribers).toBeLessThan(IPC_LIMITS.maxConnections);
    expect(LAUNCHER_RESTART_LIMIT.max).toBeGreaterThan(0);
  });
});
