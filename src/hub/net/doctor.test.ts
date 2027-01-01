import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { formatNetworkDoctor } from '../../commands/doctor.js';
import { SETTINGS_VERSION } from '../contracts/index.js';
import { lanDoctorLines, type LanDoctorInput } from './doctor.js';
import { collectLanDoctor } from './doctor-collect.js';
import { lanEnvironment, netsimNote, systemLan } from './index.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const base: LanDoctorInput = { lan: { enabled: false, name: '', port: 47777 }, identity: false, friends: undefined, addresses: ['192.168.1.20'], skipped: [], discovery: true, platform: 'linux', terminal: 'your terminal', games: 1 };
const valueOf = (lines: readonly { label: string; value: string }[], label: string): string | undefined => lines.find((l) => l.label === label)?.value;

describe('the doctor lines for the network', () => {
  it('says LAN play is off and opens nothing, and what turning it on would use', () => {
    const lines = lanDoctorLines(base);
    expect(valueOf(lines, 'LAN play')).toMatch(/^off: no network socket is opened/);
    expect(valueOf(lines, 'Name')).toMatch(/not set/);
    expect(valueOf(lines, 'Port')).toBe('UDP 47777');
    expect(valueOf(lines, 'Identity')).toMatch(/not made yet/);
    expect(valueOf(lines, 'Friends')).toBe('none yet');
    expect(valueOf(lines, 'Addresses')).toBe('192.168.1.20:47777');
    expect(valueOf(lines, 'Firewall')).toContain('sudo ufw allow 47777/udp');
    expect(lines.every((l) => l.level !== 'warn')).toBe(true);
  });

  it('says when a test switch makes the network worse on purpose (SUDOCADE_LAN_NETSIM), here and in the Multiplayer section', async () => {
    expect(valueOf(lanDoctorLines(base), 'Test network')).toBeUndefined();
    const home = mkdtempSync(join(tmpdir(), 'sudocade-doctor-sim-'));
    dirs.push(home);
    const env = { HOME: home, SUDOCADE_HOME: join(home, '.sudocade'), SUDOCADE_LAN_NETSIM: 'awdl,latency=150,loss=10%' };
    const lines = await collectLanDoctor({ env, platform: 'linux', homedir: home, interfaces: () => ({}) });
    expect(lines.find((l) => l.label === 'Test network')).toMatchObject({ level: 'warn', value: expect.stringContaining('(awdl,latency=150,loss=10%): SUDOCADE_LAN_NETSIM delays and drops') });
    expect(systemLan(env, 'linux').testConditions).toBe(netsimNote(env));
    // A spec that does not parse changes nothing, so nothing is said.
    expect(netsimNote({ SUDOCADE_LAN_NETSIM: 'nonsense!!' })).toBeUndefined();
    expect(systemLan({}, 'linux').testConditions).toBeUndefined();
  });

  it('names ufw and firewalld for a Linux host', () => {
    expect(valueOf(lanDoctorLines(base), 'Firewall')).toContain('firewall-cmd --add-port=47777/udp');
  });

  it('warns when it is on with no network, and names the permission each system asks for', () => {
    const on = lanDoctorLines({ ...base, lan: { enabled: true, name: 'Ada', port: 0 }, identity: true, friends: 2, addresses: [], skipped: ['utun3', 'docker0'], platform: 'darwin', terminal: 'Ghostty', discovery: false, bindHost: '127.0.0.1' });
    expect(valueOf(on, 'LAN play')).toBe('on');
    expect(on.find((l) => l.label === 'Network')).toMatchObject({ level: 'warn' });
    expect(valueOf(on, 'Port')).toMatch(/chosen by the system/);
    expect(valueOf(on, 'Friends')).toBe('2');
    expect(valueOf(on, 'Left out')).toContain('utun3, docker0');
    expect(valueOf(on, 'Bound to')).toBe('127.0.0.1 (SUDOCADE_LAN_BIND)');
    expect(valueOf(on, 'Discovery')).toMatch(/^off/);
    expect(valueOf(on, 'macOS')).toContain('Local Network permission belongs to Ghostty');
    expect(valueOf(lanDoctorLines({ ...base, platform: 'win32' }), 'Windows')).toContain('Private networks');
    const live = lanDoctorLines({ ...base, live: { state: 'failed', online: 0, discovery: 'off', problem: 'The port is taken.' } });
    expect(live.filter((l) => l.level === 'warn').map((l) => l.label)).toEqual(['Running hub', 'Problem']);
    expect(formatNetworkDoctor(live).find((l) => l.includes('Problem'))).toBe('  Problem           check: The port is taken.');
  });

  it('collects them from a home without creating or opening anything', async () => {
    // The temporary home is a path of this machine: a drive-letter path is no home on Linux.
    const HOST = process.platform === 'win32' ? 'win32' : 'linux';
    const home = mkdtempSync(join(tmpdir(), 'sudocade-lan-doctor-'));
    dirs.push(home);
    const env = { HOME: home, SUDOCADE_HOME: join(home, 'd'), TERM_PROGRAM: 'ghostty' };
    const interfaces = () => ({ en0: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4' as const, mac: '00:00:00:00:00:01', internal: false, cidr: '192.168.1.20/24' }] });
    const fresh = await collectLanDoctor({ env, platform: 'darwin', interfaces });
    expect(valueOf(fresh, 'LAN play')).toMatch(/^off/);
    expect(valueOf(fresh, 'Identity')).toMatch(/not made yet/);
    expect(valueOf(fresh, 'Addresses')).toBe('192.168.1.20:47777');
    expect(valueOf(fresh, 'macOS')).toContain('Ghostty');
    expect(readdirSync(home)).toEqual([]); // nothing was made

    mkdirSync(join(env.SUDOCADE_HOME, 'identity'), { recursive: true });
    writeFileSync(join(env.SUDOCADE_HOME, 'identity', 'key'), 'x');
    writeFileSync(join(env.SUDOCADE_HOME, 'friends.json'), JSON.stringify({ v: 1, friends: [{}, {}, {}] }));
    writeFileSync(join(env.SUDOCADE_HOME, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, lan: { enabled: true, name: 'Ada', port: 5000 } }));
    const set = await collectLanDoctor({ env: { ...env, SUDOCADE_LAN_DISCOVERY: 'off' }, platform: HOST, interfaces });
    expect(valueOf(set, 'LAN play')).toBe('on');
    expect(valueOf(set, 'Name')).toBe('Ada');
    expect(valueOf(set, 'Identity')).toMatch(/^present/);
    expect(valueOf(set, 'Friends')).toBe('3');
    expect(valueOf(set, 'Addresses')).toBe('192.168.1.20:5000');
    expect(valueOf(set, 'Discovery')).toMatch(/^off \(SUDOCADE_LAN_DISCOVERY=off\)/);
    // A broken settings file is the defaults, not a crash.
    writeFileSync(join(env.SUDOCADE_HOME, 'config.json'), '{ not json');
    expect(valueOf(await collectLanDoctor({ env, platform: HOST, interfaces }), 'LAN play')).toMatch(/^off/);
  });
});

describe('the LAN switches in the environment', () => {
  it('reads a bind address and the discovery switch, and ignores anything else', () => {
    expect(lanEnvironment({})).toEqual({ discovery: true });
    expect(lanEnvironment({ SUDOCADE_LAN_BIND: ' 127.0.0.1 ', SUDOCADE_LAN_DISCOVERY: 'OFF' })).toEqual({ bindHost: '127.0.0.1', discovery: false });
    expect(lanEnvironment({ SUDOCADE_LAN_BIND: 'example.com; rm -rf', SUDOCADE_LAN_DISCOVERY: 'on' })).toEqual({ discovery: true });
    expect(lanEnvironment({ SUDOCADE_LAN_BIND: '::1', SUDOCADE_LAN_DISCOVERY: '0' })).toEqual({ bindHost: '::1', discovery: false });
  });

  it('reads NetSim bad weather for gate runs, and ignores a spec that does not parse', () => {
    expect(lanEnvironment({ SUDOCADE_LAN_NETSIM: 'latency=150,loss=10%,spike=90/1500,seed=7' })).toEqual({ discovery: true, netsim: { conditions: { latencyMs: 150, loss: 0.1, spikes: { durationMs: 90, everyMs: 1500, everyJitterMs: 0 } }, seed: 7 } });
    expect(lanEnvironment({ SUDOCADE_LAN_NETSIM: 'no-such-profile' })).toEqual({ discovery: true });
    expect(lanEnvironment({ SUDOCADE_LAN_NETSIM: '' })).toEqual({ discovery: true });
  });
});
