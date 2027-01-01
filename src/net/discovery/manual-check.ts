/**
 * The owner's hand check of discovery on the REAL network. Never run by tests or CI.
 *
 *   npx tsx src/net/discovery/manual-check.ts [--name "Pip"] [--port 47777] [--seconds 60] [--browse-only]
 *
 * It opens the real mDNS sockets, announces "<name>" on `_ducky._udp` with the given port (nothing
 * listens on that port; this checks discovery only), browses, and prints every peer that comes and
 * goes, plus the status. Run it on two computers on the same Wi-Fi: each should list the other within
 * a few seconds; stopping one with Ctrl+C sends goodbyes and the other drops it at once.
 * With the system tools you can also cross-check: `dns-sd -B _ducky._udp` (macOS) or
 * `avahi-browse -r _ducky._udp` (Linux) should list it, and `dns-sd -R Test _ducky._udp local 47777 v=1 n=Test`
 * should show up here.
 */

import { firstRunExplainer, statusMessage, terminalAppName } from './explainer.js';
import { SudocadeDiscovery } from './discovery.js';
import { openMdnsSocket } from './node-socket.js';
import type { SocketError } from './socket.js';
import { cleanUntrustedText } from '../../hub/contracts/text.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const name = arg('name') ?? 'Manual check';
  const port = Number(arg('port') ?? 47777);
  const seconds = Number(arg('seconds') ?? 60);
  const browseOnly = process.argv.includes('--browse-only');
  const terminal = terminalAppName(process.env);
  const out = (line: string): void => void process.stdout.write(`${cleanUntrustedText(line, 300)}\n`);

  const e = firstRunExplainer(process.platform, terminal);
  out(e.title);
  for (const l of e.lines) out(`  ${l}`);
  out('');

  let opened;
  try {
    opened = await openMdnsSocket();
  } catch (err) {
    const problem = err as SocketError;
    out(statusMessage({ state: problem.problem, problem: problem.problem, detail: problem.detail }, process.platform, terminal) ?? String(err));
    process.exitCode = 1;
    return;
  }
  out(`mode: ${opened.mode}; interfaces: ${opened.plan.v4.map((i) => i.name).join(', ') || '(none)'}; IPv6: ${opened.plan.v6.map((i) => i.name).join(', ') || '(none)'}; skipped: ${opened.plan.skipped.join(', ') || '(none)'}`);
  out(`announcing addresses: ${opened.plan.announce.join(', ')}`);

  const d = new SudocadeDiscovery({ socket: opened.socket, protocol: 1 });
  const showStatus = (s: typeof d.status): void => out(`status: ${s.state}${'detail' in s ? ` (${s.detail})` : ''} ${statusMessage(s, process.platform, terminal) ?? ''}`);
  if (d.status.state !== 'idle') showStatus(d.status);
  d.onStatus(showStatus);
  opened.socket.onAddressesChanged((a) => out(`addresses changed, announcing again: ${a.join(', ') || '(none)'}`));
  d.onPeers((_list, c) => {
    for (const p of c.up) out(`+ ${p.displayName}  ${p.addresses.join(', ')}:${p.port}  v${p.protocol ?? '?'}  id ${p.id ?? p.instance}`);
    for (const p of c.updated) out(`~ ${p.displayName}  ${p.addresses.join(', ')}:${p.port}  v${p.protocol ?? '?'}`);
    for (const p of c.down) out(`- ${p.displayName}`);
  });
  if (!browseOnly) {
    d.announce({ port, displayName: name });
    out(d.queryOnly ? 'query-only: port 5353 is not shareable here, so nothing is announced' : `announcing "${name}" as ${d.id} on port ${port}`);
  }
  d.browse();

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    out('sending goodbyes and closing');
    d.close();
    setTimeout(() => process.exit(0), 700).unref();
  };
  process.once('SIGINT', stop);
  setTimeout(stop, seconds * 1000);
}

void main();
