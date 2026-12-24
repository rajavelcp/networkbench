import { describe, expect, it } from 'vitest';
import type { Packet as Probe } from '../src/lib/acl/analyze';
import { DEFAULTS, type FlowInput, buildCapture, captures } from '../src/lib/capture/build';
import { decodeFlows } from '../src/lib/capture/state';
import { type Family, bitsOf, formatAddress, maskFromPrefix, parseAddress } from '../src/lib/ip';
import { decodePacket } from '../src/lib/packet';
import { bytes, dot1q, ethernet, gre, icmp, ipv4, ipv6, tcp, udp } from '../src/lib/packet-build';
import { exampleById } from '../src/lib/packet-examples';
import { parseFilter, testPacket } from '../src/lib/packet-filter';
import { testPacket as aclTest } from '../src/lib/acl/analyze';
import { type Acl, parseConfig } from '../src/lib/acl/cisco';
import { encodeTryPacket, readTryPacket, tryPacketWords } from '../src/lib/acl/packet-param';
import { aclLink, captureLink, filterFlows, flowWords, packetFlows, qosLink } from '../src/lib/packet-handoff';

const A = '00:00:5e:00:53:0a';
const B = '00:00:5e:00:53:01';

const flowsOf = (id: string) => exampleById(id)!.packets.map((p) => packetFlows(decodePacket(p)));
const flow = (protocol: FlowInput['protocol'], a: string, aPorts: string, b: string, bPorts: string, oneWay = false): FlowInput => ({
	protocol,
	a: { address: a, ports: aPorts },
	b: { address: b, ports: bPorts },
	oneWay,
});

const translate = (text: string) => {
	const parsed = parseFilter(text);
	if (!parsed.ok) throw new Error(`${text}: ${parsed.error}`);
	return filterFlows(parsed.filter);
};

describe('a packet’s flow', () => {
	it('is the packet’s own addresses, protocol and ports, both ways', () => {
		expect(flowsOf('tcp')[0]).toEqual([
			{
				role: '',
				flow: flow('tcp', '192.0.2.10', '51514', '203.0.113.5', '443'),
				notes: [],
				acl: { protocol: 6, src: '192.0.2.10', dst: '203.0.113.5', sport: 51514, dport: 443, established: false, dscp: 0, cos: 'untagged' },
			},
		]);
		expect(flowsOf('dns')[0][0].flow).toEqual(flow('udp', '192.0.2.10', '51000', '192.0.2.53', '53'));
		expect(flowsOf('ping')[0][0].flow).toEqual(flow('icmp', '192.0.2.10', '', '203.0.113.5', ''));
		expect(flowsOf('ping6')[0][0].flow.protocol).toBe('icmp');
	});

	it('offers the outer and the inner header of a tunnel, never choosing', () => {
		const [request] = flowsOf('vxlan');
		expect(request.map((f) => f.role)).toEqual(['outer', 'inner']);
		expect(request[0].flow).toEqual(flow('udp', '198.51.100.1', '52011', '198.51.100.2', '4789'));
		expect(request[1].flow).toEqual(flow('icmp', '192.0.2.10', '', '192.0.2.20', ''));
		// GRE has no flow protocol of its own: the outer flow takes every protocol, and says so.
		const [outer] = flowsOf('gre')[0];
		expect(outer.flow.protocol).toBe('ip');
		expect(outer.notes.join(' ')).toContain('IP protocol 47');
	});

	it('leaves out the header an ICMP error quotes', () => {
		const error = flowsOf('traceroute').flat().filter((f) => f.flow.protocol === 'icmp');
		expect(error.length).toBeGreaterThan(0);
		for (const f of flowsOf('traceroute').flat()) expect(f.role).not.toBe('quoted');
	});

	it('gives a fragment its addresses only, and says why', () => {
		const frame = Uint8Array.from(ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 6 }, tcp(40000, 443, { flags: 0x10 }))));
		frame[14 + 6] |= 0x20;
		const [f] = packetFlows(decodePacket(frame));
		expect(f.flow).toEqual(flow('ip', '192.0.2.10', '', '198.51.100.20', ''));
		expect(f.notes.join(' ')).toContain('fragment');
	});

	it('has no flow for a packet without IP', () => {
		expect(flowsOf('arp')[0]).toEqual([]);
		expect(flowsOf('stp')[0]).toEqual([]);
	});

	it('captures the packet and its reply, in every example', () => {
		for (const id of ['tcp', 'dns', 'ping', 'ping6', 'vxlan', 'esp', 'traceroute', 'dhcp', 'neighbor']) {
			for (const packet of exampleById(id)!.packets) {
				for (const { flow: f } of packetFlows(decodePacket(packet))) {
					const { errors, rules } = buildCapture({ ...DEFAULTS, flows: [f] });
					expect(errors, id).toEqual([]);
					const a = parseAddress(f.a.address)!;
					const b = parseAddress(f.b.address)!;
					const protocol = { tcp: 6, udp: 17, icmp: a.family === 4 ? 1 : 58, ip: 47 }[f.protocol];
					const ports = (text = '') => (text ? Number(text) : undefined);
					expect(captures(rules, { family: a.family, protocol, src: a.value, dst: b.value, sport: ports(f.a.ports), dport: ports(f.b.ports) }), id).toBe(true);
					expect(captures(rules, { family: a.family, protocol, src: b.value, dst: a.value, sport: ports(f.b.ports), dport: ports(f.a.ports) }), id).toBe(true);
				}
			}
		}
	});

	it('links to the capture builder with the flow in its own form', () => {
		const link = captureLink([flow('tcp', '192.0.2.10', '49152', '2001:db8::1', '443')]);
		expect(link.startsWith('/tools/capture/?f=')).toBe(true);
		expect(decodeFlows(new URL(link, 'https://x').searchParams.get('f')!)).toEqual([flow('tcp', '192.0.2.10', '49152', '2001:db8::1', '443')]);
	});
});

describe('a packet for the ACL analyzer', () => {
	it('is read from the bytes: ports and ACK or RST, ICMP type and code, or the protocol', () => {
		const tcpFlows = flowsOf('tcp');
		expect(tcpFlows[1][0].acl).toEqual({ protocol: 6, src: '203.0.113.5', dst: '192.0.2.10', sport: 443, dport: 51514, established: true, dscp: 0, cos: 'untagged' });
		expect(flowsOf('ping')[0][0].acl).toEqual({ protocol: 1, src: '192.0.2.10', dst: '203.0.113.5', icmpType: 8, icmpCode: 0, dscp: 0, cos: 'untagged' });
		expect(flowsOf('ping6')[0][0].acl).toMatchObject({ protocol: 58, icmpType: 128, icmpCode: 0 });
		expect(flowsOf('gre')[0][0].acl).toMatchObject({ protocol: 47 });
		// A tunnel: the outer UDP packet and the inner ping, each its own test.
		expect(flowsOf('vxlan')[0].map((f) => f.acl?.protocol)).toEqual([17, 1]);
	});

	it('carries the CoS of the outer tag, untagged, or none when there is no Ethernet frame', () => {
		const inner = ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 6 }, tcp(40000, 443, { flags: 0x10 }));
		const tagged = bytes(ethernet(B, A, 0x8100, dot1q(10, 0x0800, inner, 5)));
		expect(packetFlows(decodePacket(tagged))[0].acl).toMatchObject({ cos: 5 });
		// QinQ: the outer tag's priority, as "match cos" reads it.
		const qinq = bytes(ethernet(B, A, 0x88a8, dot1q(100, 0x8100, dot1q(10, 0x0800, inner, 2), 3)));
		expect(packetFlows(decodePacket(qinq))[0].acl).toMatchObject({ cos: 3 });
		expect(packetFlows(decodePacket(bytes(inner), 'ip'))[0].acl).not.toHaveProperty('cos');
		// Behind GRE there is no frame of its own.
		const tunneled = bytes(ethernet(B, A, 0x0800, ipv4({ src: '198.51.100.1', dst: '198.51.100.2', proto: 47 }, gre(0x0800, inner))));
		expect(packetFlows(decodePacket(tunneled)).map((f) => f.acl?.cos)).toEqual(['untagged', undefined]);
		expect(readTryPacket('6 192.0.2.10 203.0.113.5 1 2 dscp 46 cos untagged')).toMatchObject({ dscp: 46, cos: 'untagged' });
		expect(readTryPacket('47 192.0.2.10 203.0.113.5 cos 5')).toEqual({ protocol: 47, src: '192.0.2.10', dst: '203.0.113.5', cos: 5 });
		for (const bad of ['47 192.0.2.10 203.0.113.5 cos 8', '47 192.0.2.10 203.0.113.5 cos none', '47 192.0.2.10 203.0.113.5 cos 1 dscp 2']) expect(readTryPacket(bad), bad).toBeNull();
		expect(tryPacketWords(readTryPacket('47 192.0.2.10 203.0.113.5 dscp 46 cos 5')!)).toBe('IP protocol 47 from 192.0.2.10 to 203.0.113.5, DSCP 46, CoS 5');
		expect(new URL(qosLink({ protocol: 47, src: '192.0.2.10', dst: '203.0.113.5', cos: 'untagged' }), 'https://x').searchParams.get('packet')).toBe('47 192.0.2.10 203.0.113.5 cos untagged');
	});

	it('carries the DSCP from the IPv4 ToS byte or the IPv6 traffic class', () => {
		const v4 = Uint8Array.from(ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 17, dscp: 46 }, udp(5004, 5004, [1, 2, 3, 4]))));
		// ECN bits set as well, which are not part of the DSCP.
		v4[14 + 1] |= 0x03;
		expect(packetFlows(decodePacket(v4))[0].acl).toMatchObject({ protocol: 17, dscp: 46 });
		const v6 = Uint8Array.from(ethernet(B, A, 0x86dd, ipv6({ src: '2001:db8::1', dst: '2001:db8::2', next: 6, dscp: 34 }, tcp(40000, 443, { flags: 0x10 }))));
		expect(packetFlows(decodePacket(v6))[0].acl).toMatchObject({ protocol: 6, dscp: 34 });
		const v6gre = Uint8Array.from(ethernet(B, A, 0x86dd, ipv6({ src: '2001:db8::1', dst: '2001:db8::2', next: 47, dscp: 63 }, [0, 0, 0x08, 0x00])));
		expect(packetFlows(decodePacket(v6gre))[0].acl).toMatchObject({ protocol: 47, dscp: 63 });
	});

	it('is not offered for what the packet test does not model, with the reason', () => {
		const frame = Uint8Array.from(ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 6 }, tcp(40000, 443, { flags: 0x10 }))));
		frame[14 + 6] |= 0x20;
		const [fragment] = packetFlows(decodePacket(frame));
		expect(fragment.acl).toBeNull();
		expect(fragment.aclReason).toContain('fragment');
		// A hop-by-hop options header before TCP.
		const hop = [6, 0, 1, 4, 0, 0, 0, 0];
		const [extended] = packetFlows(decodePacket(bytes(ethernet(B, A, 0x86dd, ipv6({ src: '2001:db8::1', dst: '2001:db8::2', next: 0 }, [...hop, ...tcp(40000, 443, { flags: 0x10 })])))));
		expect(extended.acl).toBeNull();
		expect(extended.aclReason).toContain('extension headers');
		// The capture kept only the start of the TCP header.
		const cut = bytes(ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 6 }, tcp(40000, 443, { flags: 0x10 })))).slice(0, 14 + 20 + 10);
		const [short] = packetFlows(decodePacket(cut));
		expect(short.acl).toBeNull();
		expect(short.aclReason).toContain('cut short');
	});

	it('goes through the link unchanged, and a link that does not read is refused', () => {
		for (const id of ['tcp', 'dns', 'ping', 'ping6', 'vxlan', 'gre', 'esp', 'traceroute', 'neighbor']) {
			for (const packet of exampleById(id)!.packets) {
				for (const { acl } of packetFlows(decodePacket(packet))) {
					if (!acl) continue;
					const link = new URL(aclLink(acl), 'https://x');
					expect(link.pathname).toBe('/tools/acl-analyzer/');
					expect(readTryPacket(link.searchParams.get('packet')!)).toEqual(acl);
				}
			}
		}
		expect(encodeTryPacket({ protocol: 6, src: '192.0.2.10', dst: '203.0.113.5', sport: 51514, dport: 443, established: true })).toBe('6 192.0.2.10 203.0.113.5 51514 443 est');
		expect(encodeTryPacket({ protocol: 6, src: '192.0.2.10', dst: '203.0.113.5', sport: 51514, dport: 443, established: true, dscp: 46 })).toBe('6 192.0.2.10 203.0.113.5 51514 443 est dscp 46');
		// A link from before the DSCP was carried still reads, with the DSCP not known.
		expect(readTryPacket('47 192.0.2.10 203.0.113.5')).toEqual({ protocol: 47, src: '192.0.2.10', dst: '203.0.113.5' });
		expect(readTryPacket('1 192.0.2.10 203.0.113.5 8 0 dscp 0')).toEqual({ protocol: 1, src: '192.0.2.10', dst: '203.0.113.5', icmpType: 8, icmpCode: 0, dscp: 0 });
		for (const bad of ['', '6 192.0.2.10 203.0.113.5', '47 192.0.2.10 203.0.113.5 dscp 64', '47 192.0.2.10 203.0.113.5 dscp ef', '47 192.0.2.10 203.0.113.5 dscp', '17 192.0.2.10 203.0.113.5 1 2 dscp 1 dscp 2', '6 192.0.2.10 2001:db8::1 1 2', '17 192.0.2.10 203.0.113.5 1 2 est', '1 2001:db8::1 2001:db8::2 128 0', '6 192.0.2.10 203.0.113.5 1 70000', '47 192.0.2.10 203.0.113.5 1', '300 192.0.2.10 203.0.113.5']) {
			expect(readTryPacket(bad), bad).toBeNull();
		}
		expect(tryPacketWords(readTryPacket('6 192.0.2.10 203.0.113.5 51514 443 est')!)).toBe('TCP from 192.0.2.10 port 51514 to 203.0.113.5 port 443, with ACK or RST set');
		expect(tryPacketWords(readTryPacket('47 192.0.2.10 203.0.113.5 dscp 46')!)).toBe('IP protocol 47 from 192.0.2.10 to 203.0.113.5, DSCP 46');
	});

	it('is decided by the ACL engine as the bytes say', () => {
		const config = [
			'ip access-list extended EDGE',
			' 10 permit tcp any host 203.0.113.5 eq 443',
			' 20 permit tcp host 203.0.113.5 eq 443 any established',
			' 25 deny tcp any any dscp ef',
			' 30 permit icmp any any echo',
			' 40 deny ip any any',
		].join('\n');
		const acl = parseConfig(config, 'ios').lists.find((l): l is Acl => l.kind === 'acl')!;
		const decide = (id: string, n: number) => {
			const p = readTryPacket(encodeTryPacket(flowsOf(id)[n][0].acl!))!;
			const src = parseAddress(p.src)!;
			return acl.entries[aclTest(acl, { ...p, family: src.family, src: src.value, dst: parseAddress(p.dst)!.value }).decided].text.trim();
		};
		// The SYN to port 443; the SYN-ACK back, with ACK set, so "established" holds.
		expect(decide('tcp', 0)).toMatch(/^10 /);
		expect(decide('tcp', 1)).toMatch(/^20 /);
		// The echo request, and the echo reply, which line 30 does not name.
		expect(decide('ping', 0)).toMatch(/^30 /);
		expect(decide('ping', 1)).toMatch(/^40 /);
		// TCP marked EF meets line 25; the same packet unmarked goes on to line 40.
		const marked = (dscp: number) => {
			const frame = bytes(ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 6, dscp }, tcp(40000, 443, { flags: 0x10 }))));
			const p = readTryPacket(encodeTryPacket(packetFlows(decodePacket(frame))[0].acl!))!;
			return acl.entries[aclTest(acl, { ...p, family: 4, src: parseAddress(p.src)!.value, dst: parseAddress(p.dst)!.value }).decided].text.trim();
		};
		expect(marked(46)).toMatch(/^25 /);
		expect(marked(0)).toMatch(/^40 /);
	});
});

describe('a filter’s flows', () => {
	it('turns the usual filters into flows', () => {
		expect(translate('ip.addr == 192.0.2.10 and tcp.port == 443')).toEqual({
			ok: true,
			flows: [flow('tcp', '192.0.2.10', '443', 'any', ''), flow('tcp', '192.0.2.10', '', 'any', '443')],
		});
		expect(translate('ip.src == 192.0.2.10 and ip.dst == 198.51.100.0/24 and udp.dstport == 53')).toEqual({
			ok: true,
			flows: [flow('udp', '192.0.2.10', '', '198.51.100.0/24', '53', true)],
		});
		expect(translate('tcp')).toEqual({ ok: true, flows: [flow('tcp', 'any', '', 'any', '')] });
		expect(translate('icmpv6')).toEqual({ ok: true, flows: [flow('icmp', '::/0', '', '::/0', '')] });
		expect(translate('tcp.port in {80, 443, 8000..8080}')).toEqual({ ok: true, flows: [flow('tcp', 'any', '80,443,8000-8080', 'any', '')] });
	});

	it('says each flow in words', () => {
		const words = (text: string) => {
			const result = translate(text);
			if (!result.ok) throw new Error(result.reason);
			return result.flows.map(flowWords);
		};
		expect(words('ip.src == 192.0.2.0/24 and ip.dst == 198.51.100.20 and tcp.dstport in {80, 443}')).toEqual([
			'TCP from 192.0.2.0/24 to 198.51.100.20 ports 80 or 443, that way only',
		]);
		expect(words('udp.port == 53 and ip.addr == 192.0.2.53')).toEqual([
			'UDP between 192.0.2.53 port 53 and any address, both ways',
			'UDP between any address port 53 and 192.0.2.53, both ways',
		]);
		expect(words('icmpv6')).toEqual(['ICMPv6 between any IPv6 address and any IPv6 address, both ways']);
		expect(words('ip.addr == 192.0.2.10')).toEqual(['Any protocol between 192.0.2.10 and any address, both ways']);
		expect(flowWords(flow('icmp', 'any', '', 'any', ''))).toBe('ICMP or ICMPv6 between any address and any address, both ways');
	});

	it('refuses what a flow cannot say, with the reason', () => {
		const reason = (text: string) => {
			const result = translate(text);
			if (result.ok) throw new Error(`${text} was translated`);
			return result.reason;
		};
		expect(reason('not tcp')).toContain('not what to leave out');
		expect(reason('ip.addr != 192.0.2.10')).toContain('“!=”');
		expect(reason('ip.ttl == 1')).toContain('“ip.ttl” is none of these');
		expect(reason('dns')).toContain('“dns”');
		expect(reason('ip.src#2 == 192.0.2.10')).toContain('layer');
		expect(reason('ip.addr in {192.0.2.1..192.0.2.9}')).toContain('range of addresses');
		expect(reason('tcp and udp')).toContain('matches no IP packet');
		expect(reason('tcp.port in {1, 3, 5, 7, 9, 11, 13, 15, 17, 19} and udp.port == 1 or ip.src in {192.0.2.1, 192.0.2.2, 192.0.2.3, 192.0.2.4, 192.0.2.5, 192.0.2.6, 192.0.2.7, 192.0.2.8, 192.0.2.9}')).toMatch(/at most 8/);
	});
});

// --- The random check: every filter turned into flows catches exactly the packets it matches.

function rng(seed: number) {
	return () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};
}

const NETS: Record<Family, string[]> = {
	4: ['192.0.2.10', '192.0.2.0/24', '192.0.2.0/25', '198.51.100.20', '10.0.0.0/8'],
	6: ['2001:db8::10', '2001:db8::/32', '2001:db8:1::/48', '2001:db8:1::20', 'fe80::/10'],
};
const PORT_VALUES = [53, 80, 443, 1024];

// Each end of each network and the addresses just outside it.
const ADDRESSES: Record<Family, bigint[]> = { 4: [0n], 6: [0n] };
for (const family of [4, 6] as const) {
	const top = (1n << BigInt(bitsOf(family))) - 1n;
	for (const text of NETS[family]) {
		const [address, length] = text.split('/');
		const prefix = length === undefined ? bitsOf(family) : Number(length);
		const network = parseAddress(address)!.value & maskFromPrefix(prefix, bitsOf(family));
		const last = network | (top ^ maskFromPrefix(prefix, bitsOf(family)));
		for (const v of [network - 1n, network, last, last + 1n]) if (v >= 0n && v <= top) ADDRESSES[family].push(v);
	}
}
const PORTS = [0, 65535, ...PORT_VALUES.flatMap((p) => [p - 1, p, p + 1]), 8000, 8080, 8081];

function packetBytes(p: Probe): Uint8Array {
	const src = formatAddress(p.src, p.family);
	const dst = formatAddress(p.dst, p.family);
	const payload = p.protocol === 6 ? tcp(p.sport!, p.dport!, { flags: 0x10 }) : p.protocol === 17 ? udp(p.sport!, p.dport!, []) : p.protocol === 1 ? icmp(8, 0, [0, 1, 0, 1]) : p.protocol === 58 ? icmp(128, 0, [0, 1, 0, 1]) : gre(0x0800, []);
	const ip = p.family === 4 ? ipv4({ src, dst, proto: p.protocol }, payload) : ipv6({ src, dst, next: p.protocol }, payload);
	return bytes(ethernet(B, A, p.family === 4 ? 0x0800 : 0x86dd, ip));
}

describe('every filter turned into flows', () => {
	it('catches exactly the packets the filter matches, at every boundary', () => {
		const random = rng(20261209);
		const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
		const address = (family: Family) => {
			const field = `${family === 4 ? 'ip' : 'ipv6'}.${pick(['src', 'dst', 'addr'])}`;
			const op = pick(['==', '==', '===', 'in']);
			if (op === 'in') return `${field} in {${pick(NETS[family])}, ${pick(NETS[family])}}`;
			return `${field} ${op} ${pick(NETS[family])}`;
		};
		const port = () => {
			const field = `${pick(['tcp', 'udp'])}.${pick(['srcport', 'dstport', 'port'])}`;
			const op = pick(['==', '===', '<', '<=', '>', '>=', 'in', 'bare']);
			if (op === 'bare') return field;
			if (op === 'in') return `${field} in {${pick(PORT_VALUES)}, 8000..8080}`;
			return `${field} ${op} ${pick(PORT_VALUES)}`;
		};
		const atom = (): string => {
			const r = random();
			if (r < 0.15) return pick(['ip', 'ipv6', 'tcp', 'udp', 'icmp', 'icmpv6']);
			if (r < 0.6) return address(pick([4, 6] as const));
			return port();
		};
		const expression = (depth: number): string => {
			if (depth === 0 || random() < 0.3) return atom();
			const parts = Array.from({ length: 2 + Math.floor(random() * 2) }, () => expression(depth - 1));
			return `(${parts.join(random() < 0.5 ? ' and ' : ' or ')})`;
		};
		let translated = 0;
		let caught = 0;
		let missed = 0;
		for (let round = 0; round < 400; round++) {
			const text = expression(2);
			const parsed = parseFilter(text);
			if (!parsed.ok) throw new Error(`${text}: ${parsed.error}`);
			const result = filterFlows(parsed.filter);
			if (!result.ok) continue;
			translated++;
			const { errors, rules } = buildCapture({ ...DEFAULTS, flows: result.flows });
			expect(errors, text).toEqual([]);
			for (let i = 0; i < 150; i++) {
				const family = pick([4, 6] as const);
				const protocol = pick([6, 17, family === 4 ? 1 : 58, 47]);
				const packet: Probe = { family, protocol, src: pick(ADDRESSES[family]), dst: pick(ADDRESSES[family]) };
				if (protocol === 6 || protocol === 17) Object.assign(packet, { sport: pick(PORTS), dport: pick(PORTS) });
				const { match } = testPacket(parsed.filter, decodePacket(packetBytes(packet)));
				if (match === null) throw new Error(`${text} cannot tell`);
				const got = captures(rules, packet);
				if (got !== match) throw new Error(`${text} → ${JSON.stringify(result.flows)} ${got ? 'catches' : 'misses'} IPv${family} ${protocol} ${packet.src}:${packet.sport} → ${packet.dst}:${packet.dport}`);
				if (match) caught++;
				else missed++;
			}
		}
		// Most filters translate, and the packets fall on both sides, or the check proves nothing.
		expect(translated).toBeGreaterThan(250);
		expect(caught).toBeGreaterThan(3000);
		expect(missed).toBeGreaterThan(3000);
	}, 30_000);
});

// --- The way back: the capture builder's own filter, read by the decoder, gives the same flows.

describe('the capture builder’s filter', () => {
	it('comes back as flows that catch the same packets', () => {
		const random = rng(20261210);
		const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
		const ports = ['', '', '443', '80,443', '1024-2000', '53'];
		let compared = 0;
		for (let round = 0; round < 300; round++) {
			const flows: FlowInput[] = [];
			for (let i = 1 + Math.floor(random() * 3); i > 0; i--) {
				const protocol = pick(['ip', 'tcp', 'udp', 'icmp'] as const);
				const hasPorts = protocol === 'tcp' || protocol === 'udp';
				const family = pick([4, 6] as const);
				const end = () => (random() < 0.15 ? 'any' : pick(NETS[family]));
				flows.push(flow(protocol, end(), hasPorts ? pick(ports) : '', end(), hasPorts ? pick(ports) : '', random() < 0.4));
			}
			const built = buildCapture({ ...DEFAULTS, flows });
			expect(built.errors).toEqual([]);
			const text = built.platforms.find((p) => p.platform === 'Wireshark')!.filter!;
			const back = translate(text);
			if (!back.ok) throw new Error(`${text}: ${back.reason}`);
			const { rules } = buildCapture({ ...DEFAULTS, flows: back.flows });
			for (let i = 0; i < 150; i++) {
				const family = pick([4, 6] as const);
				const protocol = pick([6, 17, family === 4 ? 1 : 58, 47]);
				const packet: Probe = { family, protocol, src: pick(ADDRESSES[family]), dst: pick(ADDRESSES[family]) };
				if (protocol === 6 || protocol === 17) Object.assign(packet, { sport: pick(PORTS), dport: pick(PORTS) });
				if (captures(rules, packet) !== captures(built.rules, packet)) throw new Error(`${text} → ${JSON.stringify(back.flows)} differs`);
				compared++;
			}
		}
		expect(compared).toBe(45_000);
	}, 30_000);

	it('keeps a flow with several ports as one flow', () => {
		const text = buildCapture({ ...DEFAULTS, flows: [flow('tcp', '192.0.2.0/24', '', '198.51.100.20', '80,443')] }).platforms.find((p) => p.platform === 'Wireshark')!.filter!;
		expect(translate(text)).toEqual({ ok: true, flows: [flow('tcp', '192.0.2.0/24', '', '198.51.100.20', '80,443')] });
	});
});
