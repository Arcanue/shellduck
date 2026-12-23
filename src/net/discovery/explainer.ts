/**
 * Words for people: the first-time explainer of why the system may ask about the local network, what
 * to do when nobody shows up, and a message for every discovery or join failure. Plain text lines,
 * no escapes; the Friends pages lay them out. Every message says what to do next.
 *
 * Facts behind the macOS text (research 05 §4.1, TN3179): sending UDP and receiving multicast need
 * the Local Network permission, which macOS attributes to the terminal app that started Ducky Games
 * (an inference to confirm on the first real run); a denial shows up as "No route to host".
 */

import type { DiscoveryStatus } from './discovery.js';
import type { KnockFailure } from './manual.js';

export interface Explainer {
  readonly title: string;
  readonly lines: readonly string[];
}

export type Platform = 'darwin' | 'linux' | 'win32' | (string & {});

/** The terminal app's display name from TERM_PROGRAM and friends, for "allow <Terminal>" lines. */
export function terminalAppName(env: Readonly<Record<string, string | undefined>>): string {
  const p = (env['TERM_PROGRAM'] ?? '').toLowerCase();
  if (env['GHOSTTY_RESOURCES_DIR'] || p === 'ghostty') return 'Ghostty';
  if (env['KITTY_WINDOW_ID'] || p === 'kitty') return 'kitty';
  if (env['WEZTERM_PANE'] || p === 'wezterm') return 'WezTerm';
  if (env['ALACRITTY_SOCKET'] || env['ALACRITTY_WINDOW_ID']) return 'Alacritty';
  if (p === 'iterm.app') return 'iTerm2';
  if (p === 'apple_terminal') return 'Terminal';
  if (env['WT_SESSION']) return 'Windows Terminal';
  if (p === 'vscode') return 'Visual Studio Code';
  return 'your terminal app';
}

/** Shown before Friends is turned on for the first time, before anything is sent. */
export function firstRunExplainer(platform: Platform, terminal: string): Explainer {
  const common = [
    'Others on this Wi-Fi see the name you pick, a random id, a port and a version. Never your user name, computer name or sessions.',
    'Only friends you paired with by code can sit at your table.',
  ];
  if (platform === 'darwin') {
    return {
      title: 'Finding players on your network',
      lines: [
        ...common,
        // It names the app that started Ducky Games. After a "Don't Allow", `statusMessage` says where to change it.
        `macOS may ask if ${terminal} can find devices on your local network. Choose Allow.`,
      ],
    };
  }
  if (platform === 'win32') {
    return {
      title: 'Finding players on your network',
      lines: [
        ...common,
        'Windows may ask about Node.js. Allow it on private networks.',
      ],
    };
  }
  return {
    title: 'Finding players on your network',
    lines: [
      ...common,
      'If nobody shows up, type the address on their screen instead.',
    ],
  };
}

/** When browsing found nobody for a while. */
export function nobodyFoundHelp(platform: Platform, terminal: string, port: number): Explainer {
  const lines = [
    'Both computers need Ducky Games open on the Friends screen, on the same Wi-Fi.',
    'Guest and office Wi-Fi often keep devices apart. Try a home network or a phone hotspot.',
    `Or type the address on their screen, like 192.168.1.20:${port}.`,
  ];
  if (platform === 'darwin') lines.push(`Check System Settings → Privacy & Security → Local Network: ${terminal} must be on.`);
  if (platform === 'linux') lines.push(`With a firewall that blocks incoming traffic, the host allows UDP port ${port}: sudo ufw allow ${port}/udp (ufw) or sudo firewall-cmd --add-port=${port}/udp (firewalld).`);
  if (platform === 'win32') lines.push('Make sure this Wi-Fi is a Private network in Windows settings.');
  return { title: 'Nobody found yet', lines };
}

/** A line for a discovery status that is not working. Undefined when all is well. */
export function statusMessage(status: DiscoveryStatus, platform: Platform, terminal: string): string | undefined {
  switch (status.state) {
    case 'idle':
    case 'active':
      return undefined;
    case 'blocked':
      if (platform === 'darwin') {
        return `macOS blocked the local network for ${terminal}. Turn it on in System Settings → Privacy & Security → Local Network, then reopen Ducky Games. Joining by address needs the same permission.`;
      }
      if (platform === 'win32') return 'Windows blocked the local network. Allow Node.js on Private networks in Windows Defender Firewall, or join by address.';
      return platform === 'linux'
        ? 'The system blocked multicast on this network. Join by address instead, or let multicast DNS (UDP 5353) through the firewall: sudo ufw allow 5353/udp (ufw) or sudo firewall-cmd --add-service=mdns (firewalld).'
        : 'The system blocked multicast on this network. Join by address instead, or check the firewall.';
    case 'no-network':
      return 'No network connection. Connect to Wi-Fi, then look again.';
    case 'port-in-use':
      return 'Another program holds the discovery port, so others cannot see this computer. You can still see them, or join by address.';
    case 'failed':
      return `Discovery stopped: ${status.detail}. Look again, or join by address.`;
  }
}

/** What to do after a manual join or knock failed. */
export function knockFailureMessage(f: KnockFailure, platform: Platform, terminal: string): Explainer {
  const where = `${f.target.address.includes(':') ? `[${f.target.address}]` : f.target.address}:${f.target.port}`;
  switch (f.kind) {
    case 'no-answer':
      return {
        title: `No answer from ${where}`,
        lines: [
          'Check the address and port against the host\'s screen, and that it is still hosting.',
          'Both computers must be on the same network.',
          `If the host runs Linux with a firewall, the host runs: sudo ufw allow ${f.target.port}/udp`,
          'Or let the host join you instead: swap who hosts.',
        ],
      };
    case 'one-way':
      return {
        title: `${where} can reach you, but you cannot reach it`,
        lines: [
          'A firewall on the other computer drops what you send.',
          `On the host: sudo ufw allow ${f.target.port}/udp (Linux), or allow Node.js on Private networks (Windows).`,
          `Or the host types your address, shown on your screen, to knock back. Your port is ${f.port}.`,
        ],
      };
    case 'version':
      return {
        title: 'Different Ducky Games versions',
        lines: [
          `The other computer speaks network version ${f.theirs}; this one speaks ${f.ours}.`,
          'Update Ducky Games on both computers to the same version, then try again.',
        ],
      };
    case 'blocked':
      return {
        title: 'This computer blocked the connection',
        lines:
          platform === 'darwin'
            ? [`macOS has not allowed ${terminal} to use the local network.`, `System Settings → Privacy & Security → Local Network → turn on ${terminal}, then reopen Ducky Games.`]
            : [`The system refused to send (${f.detail}).`, 'Check the firewall settings for Node.js, or connect to the network again.'],
      };
    case 'cancelled':
      return { title: 'Join cancelled', lines: ['Nothing was sent after you cancelled. Start again from Friends.'] };
  }
}
