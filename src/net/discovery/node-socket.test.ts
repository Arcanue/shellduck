import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { InterfaceWatcher, isEui64, planInterfaces, problemOf, sameAddressSet } from './node-socket.js';

function v4(address: string, internal = false): NetworkInterfaceInfo {
  return { address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal, cidr: `${address}/24` };
}
function v6(address: string, scopeid: number, internal = false): NetworkInterfaceInfo {
  return { address, netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '00:00:00:00:00:00', internal, cidr: `${address}/64`, scopeid };
}

describe('interface plan per platform (no sockets opened)', () => {
  it('macOS: joins Wi-Fi and Ethernet, skips loopback, AWDL, low-latency WLAN, tunnels and bridges', () => {
    const plan = planInterfaces(
      {
        lo0: [v4('127.0.0.1', true), v6('::1', 0, true)],
        en0: [v4('192.168.1.20'), v6('fe80::1c2b:3aff:fe4d:5e6f', 11)],
        en7: [v4('10.0.0.4')],
        awdl0: [v6('fe80::aa', 12)],
        llw0: [v6('fe80::bb', 13)],
        utun3: [v6('fe80::cc', 14)],
        bridge100: [v4('192.168.64.1')],
      },
      'darwin',
    );
    expect(plan.v4).toEqual([
      { name: 'en0', address: '192.168.1.20' },
      { name: 'en7', address: '10.0.0.4' },
    ]);
    expect(plan.v6).toEqual([{ name: 'en0', scope: 'en0' }]);
    expect(plan.announce).toEqual(['192.168.1.20', '10.0.0.4']);
    expect([...plan.skipped].sort()).toEqual(['awdl0', 'bridge100', 'llw0', 'utun3']);
  });

  it('Windows: names IPv6 interfaces by numeric scope id', () => {
    const plan = planInterfaces({ 'Wi-Fi': [v4('192.168.1.30'), v6('fe80::5', 17)], 'Loopback Pseudo-Interface 1': [v4('127.0.0.1', true)] }, 'win32');
    expect(plan.v6).toEqual([{ name: 'Wi-Fi', scope: '17' }]);
    expect(plan.v4).toEqual([{ name: 'Wi-Fi', address: '192.168.1.30' }]);
  });

  it('Linux: skips docker and veth, ignores IPv4 link-local, announces only IPv4 beside it', () => {
    const plan = planInterfaces(
      {
        wlan0: [v4('192.168.1.40'), v6('fe80::7', 3), v6('fd00::40', 0)],
        docker0: [v4('172.17.0.1')],
        veth12ab: [v6('fe80::9', 9)],
        eth1: [v4('169.254.10.10')],
      },
      'linux',
    );
    expect(plan.v4).toEqual([{ name: 'wlan0', address: '192.168.1.40' }]);
    expect(plan.v6).toEqual([{ name: 'wlan0', scope: 'wlan0' }]);
    expect(plan.announce).toEqual(['192.168.1.40']);
    expect([...plan.skipped].sort()).toEqual(['docker0', 'veth12ab']);
  });

  it('announces a link-local IPv6 address only when the interface has nothing else', () => {
    const plan = planInterfaces({ en1: [v6('fe80::42', 5)] }, 'darwin');
    expect(plan.announce).toEqual(['fe80::42']);
  });

  it('Windows: skips the Hyper-V, VirtualBox and VMware adapters', () => {
    const plan = planInterfaces(
      {
        'Wi-Fi': [v4('192.168.1.30')],
        'vEthernet (Default Switch)': [v4('172.20.0.1')],
        'VirtualBox Host-Only Network': [v4('192.168.56.1')],
        'VMware Network Adapter VMnet8': [v4('192.168.80.1')],
      },
      'win32',
    );
    expect(plan.v4).toEqual([{ name: 'Wi-Fi', address: '192.168.1.30' }]);
    expect(plan.skipped.length).toBe(3);
  });
});

describe('IPv6 privacy of the announced addresses', () => {
  it('recognises EUI-64 interface ids (built from the MAC)', () => {
    expect(isEui64('2001:db8::1c2b:3aff:fe4d:5e6f')).toBe(true);
    expect(isEui64('fe80::21b:63ff:fe94:1234%en0')).toBe(true);
    expect(isEui64('2001:db8::5d1a:93c4:7e21:b0a8')).toBe(false);
    expect(isEui64('fd00::40')).toBe(false);
    expect(isEui64('192.168.1.1')).toBe(false);
    expect(isEui64('not an address')).toBe(false);
  });

  it('never announces a global or stable IPv6 address when the interface has IPv4', () => {
    const plan = planInterfaces(
      { en0: [v4('192.168.1.20'), v6('fe80::1c2b:3aff:fe4d:5e6f', 4), v6('2001:db8::1c2b:3aff:fe4d:5e6f', 0), v6('2001:db8::5d1a:93c4:7e21:b0a8', 0), v6('fd12::7', 0)] },
      'darwin',
    );
    expect(plan.announce).toEqual(['192.168.1.20']);
    // IPv6 multicast still works on the interface (receiving and asking), only the AAAA is held back.
    expect(plan.v6).toEqual([{ name: 'en0', scope: 'en0' }]);
  });

  it('on an IPv6-only interface announces only addresses without the MAC in them', () => {
    const plan = planInterfaces({ en0: [v6('fe80::1c2b:3aff:fe4d:5e6f', 4), v6('2001:db8::1c2b:3aff:fe4d:5e6f', 0), v6('2001:db8::5d1a:93c4:7e21:b0a8', 0)] }, 'linux');
    expect(plan.announce).toEqual(['2001:db8::5d1a:93c4:7e21:b0a8']);
    const onlyMac = planInterfaces({ en0: [v6('fe80::1c2b:3aff:fe4d:5e6f', 4)] }, 'linux');
    expect(onlyMac.announce).toEqual([]);
  });
});

describe('interface watcher (a Wi-Fi switch)', () => {
  it('reports new announced addresses once, and nothing while they stay the same', () => {
    let ifaces: Record<string, NetworkInterfaceInfo[]> = { en0: [v4('192.168.1.20')] };
    const w = new InterfaceWatcher(() => ifaces, 'darwin');
    expect(w.plan.announce).toEqual(['192.168.1.20']);
    expect(w.check()).toBeUndefined();
    ifaces = { en0: [v4('10.1.2.3')] };
    expect(w.check()).toEqual(['10.1.2.3']);
    expect(w.plan.v4).toEqual([{ name: 'en0', address: '10.1.2.3' }]);
    expect(w.check()).toBeUndefined();
    ifaces = { en0: [v4('10.1.2.3')], en7: [v4('10.9.9.9')] };
    expect(w.check()).toEqual(['10.1.2.3', '10.9.9.9']);
  });

  it('survives an interface read that throws', () => {
    let fail = false;
    const w = new InterfaceWatcher(() => {
      if (fail) throw new Error('uv_interface_addresses');
      return { en0: [v4('192.168.1.20')] };
    }, 'linux');
    fail = true;
    expect(w.check()).toBeUndefined();
    expect(w.plan.announce).toEqual(['192.168.1.20']);
  });

  it('compares address sets without caring about order or case', () => {
    expect(sameAddressSet(['a', 'B'], ['b', 'A'])).toBe(true);
    expect(sameAddressSet(['a'], ['a', 'b'])).toBe(false);
  });
});

describe('system errors become problems the explainer knows', () => {
  const err = (code: string) => Object.assign(new Error(`send ${code}`), { code });
  it('maps the codes', () => {
    expect(problemOf(err('EHOSTUNREACH')).problem).toBe('blocked');
    expect(problemOf(err('EPERM')).problem).toBe('blocked');
    expect(problemOf(err('EADDRINUSE')).problem).toBe('port-in-use');
    expect(problemOf(err('ENETUNREACH')).problem).toBe('no-network');
    expect(problemOf(err('EWHATEVER'))).toEqual({ problem: 'failed', detail: 'send EWHATEVER' });
    expect(problemOf('plain').problem).toBe('failed');
  });
});
