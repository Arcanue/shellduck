/**
 * What a Sudocade machine announces on the LAN, and how a browser reads it back.
 *
 * PRIVACY RULE (synthesis §3.12, research 05 §4.2): the announcement holds ONLY
 * - a random per-session instance id (16 hex digits from the system CSPRNG, new every hub start), used
 *   as the DNS-SD instance label and in the host name `sudocade-<id>.local`;
 * - the game port (SRV);
 * - the protocol version (TXT `v`);
 * - the display name the player chose (TXT `n`, cleaned and capped);
 * - the machine's LAN addresses (A/AAAA), which every packet it sends carries anyway.
 * Never the real user name, host name, paths, session titles or anything about the agents' sessions,
 * and never the pairing code. `ALLOWED_TXT_KEYS` is checked by a test that decodes what we send.
 *
 * A join intent (`_ducky-join._udp`) adds TXT `to`: the random instance id of the host being joined,
 * so the host learns the joiner's address and can knock back through a one-way firewall.
 */

import { cleanUntrustedText } from '../../hub/contracts/text.js';
import { type DnsName, type DnsRecord, TYPE, nameEquals, parseName, txtEntry, txtToMap } from './dns.js';

export const SERVICE_TYPE: DnsName = parseName('_ducky._udp.local');
export const JOIN_SERVICE_TYPE: DnsName = parseName('_ducky-join._udp.local');
export const SERVICE_ENUMERATION: DnsName = parseName('_services._dns-sd._udp.local');

/** TXT keys we ever publish. */
export const ALLOWED_TXT_KEYS: readonly string[] = ['v', 'n'];
export const ALLOWED_JOIN_TXT_KEYS: readonly string[] = ['v', 'to'];

/** RFC 6762 §10: 120 s for records with a host name, 75 minutes for the others. */
export const HOST_TTL = 120;
export const OTHER_TTL = 4500;

export const DISPLAY_NAME_MAX = 24;
const ID_RE = /^[0-9a-f]{16}$/;

export function isInstanceId(id: string): boolean {
  return ID_RE.test(id);
}

/** A fresh random id from 8 bytes of randomness. */
export function instanceIdFrom(bytes: Uint8Array): string {
  if (bytes.length < 8) throw new Error('instance id needs 8 random bytes');
  let s = '';
  for (let i = 0; i < 8; i++) s += bytes[i]!.toString(16).padStart(2, '0');
  return s;
}

/** A peer- or user-supplied display name made safe to show (no controls, no bidi tricks, capped). */
export function cleanDisplayName(name: string): string {
  return cleanUntrustedText(name, DISPLAY_NAME_MAX);
}

export function hostNameFor(id: string): DnsName {
  return [`sudocade-${id}`, 'local'];
}

export function instanceNameFor(id: string, type: DnsName = SERVICE_TYPE): DnsName {
  return [id, ...type];
}

export interface Announcement {
  readonly id: string;
  readonly port: number;
  readonly protocol: number;
  readonly displayName: string;
  readonly addresses: readonly string[];
}

export interface JoinIntent {
  readonly id: string;
  readonly port: number;
  readonly protocol: number;
  /** The id of the host being joined. */
  readonly to: string;
  readonly addresses: readonly string[];
}

export interface ServiceRecords {
  /** Records owned by this instance alone (probed for, cache-flush set). */
  readonly unique: readonly DnsRecord[];
  /** Shared records (PTRs). */
  readonly shared: readonly DnsRecord[];
  /** The names we probe for (RFC 6762 §8.1). */
  readonly probeNames: readonly DnsName[];
  readonly instance: DnsName;
}

function addressRecords(host: DnsName, addresses: readonly string[]): DnsRecord[] {
  const out: DnsRecord[] = [];
  for (const address of addresses) {
    if (address.includes(':')) out.push({ name: host, type: TYPE.AAAA, ttl: HOST_TTL, cacheFlush: true, address });
    else out.push({ name: host, type: TYPE.A, ttl: HOST_TTL, cacheFlush: true, address });
  }
  return out;
}

function nsec(name: DnsName, ttl: number, types: number[]): DnsRecord {
  return { name, type: TYPE.NSEC, ttl, cacheFlush: true, next: name, types: [...new Set(types)].sort((a, b) => a - b) };
}

function build(id: string, type: DnsName, port: number, txt: Uint8Array[], addresses: readonly string[]): ServiceRecords {
  if (!isInstanceId(id)) throw new Error('instance id must be 16 lowercase hex digits');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('port must be 1-65535');
  const instance = instanceNameFor(id, type);
  const host = hostNameFor(id);
  const addr = addressRecords(host, addresses);
  const unique: DnsRecord[] = [
    { name: instance, type: TYPE.SRV, ttl: HOST_TTL, cacheFlush: true, priority: 0, weight: 0, port, target: host },
    { name: instance, type: TYPE.TXT, ttl: OTHER_TTL, cacheFlush: true, entries: txt },
    ...addr,
    // RFC 6762 §6.1: say which types exist, so a question for another type is answered negatively.
    nsec(instance, OTHER_TTL, [TYPE.TXT, TYPE.SRV]),
    nsec(host, HOST_TTL, addr.map((r) => r.type)),
  ];
  const shared: DnsRecord[] = [
    { name: type, type: TYPE.PTR, ttl: OTHER_TTL, target: instance },
    // RFC 6763 §9: service type enumeration.
    { name: SERVICE_ENUMERATION, type: TYPE.PTR, ttl: OTHER_TTL, target: type },
  ];
  return { unique, shared, probeNames: [instance, host], instance };
}

export function serviceRecords(a: Announcement): ServiceRecords {
  if (!Number.isInteger(a.protocol) || a.protocol < 0 || a.protocol > 65535) throw new Error('protocol must be 0-65535');
  const name = cleanDisplayName(a.displayName) || `Duck ${a.id.slice(0, 4)}`;
  return build(a.id, SERVICE_TYPE, a.port, [txtEntry('v', String(a.protocol)), txtEntry('n', name)], a.addresses);
}

export function joinRecords(j: JoinIntent): ServiceRecords {
  if (!isInstanceId(j.to)) throw new Error('join target must be an instance id');
  return build(j.id, JOIN_SERVICE_TYPE, j.port, [txtEntry('v', String(j.protocol)), txtEntry('to', j.to)], j.addresses);
}

// ------------------------------------------------------------------------------------------------
// Reading

export interface SudocadePeer {
  /** The DNS-SD instance label (our ids for Sudocade; anything for a foreign responder). */
  readonly instance: string;
  /** The instance id when the label is one of ours, else undefined. */
  readonly id: string | undefined;
  readonly displayName: string;
  /** Protocol version from TXT `v`, undefined when missing or not a number. */
  readonly protocol: number | undefined;
  readonly port: number;
  readonly host: string;
  /** IPv4 first, then IPv6. */
  readonly addresses: readonly string[];
}

export interface SudocadeJoiner {
  readonly id: string;
  readonly to: string;
  readonly protocol: number | undefined;
  readonly port: number;
  readonly addresses: readonly string[];
}

function find<T extends DnsRecord>(records: readonly DnsRecord[], name: DnsName, type: number): T[] {
  return records.filter((r) => r.type === type && nameEquals(r.name, name) && r.ttl > 0) as T[];
}

function resolve(instance: DnsName, records: readonly DnsRecord[], fallback: readonly string[]) {
  const srv = find<Extract<DnsRecord, { port: number }>>(records, instance, TYPE.SRV)[0];
  if (!srv || srv.port === 0) return undefined;
  const txt = find<Extract<DnsRecord, { entries: readonly Uint8Array[] }>>(records, instance, TYPE.TXT)[0];
  const map = txt ? txtToMap(txt.entries) : new Map<string, string | true>();
  const v4 = find<Extract<DnsRecord, { address: string }>>(records, srv.target, TYPE.A).map((r) => r.address);
  const v6 = find<Extract<DnsRecord, { address: string }>>(records, srv.target, TYPE.AAAA).map((r) => r.address);
  const addresses = [...new Set([...v4, ...v6])];
  const vText = map.get('v');
  const protocol = typeof vText === 'string' && /^\d{1,5}$/.test(vText) && Number(vText) <= 65535 ? Number(vText) : undefined;
  return { srv, map, addresses: addresses.length > 0 ? addresses : [...fallback], protocol };
}

/** A peer from records (cache or packet); undefined until the SRV is known. */
export function readSudocadePeer(instance: DnsName, records: readonly DnsRecord[], fallbackAddresses: readonly string[] = []): SudocadePeer | undefined {
  const r = resolve(instance, records, fallbackAddresses);
  if (!r) return undefined;
  const label = instance[0] ?? '';
  const n = r.map.get('n');
  return {
    instance: cleanUntrustedText(label, 63),
    id: isInstanceId(label) ? label : undefined,
    displayName: cleanDisplayName(typeof n === 'string' ? n : label) || 'Unnamed duck',
    protocol: r.protocol,
    port: r.srv.port,
    host: cleanUntrustedText(r.srv.target.join('.'), 255),
    addresses: r.addresses,
  };
}

export function readJoiner(instance: DnsName, records: readonly DnsRecord[], fallbackAddresses: readonly string[] = []): SudocadeJoiner | undefined {
  const r = resolve(instance, records, fallbackAddresses);
  const label = instance[0] ?? '';
  const to = r?.map.get('to');
  if (!r || !isInstanceId(label) || typeof to !== 'string' || !isInstanceId(to)) return undefined;
  return { id: label, to, protocol: r.protocol, port: r.srv.port, addresses: r.addresses };
}
