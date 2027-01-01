// The hub server over its real endpoint in temporary homes: the lock, the protocol and its limits.
// The endpoint is the one `sudocadePaths` derives for this platform from the temp SUDOCADE_HOME: a Unix
// socket in the home's run/ on macOS and Linux, the named pipe `\\.\pipe\sudocade-<hash>` on
// Windows (the hash covers the user and the home, so every test home has its own pipe).
//
// Skipped on Windows (`it.skipIf(!posix)`), because the thing under test does not exist there:
// - file modes: the 0600 socket and hub.json and the 0700 run/ ("binds a 0600 socket …");
// - symbolic links: "refuses a run directory that is a symbolic link";
// - a file in the socket's place (a pipe is not a file): "refuses to remove a file that is not a
//   socket".
// Everything else, the squatted endpoint included, is written to run on every platform. On Windows it
// has NEVER run: no Windows machine builds this repository and no CI run of this tree exists yet
// (docs/phase1-gate.md lists it as open).
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeLine, HUB_PROTOCOL_VERSION, makeRequest, MAX_LINE_BYTES, type HubRequest } from '../contracts/ipc.js';
import { claimLaunch, readLaunchClaim } from '../home/index.js';
import { HubOpError, startHubServer, type HubServer, type HubServerOptions } from './server.js';
import { fakeHandler, makeTempHome, rawConnect, tokenOf, waitFor, type TempHome } from './testing/helpers.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;
const servers: HubServer[] = [];
const extraHomes: TempHome[] = [];

const squatters: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await Promise.all(squatters.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  await Promise.all(extraHomes.splice(0).map((h) => h.cleanup()));
  await home?.cleanup();
  home = undefined;
});

async function start(extra: Partial<HubServerOptions> = {}, h?: TempHome): Promise<{ h: TempHome; server: HubServer; token: string }> {
  const th = h ?? (home = await makeTempHome());
  // The endpoint of this platform: the socket in the home (not the /tmp fallback), or the pipe.
  if (posix) expect(th.paths.endpoint.kind === 'unix' && !th.paths.endpoint.fallback).toBe(true);
  else expect(th.paths.endpoint.kind).toBe('pipe');
  const r = await startHubServer({ paths: th.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler(), ...(th.owner.uid !== undefined ? { uid: th.owner.uid } : {}), ...extra });
  if (r.kind !== 'started') throw new Error(`expected started, got ${JSON.stringify(r)}`);
  servers.push(r.server);
  return { h: th, server: r.server, token: await tokenOf(th.paths) };
}

/** What a connect to `path` ends in: 'connected', or the error code. */
function connectCode(path: string): Promise<string> {
  return new Promise((resolve) => {
    const s = connect({ path });
    s.on('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'));
    s.on('connect', () => {
      s.destroy();
      resolve('connected');
    });
  });
}

/** Another program listening on the hub's endpoint (not a hub): `onConnection` is all it does. */
async function squat(path: string, onConnection: (socket: Socket) => void): Promise<{ readonly connections: () => number; readonly received: () => string }> {
  let count = 0;
  let received = '';
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    count++;
    open.add(socket);
    socket.setEncoding('utf8');
    socket.on('data', (d: string) => (received += d));
    socket.on('error', () => undefined);
    socket.on('close', () => open.delete(socket));
    onConnection(socket);
  });
  const close = server.close.bind(server);
  // Closing the listener also drops the connections it still holds (a silent squatter keeps them).
  server.close = ((cb?: (err?: Error) => void) => {
    for (const socket of open) socket.destroy();
    return close(cb);
  }) as Server['close'];
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ path, exclusive: true }, () => resolve());
  });
  squatters.push(server);
  return { connections: () => count, received: () => received };
}

let ids = 0;
const line = <O extends HubRequest['op']>(op: O, body: Parameters<typeof makeRequest<O>>[1], token: string, v = HUB_PROTOCOL_VERSION): string => encodeLine(makeRequest(op, body, { id: `t${++ids}`, token, v }));

describe('startHubServer', () => {
  it.skipIf(!posix)('binds a 0600 socket, writes a 0600 hub.json, in a 0700 run directory', async () => {
    const h = (home = await makeTempHome());
    await mkdir(h.paths.run, { recursive: true, mode: 0o700 });
    await start({}, h);
    expect((await stat(h.paths.endpoint.path)).mode & 0o777).toBe(0o600);
    expect((await stat(h.paths.hubInfo)).mode & 0o777).toBe(0o600);
    expect((await stat(h.paths.run)).mode & 0o777).toBe(0o700);
  });

  it('binds the endpoint, writes hub.json with a token, and clears the launch claim', async () => {
    const h = (home = await makeTempHome());
    await mkdir(h.paths.run, { recursive: true, mode: 0o700 });
    await claimLaunch(h.paths.launchLock, { pid: process.pid, now: Date.now });
    const { server } = await start({}, h);
    expect(await connectCode(h.paths.endpoint.path)).toBe('connected');
    const info = JSON.parse(await readFile(h.paths.hubInfo, 'utf8')) as Record<string, unknown>;
    expect(info).toMatchObject({ v: 1, pid: process.pid, version: '0.3.0', protocol: HUB_PROTOCOL_VERSION, endpoint: h.paths.endpoint.path, title: 'Sudocade', appId: 'dev.sudocade.hub' });
    expect(info.token).toMatch(/^[0-9a-f]{64}$/);
    expect(server.info).not.toHaveProperty('token');
    expect(await readLaunchClaim(h.paths.launchLock)).toBeUndefined();
  });

  it('answers hello with the version handshake', async () => {
    const { h, token } = await start();
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('hello', { client: 'test', version: '0.4.0' }, token));
    expect(await c.next()).toMatchObject({ ok: true, result: { hubVersion: '0.3.0', protocol: 1, pid: process.pid, upgrade: 'client-newer' } });
    c.send(line('hello', { client: 'test', version: '0.3.0' }, token));
    expect(await c.next()).toMatchObject({ ok: true, result: { upgrade: 'same' } });
    c.send(line('hello', { client: 'test', version: '0.2.9' }, token));
    expect(await c.next()).toMatchObject({ ok: true, result: { upgrade: 'hub-newer' } });
    c.socket.destroy();
  });

  it('serves clients that connect while it is still starting (before hub.json exists)', async () => {
    const h = (home = await makeTempHome());
    await mkdir(h.paths.run, { recursive: true, mode: 0o700 });
    let stop = false;
    const answers: string[] = [];
    const hammer = (async () => {
      while (!stop) {
        await new Promise<void>((resolve) => {
          const s = connect({ path: h.paths.endpoint.path });
          s.setEncoding('utf8');
          s.on('error', () => resolve());
          s.on('data', (d: string) => answers.push(d));
          s.on('close', () => resolve());
          s.on('connect', () => s.end(line('status', {}, 'f'.repeat(64))));
        });
      }
    })();
    const { token } = await start({}, h);
    await waitFor(() => (answers.length > 0 ? true : undefined));
    stop = true;
    await hammer;
    expect(answers.every((a) => a.includes('"unauthorized"'))).toBe(true);
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('status', {}, token));
    expect(await c.next()).toMatchObject({ ok: true });
    c.socket.destroy();
  });

  it('says a second hub is a duplicate while the first is alive', async () => {
    const { h } = await start();
    const again = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler() });
    expect(again).toEqual({ kind: 'duplicate' });
    // The first one still answers.
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('status', {}, await tokenOf(h.paths)));
    expect(await c.next()).toMatchObject({ ok: true });
    c.socket.destroy();
  });

  it.skipIf(!posix)('refuses a run directory that is a symbolic link', async () => {
    const h = (home = await makeTempHome());
    await mkdir(join(h.dir, 'elsewhere'), { recursive: true });
    await symlink(join(h.dir, 'elsewhere'), h.paths.run);
    const r = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler() });
    expect(r).toMatchObject({ kind: 'failed', message: 'the hub directories are not private to this user' });
  });

  it.skipIf(!posix)('refuses to remove a file that is not a socket', async () => {
    const h = (home = await makeTempHome());
    await mkdir(h.paths.run, { recursive: true, mode: 0o700 });
    await writeFile(h.paths.endpoint.path, 'not a socket');
    const r = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler() });
    expect(r.kind).toBe('failed');
    expect(await readFile(h.paths.endpoint.path, 'utf8')).toBe('not a socket');
  });
});

// RT-04: "something accepts connections on the hub's endpoint" was taken for "a hub runs": the new
// hub answered `duplicate`, sent its request to a hub that does not exist and left "another hub is
// running but did not answer". A Windows pipe name is global and guessable, so any program can hold
// it; the same goes for a stray listener of this user on the Unix socket.
describe('an endpoint another program holds (a squatted pipe name)', () => {
  const begin = async (): Promise<TempHome> => {
    const h = (home = await makeTempHome());
    await mkdir(h.paths.run, { recursive: true, mode: 0o700 });
    return h;
  };
  const tryStart = (h: TempHome) => startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler(), limits: { probeMs: 120 }, ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}) });

  it('fails with a clear error when the listener answers something that is not the hub protocol', async () => {
    const h = await begin();
    const other = await squat(h.paths.endpoint.path, (socket) => socket.on('data', () => socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')));
    const r = await tryStart(h);
    expect(r.kind).toBe('failed');
    expect(r).toMatchObject({ message: expect.stringMatching(/is held by another program that is not a Sudocade hub \(it does not speak the hub protocol\); close that program and start the hub again$/) });
    expect((r as { message: string }).message).toContain(h.paths.endpoint.path);
    // Asked once, with nothing secret: no hub.json exists, and the probe's token is the fixed one.
    expect(other.connections()).toBe(1);
    expect(other.received()).toContain('"op":"hello"');
    expect(other.received()).toContain(`"token":"${'0'.repeat(64)}"`);
    // Nothing of a hub was written, and the other program still has its endpoint.
    await expect(stat(h.paths.hubInfo)).rejects.toThrow();
    expect(await connectCode(h.paths.endpoint.path)).toBe('connected');
  });

  it('fails with a clear error when the listener accepts connections and never answers', async () => {
    const h = await begin();
    const other = await squat(h.paths.endpoint.path, () => undefined);
    const r = await tryStart(h);
    expect(r).toMatchObject({ kind: 'failed', message: expect.stringMatching(/is held by another program that is not a Sudocade hub \(it accepts connections and answers nothing, and no running hub is on record\)/) });
    // Asked more than once: a hub between its bind and its first tick would have answered by then.
    expect(other.connections()).toBe(3);
    await expect(stat(h.paths.hubInfo)).rejects.toThrow();
  });

  it('fails the same way when the listener hangs up on every connection', async () => {
    const h = await begin();
    await squat(h.paths.endpoint.path, (socket) => socket.destroy());
    expect(await tryStart(h)).toMatchObject({ kind: 'failed', message: expect.stringMatching(/not a Sudocade hub/) });
  });

  it('never gives a squatter the token of a hub.json left behind', async () => {
    const h = await begin();
    const stale = 'ab'.repeat(32);
    await writeFile(h.paths.hubInfo, JSON.stringify({ v: 1, pid: 2 ** 22 + 1, startedAt: 1, version: '0.3.0', protocol: 1, endpoint: h.paths.endpoint.path, platform: process.platform, title: 'Sudocade', appId: 'dev.sudocade.hub', terminal: {}, token: stale }));
    const other = await squat(h.paths.endpoint.path, (socket) => socket.on('data', () => socket.write('nope\n')));
    expect((await tryStart(h)).kind).toBe('failed');
    expect(other.received()).not.toContain(stale);
  });

  it('still takes a silent listener for a hub when hub.json names a live process for this endpoint (a hub that is busy)', async () => {
    const h = await begin();
    // This test process stands in for the busy hub: alive, and not the pid that tries to start.
    await writeFile(h.paths.hubInfo, JSON.stringify({ v: 1, pid: process.pid, startedAt: 1, version: '0.3.0', protocol: 1, endpoint: h.paths.endpoint.path, platform: process.platform, title: 'Sudocade', appId: 'dev.sudocade.hub', terminal: {}, token: 'cd'.repeat(32) }));
    await squat(h.paths.endpoint.path, () => undefined);
    const r = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler(), limits: { probeMs: 120 }, pid: process.pid + 1, ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}) });
    expect(r).toEqual({ kind: 'duplicate' });
  });

  it('a hub that is closing (it drops new connections) is not called a squatter: the new hub binds once it is gone', async () => {
    const h = await begin();
    // Hangs up on the first two connections, then goes away, as a hub in close() does.
    let seen = 0;
    const other = await squat(h.paths.endpoint.path, (socket) => {
      socket.destroy();
      if (++seen === 2) for (const s of squatters.splice(0)) s.close();
    });
    const r = await tryStart(h);
    expect(r.kind).toBe('started');
    if (r.kind === 'started') servers.push(r.server);
    expect(other.connections()).toBeLessThanOrEqual(2);
  });
});

describe('the protocol', () => {
  it('passes ops to the handler and returns its replies', async () => {
    const handler = fakeHandler();
    const { h, token } = await start({ handler });
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('focus', { from: 'claude', session: 'sess-1' }, token));
    expect(await c.next()).toMatchObject({ ok: true, result: { hubVersion: '0.3.0', precision: 'window' } });
    c.send(line('open', { from: 'shell', game: 'snake' }, token));
    expect(await c.next()).toMatchObject({ ok: true, result: { started: true, game: { status: 'running', gameId: 'snake' } } });
    c.send(line('sessions-changed', { agent: 'claude' }, token));
    expect(await c.next()).toMatchObject({ ok: true, result: {} });
    expect(handler.calls).toEqual(['focus:claude:sess-1', 'open:snake', 'sessions-changed']);
    c.socket.destroy();
  });

  it('answers garbage with bad-request and keeps serving', async () => {
    const { h, token } = await start();
    const c = await rawConnect(h.paths.endpoint.path);
    const junk = ['not json', '[]', 'null', '{"id":"x"}', '{"id":"\\u0000","op":"status","v":1}', `{"id":"a","op":"status","v":"1","token":"${token}"}`, '{"id":"a","op":"focus","v":1,"token":"' + token + '","from":"nobody"}', '\u0000\u0001\u0002', '{"__proto__":{"ok":true}}'];
    for (const j of junk) {
      c.send(`${j}\n`);
      expect(await c.next(), j).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    }
    c.send(`{"id":"u1","op":"dance","v":1,"token":"${token}"}\n`);
    expect(await c.next()).toMatchObject({ id: 'u1', ok: false, error: { code: 'unknown-op' } });
    c.send(line('status', {}, token));
    expect(await c.next()).toMatchObject({ ok: true });
    expect(c.isClosed()).toBe(false);
    c.socket.destroy();
  });

  it('answers a wrong or missing token with unauthorized and closes', async () => {
    const { h, token } = await start();
    for (const bad of ['0'.repeat(64), token.slice(0, 63) + (token.endsWith('0') ? '1' : '0'), undefined]) {
      const c = await rawConnect(h.paths.endpoint.path);
      c.send(bad === undefined ? '{"id":"n1","op":"status","v":1}\n' : line('status', {}, bad));
      expect(await c.next()).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
      await c.closed;
    }
  });

  it('answers a line over the limit with too-large and closes', async () => {
    const { h } = await start();
    const c = await rawConnect(h.paths.endpoint.path);
    const huge = 'x'.repeat(MAX_LINE_BYTES + 10);
    for (let i = 0; i < huge.length; i += 8192) c.send(huge.slice(i, i + 8192));
    expect(await c.next()).toMatchObject({ id: null, ok: false, error: { code: 'too-large' } });
    await c.closed;
  });

  it('closes a connection that never sends a line in time', async () => {
    const { h } = await start({ limits: { firstLineMs: 80 } });
    const c = await rawConnect(h.paths.endpoint.path);
    c.send('{"id":"slow"'); // no newline
    await c.closed;
  });

  it('closes idle connections, but not subscribers', async () => {
    const { h, token } = await start({ limits: { idleMs: 80 } });
    const a = await rawConnect(h.paths.endpoint.path);
    const b = await rawConnect(h.paths.endpoint.path);
    a.send(line('status', {}, token));
    b.send(line('subscribe', { topics: ['sessions'] }, token));
    await a.next();
    await b.next();
    await a.closed;
    await new Promise((r) => setTimeout(r, 200));
    expect(b.isClosed()).toBe(false);
    b.socket.destroy();
  });

  it('speaks frozen ops at other protocol versions and refuses the rest with version-mismatch', async () => {
    const { h, token } = await start();
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('hello', { client: 'future', version: '9.0.0' }, token, 2));
    expect(await c.next()).toMatchObject({ ok: true, result: { protocol: 1, upgrade: 'client-newer' } });
    c.send(line('status', {}, token, 2));
    expect(await c.next()).toMatchObject({ ok: false, error: { code: 'version-mismatch', protocol: 1, hubVersion: '0.3.0' } });
    c.socket.destroy();
  });

  it('limits requests per connection, in flight and per second', async () => {
    const slow = fakeHandler('0.3.0', { status: () => new Promise((r) => setTimeout(() => r(fakeHandler().status({} as never, { connection: 0 }) as never), 200)) });
    const { h, token } = await start({ handler: slow, limits: { maxRequestsPerConnection: 3, maxInFlight: 1, rateBurst: 100 } });
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('status', {}, token) + line('status', {}, token));
    expect(await c.next()).toMatchObject({ ok: false, error: { code: 'busy', message: 'too many requests in flight' } });
    expect(await c.next()).toMatchObject({ ok: true });
    c.send(line('hello', { client: 't', version: '0.3.0' }, token));
    expect(await c.next()).toMatchObject({ ok: true });
    c.send(line('hello', { client: 't', version: '0.3.0' }, token));
    expect(await c.next()).toMatchObject({ ok: false, error: { code: 'busy', message: 'too many requests on one connection' } });
    await c.closed;

    const second = await makeTempHome();
    extraHomes.push(second);
    const r = await start({ limits: { rateBurst: 2, ratePerSecond: 0.001 } }, second);
    const d = await rawConnect(r.h.paths.endpoint.path);
    d.send([1, 2, 3].map((n) => encodeLine(makeRequest('hello', { client: 't', version: '1' }, { id: `r${n}`, token: r.token }))).join(''));
    const replies = [await d.next(), await d.next(), await d.next()].sort((x, y) => String(x.id).localeCompare(String(y.id)));
    expect(replies.map((x) => x.ok)).toEqual([true, true, false]);
    // The refusal names the request it refused, so a client with others pending keeps them.
    expect(replies[2]).toMatchObject({ id: 'r3', error: { code: 'busy', message: 'too many requests; slow down' } });
    d.socket.destroy();
  });

  it('closes connections past maxConnections at accept', async () => {
    const { h, server } = await start({ limits: { maxConnections: 2 } });
    const a = await rawConnect(h.paths.endpoint.path);
    const b = await rawConnect(h.paths.endpoint.path);
    await waitFor(() => (server.connections === 2 ? true : undefined));
    const c = await rawConnect(h.paths.endpoint.path);
    await c.closed;
    expect(a.isClosed() || b.isClosed()).toBe(false);
    a.socket.destroy();
    b.socket.destroy();
  });

  it('turns handler errors into safe error answers', async () => {
    const handler = fakeHandler('0.3.0', {
      pause: () => {
        throw new HubOpError('busy', 'a LAN match is running\u001b[31m');
      },
      status: () => {
        throw new Error(`secret ${'k'.repeat(10)} at /Users/someone/file.ts:1`);
      },
    });
    const { h, token } = await start({ handler });
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('pause', {}, token));
    expect(await c.next()).toMatchObject({ ok: false, error: { code: 'busy', message: 'a LAN match is running [31m' } });
    c.send(line('status', {}, token));
    const r = await c.next();
    expect(r).toMatchObject({ ok: false, error: { code: 'internal', message: 'the hub hit an internal error' } });
    expect(JSON.stringify(r)).not.toContain('secret');
    c.socket.destroy();
  });

  it('still answers a client that half-closed after its request', async () => {
    const { h, token } = await start();
    const reply = await new Promise<string>((resolve, reject) => {
      const s = connect({ path: h.paths.endpoint.path });
      let buf = '';
      s.setEncoding('utf8');
      s.on('data', (d: string) => (buf += d));
      s.on('end', () => resolve(buf));
      s.on('error', reject);
      s.on('connect', () => s.end(line('status', {}, token)));
    });
    expect(JSON.parse(reply.trim())).toMatchObject({ ok: true, result: { v: 1 } });
  });
});

describe('subscriptions', () => {
  it('pushes events by topic and caps subscribers', async () => {
    const { h, token, server } = await start({ limits: { maxSubscribers: 1 } });
    const a = await rawConnect(h.paths.endpoint.path);
    a.send(line('subscribe', { topics: ['sessions', 'game'] }, token));
    expect(await a.next()).toMatchObject({ ok: true, result: { topics: ['sessions', 'game'] } });
    const b = await rawConnect(h.paths.endpoint.path);
    b.send(line('subscribe', { topics: ['hub'] }, token));
    expect(await b.next()).toMatchObject({ ok: false, error: { code: 'busy' } });
    expect(server.subscribers).toBe(1);
    expect(server.publish({ v: 1, event: 'sessions-changed', counts: { attention: 1, working: 0, idle: 0, total: 1 } } as never)).toBe(1);
    expect(await a.next()).toMatchObject({ event: 'sessions-changed' });
    expect(server.publish({ v: 1, event: 'hub-closing', reason: 'quit' })).toBe(0);
    a.socket.destroy();
    await waitFor(() => (server.subscribers === 0 ? true : undefined));
    b.socket.destroy();
  });
});

describe('shutdown', () => {
  it('close() tells subscribers, removes the socket and hub.json, and is idempotent', async () => {
    const { h, token, server } = await start();
    const a = await rawConnect(h.paths.endpoint.path);
    a.send(line('subscribe', { topics: ['hub'] }, token));
    await a.next();
    const closing = server.close('quit');
    expect(await a.next()).toMatchObject({ event: 'hub-closing', reason: 'quit' });
    await closing;
    await server.close();
    await a.closed;
    // Nothing listens there any more (and on POSIX the socket file is gone too).
    expect(['ENOENT', 'ECONNREFUSED']).toContain(await connectCode(h.paths.endpoint.path));
    if (posix) await expect(stat(h.paths.endpoint.path)).rejects.toThrow();
    await expect(stat(h.paths.hubInfo)).rejects.toThrow();
  });

  it('beginClose(): requests get shutting-down at once (no wait on a hub that is going away), connections are still accepted, subscribers hear hub-closing once', async () => {
    const { h, token, server } = await start();
    const sub = await rawConnect(h.paths.endpoint.path);
    sub.send(line('subscribe', { topics: ['hub'] }, token));
    await sub.next();
    server.beginClose('quit');
    server.beginClose('quit');
    expect(await sub.next()).toMatchObject({ event: 'hub-closing', reason: 'quit' });
    expect(server.closing).toBe(true);
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('status', {}, token));
    expect(await c.next()).toMatchObject({ ok: false, error: { code: 'shutting-down' } });
    const closing = server.close('quit');
    await closing;
    // close() after beginClose() does not announce a second time.
    await sub.closed;
    await expect(sub.next(200)).rejects.toThrow('no line');
  });

  it('does not remove a newer hub’s socket or hub.json', async () => {
    const h = (home = await makeTempHome());
    const first = await start({}, h);
    // Another hub took over the endpoint (simulated: the files are replaced).
    await first.server.close();
    const second = await start({}, h);
    await first.server.close();
    if (posix) expect((await stat(h.paths.endpoint.path)).isSocket()).toBe(true);
    expect(await tokenOf(h.paths)).toBe(second.token);
    // The newer hub still answers on it.
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('status', {}, second.token));
    expect(await c.next()).toMatchObject({ ok: true });
    c.socket.destroy();
  });

  // RT-12: the quit/restart path stopped listening at once, so a second hub bound and wrote over
  // run/ while the first was still saving. The endpoint stays bound and answers 'shutting-down'
  // until the hub's own teardown closes it; a second bind is a duplicate until then.
  for (const [op, body, reason] of [
    ['restart', { reason: 'upgrade', clientVersion: '0.4.0' }, 'restart'],
    ['quit', {}, 'quit'],
  ] as const) {
    it(`flushes a ${op} reply, keeps the endpoint bound answering shutting-down, and asks the hub to shut down`, async () => {
      let asked: string | undefined;
      const { h, token, server } = await start({
        onShutdownRequested: (r) => {
          asked = r;
        },
      });
      const sub = await rawConnect(h.paths.endpoint.path);
      sub.send(line('subscribe', { topics: ['hub'] }, token));
      await sub.next();
      const c = await rawConnect(h.paths.endpoint.path);
      c.send(line(op, body as never, token));
      expect(await c.next()).toMatchObject({ ok: true });
      await waitFor(() => asked);
      expect(asked).toBe(reason);
      expect(server.closing).toBe(true);
      expect(await sub.next()).toMatchObject({ event: 'hub-closing', reason });
      // A new connection is still accepted and told the hub is going away.
      const late = await rawConnect(h.paths.endpoint.path);
      late.send(line('status', {}, token));
      expect(await late.next()).toMatchObject({ ok: false, error: { code: 'shutting-down' } });
      late.socket.destroy();
      // A second hub cannot bind while this one tears down.
      const second = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.0', handler: fakeHandler(), ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}) });
      expect(second.kind).toBe('duplicate');
      // The hub's teardown closes it; then the endpoint is gone.
      await server.close(reason);
      expect(['ENOENT', 'ECONNREFUSED']).toContain(await connectCode(h.paths.endpoint.path));
    });
  }

  // RT-13: a signal was logged and announced as 'quit'.
  it('beginClose names a signal: hub-closing carries reason signal and the log says which', async () => {
    const logged: string[] = [];
    const { h, token, server } = await start({ log: (_level, message) => void logged.push(message) });
    const sub = await rawConnect(h.paths.endpoint.path);
    sub.send(line('subscribe', { topics: ['hub'] }, token));
    await sub.next();
    server.beginClose('signal', 'SIGTERM');
    expect(await sub.next()).toMatchObject({ event: 'hub-closing', reason: 'signal' });
    expect(logged.some((m) => m.includes('closing (signal SIGTERM)'))).toBe(true);
    // A detail that is not a plain word is not logged.
    await server.close('signal');
    const other = await start({ log: (_level, message) => void logged.push(message) });
    other.server.beginClose('signal', 'x\ny');
    expect(logged.filter((m) => m.includes('x\ny'))).toEqual([]);
  });

  it('a refused restart (busy) keeps the hub running', async () => {
    const handler = fakeHandler('0.3.0', {
      restart: () => {
        throw new HubOpError('busy', 'a LAN match is running');
      },
    });
    const { h, token, server } = await start({ handler });
    const c = await rawConnect(h.paths.endpoint.path);
    c.send(line('restart', { reason: 'upgrade' }, token));
    expect(await c.next()).toMatchObject({ ok: false, error: { code: 'busy' } });
    expect(server.closing).toBe(false);
    c.socket.destroy();
  });
});
