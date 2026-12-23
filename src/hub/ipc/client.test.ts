// The client side: connect failures, requests and their failures, the token race, hub.json.
// Runs against the endpoint of this platform (a Unix socket in the temp home; on Windows the named
// pipe derived from it).
//
// Skipped on Windows (`skipIf(!posix)`), because the thing under test does not exist there:
// - directory modes and symbolic links: "tightens a loose socket directory of ours, and denies a
//   symlink";
// - a Unix socket in another directory than the computed one, with its chmod and symlink checks:
//   "the endpoint run/hub.json names" (on Windows the endpoint is always the one pipe name).
// The 0600 mode of hub.json is asserted on POSIX only, inside a test that otherwise runs everywhere.
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeLine, MAX_LINE_BYTES, type HubInfo } from '../contracts/ipc.js';
import { createAtomicWriter, ensureHome } from '../home/index.js';
import { callHub, connectHub, requestAuthorized } from './client.js';
import { connectFailureOf } from './endpoint.js';
import { createHubToken, readHubInfo, removeHubInfo, tokensEqual, writeHubInfo } from './hub-info.js';
import { startHubServer, type HubServer } from './server.js';
import { fakeHandler, makeTempHome, tokenOf, type TempHome } from './testing/helpers.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;
const closers: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  await home?.cleanup();
  home = undefined;
});

async function hub(h: TempHome, version = '0.3.0'): Promise<HubServer> {
  const r = await startHubServer({ paths: h.paths, platform: process.platform, version, handler: fakeHandler(version) });
  if (r.kind !== 'started') throw new Error(r.kind);
  closers.push(() => r.server.close());
  return r.server;
}

/** A fake "hub" on the endpoint that runs `onLine` for each line it gets. */
async function fakeHub(h: TempHome, onLine: (line: string, socket: Socket) => void): Promise<Server> {
  await ensureHome(h.paths, h.owner);
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let buf = '';
    socket.on('error', () => undefined);
    socket.on('data', (d: string) => {
      buf += d;
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        onLine(buf.slice(0, nl), socket);
        buf = buf.slice(nl + 1);
        nl = buf.indexOf('\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(h.paths.endpoint.path, resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const s of sockets) s.destroy();
      }),
  );
  return server;
}

const info = (token: string, extra: Partial<HubInfo> = {}): HubInfo => ({
  v: 1,
  pid: process.pid,
  startedAt: 1,
  version: '0.3.0',
  protocol: 1,
  token,
  endpoint: '/x',
  platform: process.platform,
  title: 'Ducky Games',
  appId: 'dev.ducky.hub',
  terminal: {},
  ...extra,
});

describe('connect failures', () => {
  it('maps errno codes', () => {
    expect(connectFailureOf('ECONNREFUSED')).toBe('refused');
    expect(connectFailureOf('ENOTSOCK')).toBe('refused');
    expect(connectFailureOf('EACCES')).toBe('denied');
    expect(connectFailureOf('EAGAIN')).toBe('timeout');
    expect(connectFailureOf('EBUSY')).toBe('timeout');
    expect(connectFailureOf('ENOENT')).toBe('absent');
    expect(connectFailureOf(undefined)).toBe('absent');
  });

  it('says absent when nothing listens: with no home, and with a home no hub runs in', async () => {
    const h = (home = await makeTempHome());
    expect(await connectHub(h.paths.endpoint, h.owner)).toMatchObject({ ok: false, reason: 'absent' });
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner })).toEqual({ kind: 'unreachable', reason: 'absent' });
    await ensureHome(h.paths, h.owner);
    expect(await connectHub(h.paths.endpoint, h.owner)).toMatchObject({ ok: false, reason: 'absent' });
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner })).toEqual({ kind: 'unreachable', reason: 'absent' });
  });

  // RT-03: a loose run/ of our own (0777 after a backup restore) made every client fail with "belongs
  // to someone else". It is tightened now; only a symlink or a foreign owner is denied.
  it.skipIf(!posix)('says absent with no home, tightens a loose socket directory of ours, and denies a symlink', async () => {
    const h = (home = await makeTempHome());
    expect(await connectHub(h.paths.endpoint, h.owner)).toMatchObject({ ok: false, reason: 'absent' });
    await ensureHome(h.paths, h.owner);
    expect(await connectHub(h.paths.endpoint, h.owner)).toMatchObject({ ok: false, reason: 'absent' });
    await chmod(h.paths.run, 0o777);
    expect(await connectHub(h.paths.endpoint, h.owner)).toMatchObject({ ok: false, reason: 'absent' });
    expect((await stat(h.paths.run)).mode & 0o777).toBe(0o700);
    await chmod(h.paths.run, 0o755);
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner })).toEqual({ kind: 'unreachable', reason: 'absent' });
    expect((await stat(h.paths.run)).mode & 0o777).toBe(0o700);
    // A symlink in its place is never followed nor tightened.
    const real = join(h.dir, 'elsewhere');
    await mkdir(real, { mode: 0o777 });
    await chmod(real, 0o777);
    await rm(h.paths.run, { recursive: true });
    await symlink(real, h.paths.run);
    expect(await connectHub(h.paths.endpoint, h.owner)).toMatchObject({ ok: false, reason: 'denied' });
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner })).toEqual({ kind: 'unreachable', reason: 'denied' });
    expect((await stat(real)).mode & 0o777).toBe(0o777);
    // A directory owned by someone else (simulated: an owner with another uid) is denied as well.
    await rm(h.paths.run);
    await mkdir(h.paths.run, { mode: 0o700 });
    expect(await connectHub(h.paths.endpoint, { ...h.owner, uid: (h.owner.uid ?? 0) + 1 })).toMatchObject({ ok: false, reason: 'denied' });
  });
});

describe('requests', () => {
  it('calls a real hub', async () => {
    const h = (home = await makeTempHome());
    await hub(h);
    const r = await callHub('hello', { client: 'test', version: '0.3.0' }, { paths: h.paths, owner: h.owner });
    expect(r).toMatchObject({ kind: 'ok', result: { hubVersion: '0.3.0', upgrade: 'same' } });
  });

  it('times out a hub that never answers, and reports a hub that hangs up', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    await writeHubInfo(h.paths, info(createHubToken()), createAtomicWriter());
    let mode: 'silent' | 'hangup' = 'silent';
    await fakeHub(h, (_line, socket) => {
      if (mode === 'hangup') socket.destroy();
    });
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner, timeoutMs: 100 })).toMatchObject({ kind: 'error', code: 'timeout' });
    mode = 'hangup';
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner, timeoutMs: 1000 })).toMatchObject({ kind: 'error', code: 'closed' });
  });

  it('matches replies by id, ignores junk, delivers events, and fails everything on an id-less error', async () => {
    const h = (home = await makeTempHome());
    const token = createHubToken();
    await ensureHome(h.paths, h.owner);
    await writeHubInfo(h.paths, info(token), createAtomicWriter());
    const seen: string[] = [];
    await fakeHub(h, (line, socket) => {
      const req = JSON.parse(line) as { id: string; op: string };
      seen.push(req.op);
      if (req.op === 'status') {
        socket.write('garbage\n{"v":1}\n');
        socket.write(encodeLine({ v: 1, event: 'hub-closing', reason: 'quit' }));
        socket.write(encodeLine({ v: 1, id: req.id, ok: true, result: { v: 1 } as never }));
      }
      if (req.op === 'pause') socket.write(encodeLine({ v: 1, id: null, ok: false, error: { code: 'bad-request', message: 'not JSON' } }));
    });
    const c = await connectHub(h.paths.endpoint, h.owner);
    if (!c.ok) throw new Error(c.reason);
    const events: string[] = [];
    c.connection.onEvent((e) => events.push(e.event));
    expect(await c.connection.request('status', {}, { token, timeoutMs: 1000 })).toEqual({ ok: true, result: { v: 1 } });
    expect(events).toEqual(['hub-closing']);
    const a = c.connection.request('focus', { from: 'shell' }, { token, timeoutMs: 1000 });
    const b = c.connection.request('pause', {}, { token, timeoutMs: 1000 });
    expect(await a).toMatchObject({ ok: false, code: 'bad-request' });
    expect(await b).toMatchObject({ ok: false, code: 'bad-request' });
    c.connection.close();
    await c.connection.done;
    expect(await c.connection.request('status', {}, { token, timeoutMs: 1000 })).toMatchObject({ ok: false, code: 'closed' });
  });

  it('drops a hub that sends a line over the limit', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    await writeHubInfo(h.paths, info(createHubToken()), createAtomicWriter());
    await fakeHub(h, (_line, socket) => socket.write(`${'x'.repeat(MAX_LINE_BYTES + 1)}\n`));
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner, timeoutMs: 2000 })).toMatchObject({ kind: 'error', code: 'internal' });
  });

  it('waits for the token of a hub that just bound, and retries a stale one', async () => {
    const h = (home = await makeTempHome());
    await hub(h);
    const real = await readFile(h.paths.hubInfo, 'utf8');
    // hub.json not written yet: retried until it appears.
    await rm(h.paths.hubInfo);
    setTimeout(() => void writeFile(h.paths.hubInfo, real), 120);
    const late = await callHub('status', {}, { paths: h.paths, owner: h.owner, tokenWaitMs: 2000 });
    expect(late.kind).toBe('ok');
    // An old hub's token: unauthorized, retried with the new one.
    await writeFile(h.paths.hubInfo, JSON.stringify(info(createHubToken())));
    setTimeout(() => void writeFile(h.paths.hubInfo, real), 120);
    expect((await callHub('status', {}, { paths: h.paths, owner: h.owner, tokenWaitMs: 2000 })).kind).toBe('ok');
    // …but not forever.
    await writeFile(h.paths.hubInfo, JSON.stringify(info(createHubToken())));
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner, tokenWaitMs: 150 })).toMatchObject({ kind: 'error', code: 'unauthorized' });
    await rm(h.paths.hubInfo);
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner, tokenWaitMs: 0 })).toMatchObject({ kind: 'error', code: 'unauthorized' });
  });

  it('keeps the connection after a successful authorized request', async () => {
    const h = (home = await makeTempHome());
    await hub(h);
    const r = await requestAuthorized('status', {}, { paths: h.paths, connect: () => connectHub(h.paths.endpoint, h.owner), timeoutMs: 1000 });
    expect(r.call.kind).toBe('ok');
    expect(r.connection?.closed).toBe(false);
    const again = await r.connection?.request('hello', { client: 't', version: '0.3.0' }, { token: await tokenOf(h.paths), timeoutMs: 1000 });
    expect(again?.ok).toBe(true);
    r.connection?.close();
  });
});

describe('run/hub.json', () => {
  it('round-trips with mode 0600 and is removed only by its own hub', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    const token = createHubToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    await writeHubInfo(h.paths, info(token), createAtomicWriter());
    if (posix) expect((await stat(h.paths.hubInfo)).mode & 0o777).toBe(0o600);
    expect(await readHubInfo(h.paths)).toEqual(info(token));
    expect(await removeHubInfo(h.paths, createHubToken())).toBe(false);
    expect(await readHubInfo(h.paths)).toBeDefined();
    expect(await removeHubInfo(h.paths, token)).toBe(true);
    expect(await readHubInfo(h.paths)).toBeUndefined();
  });

  it('ignores junk and compares tokens safely', async () => {
    const h = (home = await makeTempHome());
    await mkdir(h.paths.run, { recursive: true });
    await writeFile(h.paths.hubInfo, '{"v":1,"token":"short"}');
    expect(await readHubInfo(h.paths)).toBeUndefined();
    await writeFile(h.paths.hubInfo, 'x'.repeat(100_000));
    expect(await readHubInfo(h.paths)).toBeUndefined();
    const t = createHubToken();
    expect(tokensEqual(t, t)).toBe(true);
    expect(tokensEqual(t, createHubToken())).toBe(false);
    expect(tokensEqual(t, t.slice(1))).toBe(false);
    expect(tokensEqual('', '')).toBe(false);
  });
});

// RT-21: a hub started with another environment (Linux: XDG_RUNTIME_DIR set or not) binds where
// this client does not look; run/hub.json names its endpoint, so the client finds it there, and a
// second hub sees it as running. Only a private, user-owned directory is trusted.
describe.skipIf(!posix)('the endpoint run/hub.json names', () => {
  it('is used when the computed endpoint is absent, and ignored in a loose or symlinked directory', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    const altDir = join(h.dir, 'xdg');
    await mkdir(altDir, { mode: 0o700 });
    const endpoint = { kind: 'unix', path: join(altDir, 'hub.sock'), dir: altDir, fallback: false } as const;
    const r = await startHubServer({ paths: { ...h.paths, endpoint }, endpoint, platform: process.platform, version: '0.3.0', handler: fakeHandler(), ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}) });
    if (r.kind !== 'started') throw new Error(r.kind);
    const started = r.server;
    closers.push(() => started.close());
    expect(JSON.parse(await readFile(h.paths.hubInfo, 'utf8')).endpoint).toBe(endpoint.path);
    // The computed endpoint (run/hub.sock) is absent: the client follows hub.json.
    expect(await connectHub(h.paths.endpoint, h.owner)).toMatchObject({ ok: false, reason: 'absent' });
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner })).toMatchObject({ kind: 'ok' });
    // A second hub with the computed paths finds the first one instead of binding beside it.
    const second = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler(), ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}) });
    expect(second.kind).toBe('duplicate');
    // A loose directory is not trusted (anyone could have put a socket there).
    await chmod(altDir, 0o777);
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner })).toEqual({ kind: 'unreachable', reason: 'absent' });
    await chmod(altDir, 0o700);
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner })).toMatchObject({ kind: 'ok' });
    // Nor is a hub.json naming a socket through a symlinked directory.
    const link = join(h.dir, 'link');
    await symlink(altDir, link);
    const info = JSON.parse(await readFile(h.paths.hubInfo, 'utf8')) as HubInfo;
    await writeFile(h.paths.hubInfo, JSON.stringify({ ...info, endpoint: join(link, 'hub.sock') }), { mode: 0o600 });
    expect(await callHub('status', {}, { paths: h.paths, owner: h.owner, tokenWaitMs: 100 })).toEqual({ kind: 'unreachable', reason: 'absent' });
  });
});
