/**
 * The network lines of `sudocade doctor`: what LAN play would do on this computer, read from the
 * settings and the files in the Sudocade home, without opening a socket or sending anything.
 */

export interface LanDoctorInput {
  /** `lan` of the settings. */
  readonly lan: { readonly enabled: boolean; readonly name: string; readonly port: number };
  /** The identity file exists. */
  readonly identity: boolean;
  /** Friends in `friends.json`, or undefined when the file is missing or unreadable. */
  readonly friends: number | undefined;
  /** IPv4 addresses of this computer on its networks. */
  readonly addresses: readonly string[];
  /** Interfaces left out of discovery (VPNs, containers). */
  readonly skipped: readonly string[];
  /** `SUDOCADE_LAN_BIND`, when set. */
  readonly bindHost?: string;
  /** False when `SUDOCADE_LAN_DISCOVERY=off`. */
  readonly discovery: boolean;
  /** The words for an active `SUDOCADE_LAN_NETSIM` test switch. */
  readonly testConditions?: string;
  /** What a running hub says, when one answered. */
  readonly live?: { readonly state: string; readonly port?: number; readonly online: number; readonly discovery: string; readonly problem?: string };
  readonly platform: string;
  /** The terminal app's name, for the macOS permission line. */
  readonly terminal: string;
  /** How many games this build can play over LAN. */
  readonly games: number;
}

/** One line of the doctor's network section. */
export interface LanDoctorLine {
  readonly label: string;
  readonly value: string;
  readonly level: 'ok' | 'info' | 'warn';
}

/** The lines, in the order they are printed. */
export function lanDoctorLines(input: LanDoctorInput): LanDoctorLine[] {
  const lines: LanDoctorLine[] = [];
  const { lan } = input;
  lines.push(
    lan.enabled
      ? { label: 'LAN play', value: 'on', level: 'ok' }
      : { label: 'LAN play', value: 'off: no network socket is opened. Turn it on in Friends, or in Settings under Friends', level: 'info' },
  );
  if (input.live !== undefined) {
    const live = input.live;
    lines.push({ label: 'Running hub', value: `${live.state}${live.port !== undefined ? `, UDP port ${live.port}` : ''}, ${live.online} friend${live.online === 1 ? '' : 's'} online, discovery ${live.discovery}`, level: live.state === 'failed' ? 'warn' : 'ok' });
    if (live.problem !== undefined) lines.push({ label: 'Problem', value: live.problem, level: 'warn' });
  }
  lines.push({ label: 'Name', value: lan.name.trim() === '' ? 'not set: friends see "Duck" and four symbols of your fingerprint' : lan.name, level: 'info' });
  lines.push({ label: 'Port', value: lan.port === 0 ? 'chosen by the system each time (friends who connect by address need the number from the Friends screen)' : `UDP ${lan.port}`, level: 'info' });
  lines.push({ label: 'Identity', value: input.identity ? 'present (identity/ in the Sudocade home; the key never leaves this computer)' : 'not made yet: it is created the first time LAN play is turned on', level: 'info' });
  lines.push({ label: 'Friends', value: input.friends === undefined ? 'none yet' : `${input.friends}`, level: 'info' });
  lines.push({ label: 'Games', value: `${input.games} playable over LAN`, level: input.games > 0 ? 'ok' : 'warn' });
  if (input.bindHost !== undefined) lines.push({ label: 'Bound to', value: `${input.bindHost} (SUDOCADE_LAN_BIND)`, level: 'info' });
  if (input.testConditions !== undefined) lines.push({ label: 'Test network', value: input.testConditions, level: 'warn' });
  if (input.addresses.length === 0) {
    lines.push({ label: 'Network', value: 'no network connection found: connect to Wi-Fi or Ethernet to play over LAN', level: lan.enabled ? 'warn' : 'info' });
  } else {
    lines.push({ label: 'Addresses', value: input.addresses.map((a) => (lan.port !== 0 ? `${a}:${lan.port}` : a)).join(', '), level: 'ok' });
  }
  if (input.skipped.length > 0) lines.push({ label: 'Left out', value: `${input.skipped.join(', ')} (VPN, container or virtual interfaces are not used for discovery)`, level: 'info' });
  lines.push(
    input.discovery
      ? { label: 'Discovery', value: 'multicast DNS on the local network (shares a random id, the port, the version and your name)', level: 'info' }
      : { label: 'Discovery', value: 'off (SUDOCADE_LAN_DISCOVERY=off): friends connect by address', level: 'info' },
  );
  if (input.platform === 'darwin') lines.push({ label: 'macOS', value: `Local Network permission belongs to ${input.terminal}: System Settings › Privacy & Security › Local Network`, level: 'info' });
  if (input.platform === 'linux' && lan.port !== 0) lines.push({ label: 'Firewall', value: `with a firewall that blocks incoming traffic, a host runs: sudo ufw allow ${lan.port}/udp (ufw) or sudo firewall-cmd --add-port=${lan.port}/udp (firewalld)`, level: 'info' });
  if (input.platform === 'win32') lines.push({ label: 'Windows', value: 'allow Node.js on Private networks in Windows Defender Firewall; discovery is blocked on Public networks', level: 'info' });
  return lines;
}
