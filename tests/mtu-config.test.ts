import { describe, expect, it } from 'vitest';
import { DEFAULTS, type MtuSettings, calculate } from '../src/lib/mtu';
import { type PlatformConfig, configFor } from '../src/lib/mtu-config';

const config = (s: Partial<MtuSettings>) => {
	const settings = { ...DEFAULTS, ...s };
	return configFor(settings, calculate(settings));
};
const platform = (s: Partial<MtuSettings>, name: PlatformConfig['platform']) => config(s).find((p) => p.platform === name);
const ios = (s: Partial<MtuSettings>) => platform(s, 'Cisco IOS-XE')!;
const nxos = (s: Partial<MtuSettings>) => platform(s, 'Cisco NX-OS')!;
const text = (p: PlatformConfig) => p.blocks.map((b) => b.text).join('\n');

describe('Cisco IOS-XE', () => {
	it('sets MTU and MSS for both IP versions on a GRE tunnel', () => {
		expect(text(ios({ tunnel: 'gre' }))).toBe(['interface Tunnel0', ' ip mtu 1476', ' ip tcp adjust-mss 1436', ' ipv6 mtu 1476', ' ipv6 tcp adjust-mss 1416'].join('\n'));
	});

	it('uses the tunnel MTU for GRE over IPsec', () => {
		const p = ios({ tunnel: 'gre', ipsec: 'transport', cipher: 'cbc-sha256' });
		expect(p.blocks[0].title).toBe('Tunnel interface, with tunnel protection');
		expect(p.blocks[0].text).toContain(' ip mtu 1434\n ip tcp adjust-mss 1394');
	});

	it('treats tunnel-mode IPsec without an overlay as a virtual tunnel interface', () => {
		const p = ios({ ipsec: 'tunnel', cipher: 'gcm', natt: true });
		expect(p.blocks[0].text).toContain(' ip mtu 1438\n ip tcp adjust-mss 1398');
		expect(p.notes.join(' ')).toMatch(/crypto map/);
	});

	it('uses the cloud’s MTU and MSS on a tunnel to its VPN gateway', () => {
		const lines = (gateway: MtuSettings['gateway']) => text(ios({ ipsec: 'tunnel', gateway }));
		expect(lines('aws')).toBe(['interface Tunnel0', ' ip mtu 1446', ' ip tcp adjust-mss 1406', ' ipv6 mtu 1446', ' ipv6 tcp adjust-mss 1386'].join('\n'));
		expect(lines('azure')).toBe(['interface Tunnel0', ' ip mtu 1400', ' ip tcp adjust-mss 1350', ' ipv6 mtu 1400', ' ipv6 tcp adjust-mss 1340'].join('\n'));
		expect(text(ios({ ipsec: 'tunnel', gateway: 'azure', pppoe: true }))).toContain('interface Dialer1\n ip mtu 1492');
	});

	it('follows Cisco’s PPPoE example: ip mtu on the dialer, adjust-mss on the LAN', () => {
		const p = ios({ pppoe: true });
		expect(p.blocks.map((b) => b.text)).toEqual([
			['interface Dialer1', ' ip mtu 1492', ' ipv6 mtu 1492'].join('\n'),
			['interface GigabitEthernet0/0/1', ' ip tcp adjust-mss 1452', ' ipv6 tcp adjust-mss 1432'].join('\n'),
		]);
	});

	it('puts adjust-mss on the tunnel, not the LAN, for a tunnel over PPPoE', () => {
		const p = ios({ pppoe: true, tunnel: 'gre', ipsec: 'transport', cipher: 'cbc-sha256' });
		expect(p.blocks.map((b) => b.title)).toEqual(['Tunnel interface, with tunnel protection', 'PPPoE dialer']);
		expect(text(p)).toContain(' ip mtu 1418\n ip tcp adjust-mss 1378');
		expect(text(p)).not.toContain('GigabitEthernet0/0/1');
	});

	it('raises the access link for RFC 4638 when solving for the underlay', () => {
		expect(text(ios({ mode: 'outer', pppoe: true }))).toContain('interface GigabitEthernet0/0/0\n mtu 1508');
	});

	it('raises the underlay interface only when it needs more than 1500', () => {
		expect(text(ios({ mode: 'outer', tunnel: 'gre' }))).toContain('interface GigabitEthernet0/0/0\n mtu 1524');
		const small = ios({ mode: 'outer', want: 1400, tunnel: 'gre' });
		expect(text(small)).not.toContain('GigabitEthernet');
		expect(small.notes.join(' ')).toMatch(/already carries/);
	});

	it('leaves out MSS lines outside the documented ranges', () => {
		const jumbo = ios({ tunnel: 'gre', mtu: 9000 });
		expect(text(jumbo)).toBe(['interface Tunnel0', ' ip mtu 8976', ' ipv6 mtu 8976'].join('\n'));
		expect(jumbo.notes.join(' ')).toMatch(/above 1460/);
		expect(jumbo.notes.join(' ')).toMatch(/above 1440/);
		const tiny = ios({ tunnel: 'gre', mtu: 520 });
		expect(text(tiny)).toBe(['interface Tunnel0', ' ip mtu 496'].join('\n'));
		expect(tiny.notes.join(' ')).toMatch(/below 500/);
		expect(tiny.notes.join(' ')).toMatch(/below 1280/);
	});

	it('says why nothing is offered', () => {
		expect(ios({ tunnel: 'vxlan', mode: 'outer' }).notes.join(' ')).toMatch(/not offered/);
		expect(ios({ tunnel: 'wireguard' }).blocks).toEqual([]);
		expect(ios({}).notes[0]).toMatch(/Nothing to set/);
	});
});

describe('Cisco NX-OS', () => {
	it('sets the tunnel MTU and explains there is no MSS adjustment', () => {
		const p = nxos({ tunnel: 'gre' });
		expect(text(p)).toBe('interface tunnel1\n  mtu 1476');
		expect(p.notes.join(' ')).toMatch(/ip tcp mss sets only its own sessions/);
	});

	it('offers nothing for what NX-OS does not support', () => {
		expect(nxos({ tunnel: 'gre', grekey: true }).notes[0]).toMatch(/RFC 2784/);
		expect(nxos({ tunnel: 'gre', ipsec: 'transport' }).notes[0]).toMatch(/IPsec/);
		expect(nxos({ pppoe: true }).notes[0]).toMatch(/PPPoE/);
		expect(nxos({ tunnel: 'wireguard' }).blocks).toEqual([]);
	});

	it('uses 9216 on VXLAN fabric interfaces and states the minimum', () => {
		const p = nxos({ mode: 'outer', tunnel: 'vxlan' });
		expect(text(p)).toBe('interface Ethernet1/1\n  mtu 9216');
		expect(p.notes.join(' ')).toMatch(/at least 1550/);
		expect(nxos({ mode: 'outer', tunnel: 'vxlan', want: 9200 }).blocks).toEqual([]);
		expect(nxos({ tunnel: 'vxlan' }).notes[0]).toMatch(/solve for the underlay/);
	});

	it('raises MPLS core interfaces when they need more than 1500', () => {
		expect(text(nxos({ mode: 'outer', mpls: 2 }))).toBe('interface Ethernet1/1\n  mtu 1508');
	});
});

describe('WireGuard on Linux', () => {
	it('is offered only for WireGuard', () => {
		expect(config({ tunnel: 'gre' }).map((p) => p.platform)).toEqual(['Cisco IOS-XE', 'Cisco NX-OS']);
	});

	it('sets the MTU and clamps the MSS both ways for both IP versions', () => {
		const p = platform({ tunnel: 'wireguard', outer: 6 }, 'WireGuard on Linux')!;
		expect(p.blocks.map((b) => b.text)).toEqual([
			'[Interface]\nMTU = 1420',
			[
				'iptables -t mangle -A FORWARD -o wg0 -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1380',
				'iptables -t mangle -A FORWARD -i wg0 -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1380',
				'ip6tables -t mangle -A FORWARD -o wg0 -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1360',
				'ip6tables -t mangle -A FORWARD -i wg0 -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1360',
			].join('\n'),
			[
				'table inet mss-clamp {',
				'\tchain forward {',
				'\t\ttype filter hook forward priority mangle; policy accept;',
				'\t\toifname "wg0" meta nfproto ipv4 tcp flags syn tcp option maxseg size set 1380',
				'\t\tiifname "wg0" meta nfproto ipv4 tcp flags syn tcp option maxseg size set 1380',
				'\t\toifname "wg0" meta nfproto ipv6 tcp flags syn tcp option maxseg size set 1360',
				'\t\tiifname "wg0" meta nfproto ipv6 tcp flags syn tcp option maxseg size set 1360',
				'\t}',
				'}',
			].join('\n'),
		]);
	});
});

it('offers no config when the result is an error', () => {
	expect(config({ mtu: 40, tunnel: 'gre' })).toEqual([]);
});

it('gives no IOS-XE config for an MTU no interface takes', () => {
	const p = ios({ mode: 'outer', want: 12000, tunnel: 'gre' });
	expect([p.blocks, p.notes]).toEqual([[], ['12024 is above 9216, the most an IOS-XE interface takes, so no config is given.']]);
	expect(ios({ mode: 'outer', want: 9192, tunnel: 'gre' }).blocks).toHaveLength(2);
});

it('says the dialer’s own MTU comes first above 1500', () => {
	expect(ios({ mode: 'outer', pppoe: true, tunnel: 'gre' }).notes.join(' ')).toContain('raise it to 1524 first');
	expect(ios({ mode: 'outer', pppoe: true }).notes.join(' ')).not.toContain('dialer’s own');
});

it('ignores a GRE key left ticked when the tunnel is IP-in-IP', () => {
	expect(text(nxos({ tunnel: 'ipip', grekey: true }))).toBe('interface tunnel1\n  mtu 1480');
});
