/**
 * Collects the network section of `sudocade doctor` from this computer: the LAN settings, whether an
 * identity and friends exist, the network interfaces and the two test switches. Read-only: it
 * opens no socket, sends nothing, creates no file and never reads the identity key itself.
 */

import { readFile, readdir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';

import { planInterfaces, terminalAppName } from '../../net/discovery/index.js';
import { parseSettings } from '../contracts/index.js';
import { pathsFor } from '../home/index.js';
import { lanDoctorLines, type LanDoctorLine } from './doctor.js';
import { ENGINE_GAMES } from '../../games/catalog.js';
import { lanGameCount } from './games.js';
import { lanEnvironment, netsimNote } from './index.js';

/** What collecting needs (tests pass a temporary home and fixed interfaces). */
export interface LanDoctorDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly homedir?: string;
  readonly uid?: number;
  readonly interfaces?: () => ReturnType<typeof networkInterfaces>;
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** The network lines for this computer. Never throws. */
export async function collectLanDoctor(deps: LanDoctorDeps): Promise<LanDoctorLine[]> {
  const paths = pathsFor({ env: deps.env, platform: deps.platform, ...(deps.homedir !== undefined ? { homedir: deps.homedir } : {}), ...(deps.uid !== undefined ? { uid: deps.uid } : {}) });
  const { lan } = parseSettings(await readJson(paths.config)).settings;
  const identity = await readdir(paths.identity).then(
    (names) => names.length > 0,
    () => false,
  );
  const friendsFile = (await readJson(paths.friends)) as { readonly friends?: unknown } | undefined;
  const friends = friendsFile !== undefined && friendsFile !== null && Array.isArray(friendsFile.friends) ? friendsFile.friends.length : undefined;
  const { bindHost, discovery } = lanEnvironment(deps.env);
  let addresses: string[] = [];
  let skipped: readonly string[] = [];
  try {
    const plan = planInterfaces((deps.interfaces ?? networkInterfaces)(), deps.platform as NodeJS.Platform);
    addresses = plan.v4.map((i) => i.address);
    skipped = plan.skipped;
  } catch {
    // No interface list: reported as "no network connection found".
  }
  return lanDoctorLines({
    lan,
    identity,
    friends,
    addresses: bindHost !== undefined && bindHost !== '0.0.0.0' && bindHost !== '::' ? [bindHost] : addresses,
    skipped,
    ...(bindHost !== undefined ? { bindHost } : {}),
    discovery: discovery && !(bindHost !== undefined && (bindHost.startsWith('127.') || bindHost === '::1')),
    platform: deps.platform,
    terminal: terminalAppName(deps.env),
    games: lanGameCount(ENGINE_GAMES),
    ...(netsimNote(deps.env) !== undefined ? { testConditions: netsimNote(deps.env)! } : {}),
  });
}
