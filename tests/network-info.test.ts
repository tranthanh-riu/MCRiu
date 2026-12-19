import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAddress, getLocalAddresses } from '../backend/src/services/network-info.js';

test('classifyAddress: LAN, VPN, card ảo', () => {
  assert.equal(classifyAddress('Wi-Fi', '192.168.1.21'), 'lan');
  assert.equal(classifyAddress('Ethernet', '10.0.0.5'), 'lan');
  assert.equal(classifyAddress('Ethernet 2', '172.20.3.4'), 'lan');
  assert.equal(classifyAddress('Radmin VPN', '26.12.34.56'), 'radmin');
  assert.equal(classifyAddress('Hamachi', '25.1.2.3'), 'hamachi');
  assert.equal(classifyAddress('ZeroTier One [abc]', '10.147.17.5'), 'zerotier');
  assert.equal(classifyAddress('Tailscale', '100.101.102.103'), 'tailscale');
  assert.equal(classifyAddress('vEthernet (WSL)', '172.28.0.1'), null);
  assert.equal(classifyAddress('VirtualBox Host-Only Network', '192.168.56.1'), null);
  assert.equal(classifyAddress('Ethernet', '8.8.8.8'), null); // IP công khai gắn thẳng: không coi là LAN
});

test('getLocalAddresses: bỏ IPv6, loopback, card ảo; Wi-Fi lên đầu', () => {
  const mk = (address: string, family: 'IPv4' | 'IPv6' = 'IPv4', internal = false) =>
    ({ address, family, internal, netmask: '', mac: '', cidr: null }) as any;
  const res = getLocalAddresses({
    'Loopback Pseudo-Interface 1': [mk('127.0.0.1', 'IPv4', true)],
    'vEthernet (Default Switch)': [mk('172.17.0.1')],
    Ethernet: [mk('192.168.0.10'), mk('fe80::1', 'IPv6')],
    'Wi-Fi': [mk('192.168.1.21')],
    'Radmin VPN': [mk('26.5.5.5')],
  });
  assert.deepEqual(
    res.map((a) => [a.ip, a.kind]),
    [
      ['192.168.1.21', 'lan'],
      ['192.168.0.10', 'lan'],
      ['26.5.5.5', 'radmin'],
    ]
  );
});
