import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseHexDump } from '../src/lib/hex-dump';
import { decodePacket, type Packet } from '../src/lib/packet';
import { type Explanation, type Link, explain } from '../src/lib/packet-explain';
import * as B from '../src/lib/packet-build';
import { PACKET_EXAMPLES, exampleById } from '../src/lib/packet-examples';

const example = readFileSync(new URL('../src/data/example-capture.txt', import.meta.url), 'utf8');
const samples = parseHexDump(example).packets.map((bytes) => decodePacket(bytes));

const decode = (bytes: B.Bytes) => decodePacket(B.bytes(bytes));
const texts = (x: Explanation, kind?: Link['kind']) => x.links.filter((l) => !kind || l.kind === kind).map((l) => l.text);
const linkOn = (x: Explanation, layer: number, field: string) => x.links.filter((l) => l.layer === layer && l.fields.includes(field));

const A = '00:00:5e:00:53:01';
const Z = '00:00:5e:00:53:02';

// A VXLAN packet between two VTEPs, over IPv4 or IPv6, carrying a ping.
function vxlanPing(outer: 4 | 6, o: { dscp?: number; innerDscp?: number } = {}) {
	const inner = B.ethernet(Z, A, 0x0800, B.ipv4({ src: '192.0.2.10', dst: '192.0.2.20', proto: 1, dscp: o.innerDscp }, B.icmp(8, 0, [0, 1, 0, 1], Array(16).fill(0x61))));
	const tunnel = B.udp(49152, 4789, B.vxlan(10100, inner));
	return outer === 4
		? B.ethernet(Z, A, 0x0800, B.ipv4({ src: '198.51.100.1', dst: '198.51.100.2', proto: 17, ttl: 254, dscp: o.dscp, keepChecksum: true }, tunnel))
		: B.ethernet(Z, A, 0x86dd, B.ipv6({ src: '2001:db8::1', dst: '2001:db8::2', next: 17, dscp: o.dscp, keepChecksum: true }, tunnel));
}

describe('envelopes', () => {
	it('nests each layer inside the one that carries it, outer and inner around a tunnel', () => {
		const x = explain(samples[2]);
		expect(x.envelopes.map((e) => [e.name, e.depth, e.role])).toEqual([
			['Ethernet', 0, 'outer'],
			['IPv4', 1, 'outer'],
			['UDP', 2, 'outer'],
			['VXLAN', 3, 'outer'],
			['Ethernet', 4, 'inner'],
			['IPv4', 5, 'inner'],
			['ICMP', 6, 'inner'],
			['ICMP data', 7, 'inner'],
		]);
		expect(x.envelopes[3].summary).toBe('VNI 10110');
		expect(x.envelopes[1].summary).toBe('10.255.0.11 → 10.255.0.12');
		expect(x.envelopes[1].payload).toEqual({ start: 34, end: 124 });
		expect(x.envelopes.at(-1)!.payload).toBeNull();
	});

	it('marks the packet an ICMP error quotes, and that its length runs past the capture', () => {
		const x = explain(samples[1]);
		const quoted = x.envelopes.filter((e) => e.role === 'quoted');
		expect(quoted.map((e) => e.name)).toEqual(['IPv4', 'TCP']);
		expect(quoted[0].cut).toBe(true);
		expect(x.envelopes.filter((e) => e.role !== 'quoted').every((e) => e.role === '')).toBe(true);
	});

	it('puts a trailer beside the IP packet, inside the Ethernet frame', () => {
		const frame = B.padded(B.ethernet(Z, A, 0x0800, B.ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 1 }, B.icmp(8, 0, [0, 1, 0, 1]))));
		const x = explain(decode(frame));
		expect(x.envelopes.map((e) => [e.name, e.depth])).toEqual([
			['Ethernet', 0],
			['IPv4', 1],
			['ICMP', 2],
			['Trailer', 1],
		]);
		expect(texts(x, 'length')).toContain(
			'Total length 28 bytes counts the whole IPv4 packet, its own header included: the IPv4 header (20) and ICMP (8). The 18 bytes after it are not part of it: padding or the frame check sequence.',
		);
	});
});

describe('what comes next', () => {
	it('follows the EtherType, the VLAN tag, the protocol and the port', () => {
		const x = explain(samples[0]);
		expect(texts(x, 'next')).toEqual([
			'EtherType 0x8100 says an 802.1Q VLAN tag comes next.',
			'EtherType 0x0800 after the tag says an IPv4 packet comes next.',
			'Protocol 6 says a TCP segment comes next.',
		]);
		expect(linkOn(x, 0, 'EtherType')[0].from).toEqual({ start: 12, end: 14 });
		expect(linkOn(x, 0, 'EtherType')[0].target).toBe(1);
		expect(texts(explain(samples[3]), 'next')).toContain('Source port 53 is the DNS port, so a DNS message comes next.');
	});

	it('says only the destination port makes a datagram VXLAN', () => {
		expect(texts(explain(samples[2]), 'next')).toContain(
			'Destination port 4789 is the port assigned to VXLAN (RFC 7348), so a VXLAN header comes next. Only the destination port counts: the source port varies from flow to flow.',
		);
	});

	it('explains an 802.3 length, MPLS and TLS, which have no field naming what follows', () => {
		const bpdu = B.ethernet('01:80:c2:00:00:00', A, 38, [0x42, 0x42, 0x03, 0, 0, 0, 0, ...Array(32).fill(0)]);
		expect(texts(explain(decode(bpdu)), 'next')).toEqual([
			'This field holds 38. A value of 1500 or less is a length, not an EtherType (IEEE 802.3), so an LLC header comes next.',
			'Destination SAP 0x42 says a spanning tree BPDU comes next.',
		]);

		const ping = B.ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 1 }, B.icmp(8, 0, [0, 1, 0, 1]));
		const mpls = B.ethernet(Z, A, 0x8847, [0, 0x3e, 0x80, 0x40, 0x01, 0xf4, 0x01, 0x40, ...ping]);
		expect(texts(explain(decode(mpls)), 'next')[1]).toBe(
			'The last label has the bottom-of-stack bit set. MPLS has no field that says what it carries, so the first four bits after the stack, 4, are read as the IP version: an IPv4 packet comes next.',
		);

		const hello = [0x16, 0x03, 0x01, 0x00, 0x05, 0x01, 0, 0, 1, 0];
		const tls = B.ethernet(Z, A, 0x0800, B.ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 6 }, B.tcp(50000, 8443, { flags: 0x18 }, hello)));
		const x = explain(decode(tls));
		expect(texts(x, 'next').at(-1)).toBe('TCP has no field that says what it carries. These bytes start like a TLS record (type 22, version 3.1), so they are read as TLS, whatever the port.');
		expect(texts(x, 'length').at(-1)).toBe('Record length 5 bytes counts what follows the 5-byte record header.');
	});

	it('names a protocol the decoder does not read further, and a later fragment', () => {
		const ospf = B.ethernet('01:00:5e:00:00:05', A, 0x0800, B.ipv4({ src: '192.0.2.1', dst: '224.0.0.5', proto: 89, ttl: 1, df: false }, [2, 1, 0, 4]));
		expect(texts(explain(decode(ospf)), 'next')).toContain('Protocol 89 says OSPF comes next.');

		const fragment = B.ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 17, df: false }, Array(16).fill(0));
		fragment[6] = 0;
		fragment[7] = 185;
		expect(texts(explain(decodePacket(B.bytes(fragment), 'ip')), 'next')).toEqual([
			'Fragment offset 1480: this is a later piece of a larger packet. Only the first fragment carries the UDP header, so the rest is data.',
		]);
	});
});

describe('lengths and checksums', () => {
	it('adds up what each length counts', () => {
		const x = explain(samples[2]);
		expect(texts(x, 'length').slice(0, 3)).toEqual([
			'Header length 20 bytes, stored as 5: the field counts 4-byte words. There are no options.',
			'Total length 110 bytes counts the whole IPv4 packet, its own header included: the IPv4 header (20), UDP header (8), VXLAN header (8) and inner frame (74).',
			'Length 90 bytes counts the UDP header and its data: the UDP header (8), VXLAN header (8) and inner frame (74).',
		]);
		expect(texts(explain(samples[0]), 'length')).toContain(
			'Header length 32 bytes, stored as 8: the field counts 4-byte words. It includes 12 bytes of options. TCP has no field for the length of its data: the data runs to the end of the IP packet.',
		);
	});

	it('says an IPv6 payload length leaves out the header', () => {
		const x = explain(decode(vxlanPing(6)));
		expect(texts(x, 'length')[0]).toBe('Payload length 74 bytes counts only what follows the 40-byte IPv6 header: the UDP header (8), VXLAN header (8) and inner frame (58).');
	});

	it('flags a UDP length that disagrees with the IP header', () => {
		const packet = B.ethernet(Z, A, 0x0800, B.ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 17 }, B.udp(5000, 6000, Array(12).fill(1))));
		packet[14 + 20 + 5] = 16;
		const length = explain(decode(packet)).links.find((l) => l.kind === 'length' && l.fields[0] === 'Length')!;
		expect(length.flag).toBe('warn');
		expect(length.text).toBe('Length 16 bytes counts the UDP header and its data: the UDP header (8) and UDP payload (8). It does not match the 20 bytes the IPv4 header leaves for UDP.');
	});

	it('says what each checksum covers, the pseudo-header included', () => {
		const x = explain(samples[0]);
		const tcp = x.links.find((l) => l.kind === 'checksum' && l.layer === 3)!;
		// The IPv4 addresses, then the whole TCP segment.
		expect(tcp.to).toEqual([
			{ start: 30, end: 38 },
			{ start: 38, end: 70 },
		]);
		expect(tcp.text).toMatch(/pseudo-header.*It is correct\.$/);
		// A checksum covers its own field, which counts as zero: every sentence about one says so.
		for (const example of PACKET_EXAMPLES)
			for (const bytes of example.packets)
				for (const link of explain(decodePacket(bytes)).links.filter((l) => l.kind === 'checksum' && l.to.length))
					expect(link.text, example.id).toContain('Its own two bytes count as zero while it is computed.');
		expect(texts(x, 'checksum')[0]).toBe(
			'The header checksum covers only the 20-byte IPv4 header, not the data. Its own two bytes count as zero while it is computed. Each router lowers the time to live, so each one computes it again. It is correct.',
		);
	});

	it('explains a zero UDP checksum, for VXLAN over IPv4 and over IPv6', () => {
		expect(texts(explain(samples[2]), 'checksum')).toContain(
			'Zero means the sender computed no checksum, which UDP over IPv4 allows. RFC 7348 says VXLAN should send zero here; the inner packet has its own checksums.',
		);
		expect(texts(explain(decode(vxlanPing(6))), 'checksum')).toContain(
			'Zero means the sender computed no checksum. Over IPv6 that is allowed only for tunnel traffic, under the conditions of RFC 6935 and RFC 6936.',
		);
	});

	it('says when a checksum is wrong', () => {
		const packet = B.ethernet(Z, A, 0x0800, B.ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 1 }, B.icmp(8, 0, [0, 1, 0, 1])));
		packet[14 + 20 + 3] ^= 1;
		const icmp = explain(decode(packet)).links.find((l) => l.kind === 'checksum' && l.fields[0] === 'Checksum' && l.layer === 2)!;
		expect(icmp.flag).toBe('warn');
		expect(icmp.text).toMatch(/^The checksum covers the ICMP message only, not the IP header\. Its own two bytes count as zero while it is computed\. It is wrong: it should be 0x[0-9a-f]{4}\.$/);
	});
});

describe('fields that follow from one another', () => {
	it('explains an ARP request and its reply', () => {
		const request = explain(decode(B.padded(B.ethernet('ff:ff:ff:ff:ff:ff', A, 0x0806, B.arp(1, A, '192.0.2.1', '00:00:00:00:00:00', '192.0.2.2')))));
		expect(texts(request, 'related')).toEqual([
			'The sender MAC repeats the Ethernet source address.',
			"A request goes to the broadcast address, ff:ff:ff:ff:ff:ff, as the sender does not know the target’s MAC yet. The target MAC field is left as zeros for the reply to fill in.",
		]);
		const reply = explain(decode(B.padded(B.ethernet(A, Z, 0x0806, B.arp(2, Z, '192.0.2.2', A, '192.0.2.1')))));
		expect(texts(reply, 'related')).toEqual(['The sender MAC repeats the Ethernet source address.', 'The reply goes straight to the one who asked: the Ethernet destination is the target MAC.']);
		const poll = explain(decode(B.padded(B.ethernet(Z, A, 0x0806, B.arp(1, A, '192.0.2.1', '00:00:00:00:00:00', '192.0.2.2')))));
		expect(texts(poll, 'related')[1]).toBe('This request goes to one MAC, not to the broadcast address, as a host does to confirm an entry it already has (RFC 1122, 2.3.2.1).');
		const proxy = explain(decode(B.padded(B.ethernet(A, Z, 0x0806, B.arp(2, '00:00:5e:00:53:03', '192.0.2.2', A, '192.0.2.1')))));
		expect(texts(proxy, 'related')[0]).toBe('The sender MAC, 00:00:5e:00:53:03, differs from the Ethernet source address, 00:00:5e:00:53:02.');
	});

	it('explains neighbor solicitation: the solicited-node group, its MAC and the source option', () => {
		const ns = B.ethernet(
			'33:33:ff:00:00:02',
			A,
			0x86dd,
			B.ipv6({ src: '2001:db8::1', dst: 'ff02::1:ff00:2', next: 58, hops: 255 }, B.icmp(135, 0, [0, 0, 0, 0], [...B.ip6('2001:db8::2'), 1, 1, ...B.mac(A)])),
		);
		expect(texts(explain(decode(ns)), 'related')).toEqual([
			'The Ethernet destination is this multicast address mapped to a MAC address: 33:33, then its last 32 bits (RFC 2464).',
			"It is sent to the target’s solicited-node multicast address: ff02::1:ff, then the target’s last 24 bits (RFC 4291). Only hosts whose addresses end that way listen, instead of every host on the link.",
			'The source link-layer address option repeats the Ethernet source address. The receiver stores it in its neighbor cache, so it can answer without asking back.',
		]);
		const na = B.ethernet(A, Z, 0x86dd, B.ipv6({ src: '2001:db8::2', dst: '2001:db8::1', next: 58, hops: 255 }, B.icmp(136, 0, [0x60, 0, 0, 0], [...B.ip6('2001:db8::2'), 2, 1, ...B.mac(Z)])));
		expect(texts(explain(decode(na)), 'related')).toEqual(['The target link-layer address option repeats the Ethernet source address. This is the answer: the MAC address for 2001:db8::2.']);
	});

	it('maps IPv4 multicast and broadcast to their Ethernet addresses', () => {
		const ospf = B.ethernet('01:00:5e:00:00:05', A, 0x0800, B.ipv4({ src: '192.0.2.1', dst: '224.0.0.5', proto: 89, ttl: 1, df: false }, [2, 1, 0, 4]));
		expect(texts(explain(decode(ospf)), 'related')).toEqual(['The Ethernet destination is this multicast group mapped to a MAC address: 01:00:5e, then the last 23 bits of 224.0.0.5 (RFC 1112).']);
		const wrong = B.ethernet('01:00:5e:00:00:06', A, 0x0800, B.ipv4({ src: '192.0.2.1', dst: '224.0.0.5', proto: 89, ttl: 1, df: false }, [2, 1, 0, 4]));
		expect(texts(explain(decode(wrong)), 'related')).toEqual([]);
		const discover = B.ethernet('ff:ff:ff:ff:ff:ff', A, 0x0800, B.ipv4({ src: '0.0.0.0', dst: '255.255.255.255', proto: 17 }, B.udp(68, 67, Array(8).fill(0))));
		expect(texts(explain(decode(discover)), 'related')).toEqual(['The limited broadcast address, 255.255.255.255, goes to the Ethernet broadcast address, ff:ff:ff:ff:ff:ff.']);
	});

	it('ties an ICMP error to the packet it quotes', () => {
		expect(texts(explain(samples[1]), 'related')).toEqual([
			'The error goes back to the sender of the packet that caused it: the quoted source, 10.10.110.25, is this packet’s destination.',
			'The error comes from 10.10.110.1, the device that found the problem on the way, not from the quoted destination, 10.20.30.40.',
		]);
	});
});

describe('tunnels', () => {
	it('explains what VXLAN wraps around the inner frame', () => {
		expect(texts(explain(samples[2]), 'tunnel')).toEqual([
			"The outer addresses, 10.255.0.11 → 10.255.0.12, are the tunnel’s two ends, the VTEPs. The underlay routes only on them; the inner packet keeps the hosts’ own addresses, 10.10.110.25 → 10.10.120.80.",
			'The outer Ethernet header is addressed one hop at a time: its destination is the next device on the underlay path, which is the far end of the tunnel only when both are on the same subnet.',
			'VNI 10110 names the segment the inner frame belongs to. Each VTEP maps it to its own VLAN (bridged traffic) or VRF (routed traffic), so the VLAN numbers at the two ends may differ.',
			"Source port 52011: RFC 7348 recommends a hash of the inner frame’s headers here, so ECMP in the underlay spreads different flows across links while each flow stays on one path.",
			'Outer time to live 254, inner 128. They are separate: routers in the underlay lower only the outer one.',
			'The outer DSCP, 0 (best effort), matches the inner one, so the underlay can queue the packet by its own class.',
			'VXLAN adds 50 bytes in front of the inner IP packet: the IPv4 header (20), UDP header (8), VXLAN header (8) and inner Ethernet header (14). An inner packet of 1500 bytes needs an underlay IP MTU of 1550.',
		]);
	});

	it('counts 70 bytes over IPv6, and 4 more for a VLAN tag inside', () => {
		expect(texts(explain(decode(vxlanPing(6))), 'tunnel').at(-1)).toBe(
			'VXLAN adds 70 bytes in front of the inner IP packet: the IPv6 header (40), UDP header (8), VXLAN header (8) and inner Ethernet header (14). An inner packet of 1500 bytes needs an underlay IP MTU of 1570.',
		);
		const tagged = B.ethernet(Z, A, 0x0800, B.ipv4({ src: '198.51.100.1', dst: '198.51.100.2', proto: 17, keepChecksum: true }, B.udp(49152, 4789, B.vxlan(10100, B.ethernet(Z, A, 0x8100, B.dot1q(10, 0x0800, B.ipv4({ src: '192.0.2.10', dst: '192.0.2.20', proto: 1 }, B.icmp(8, 0, [0, 1, 0, 1]))))))));
		expect(texts(explain(decode(tagged)), 'tunnel').at(-1)).toMatch(/^VXLAN adds 54 bytes .* inner Ethernet header \(14\) and inner 802\.1Q tag header \(4\)\. .* MTU of 1554\.$/);
	});

	it('says when the outer DSCP differs from the inner one', () => {
		expect(texts(explain(decode(vxlanPing(4, { innerDscp: 46 }))), 'tunnel')).toContain(
			'The outer DSCP is 0 (best effort) but the inner one is 46 (EF). The underlay sees only the outer value, so it queues the packet by that, not by the inner class.',
		);
	});

	it('explains GRE and IP in IP the same way, without VTEPs', () => {
		const inner = B.ipv4({ src: '192.0.2.1', dst: '203.0.113.9', proto: 1 }, B.icmp(8, 0, [0, 1, 0, 1]));
		const greTexts = texts(explain(decode(B.ethernet(Z, A, 0x0800, B.ipv4({ src: '198.51.100.1', dst: '198.51.100.2', proto: 47 }, B.gre(0x0800, inner))))), 'tunnel');
		expect(greTexts[0]).toBe("The outer addresses, 198.51.100.1 → 198.51.100.2, are the tunnel’s two ends. The underlay routes only on them; the inner packet keeps the hosts’ own addresses, 192.0.2.1 → 203.0.113.9.");
		expect(greTexts.at(-1)).toBe('GRE adds 24 bytes in front of the inner IP packet: the IPv4 header (20) and GRE header (4). An inner packet of 1500 bytes needs an underlay IP MTU of 1524.');
		const ipip = explain(decode(B.ethernet(Z, A, 0x0800, B.ipv4({ src: '198.51.100.1', dst: '198.51.100.2', proto: 4 }, inner))));
		expect(ipip.envelopes.map((e) => e.role)).toEqual(['outer', 'outer', 'inner', 'inner']);
		expect(texts(ipip, 'tunnel').at(-1)).toBe('The tunnel adds 20 bytes in front of the inner IP packet: the IPv4 header (20). An inner packet of 1500 bytes needs an underlay IP MTU of 1520.');
	});
});

describe('protocols', () => {
	const of = (id: string, n: number) => explain(decodePacket(exampleById(id)!.packets[n]));
	const about = (x: Explanation, field: string) => x.links.filter((l) => l.fields.includes(field)).map((l) => l.text);

	it('says why the layer 2 control protocols stay on one link', () => {
		expect(about(of('lacp', 0), 'Destination')).toContain('Slow protocols, LACP among them, go to 01:80:c2:00:00:02, an address no bridge forwards (IEEE 802.3), so the message stays on this one link.');
		expect(about(of('lldp', 0), 'Destination')).toContain('LLDP goes to 01:80:c2:00:00:0e, the nearest-bridge address, which no bridge forwards (IEEE 802.1AB), so what it says is about this one link.');
		expect(about(of('stp', 0), 'Destination')).toContain('BPDUs go to 01:80:c2:00:00:00, which bridges take for themselves and never forward as traffic (IEEE 802.1D).');
		expect(about(of('cdp', 0), 'Destination').some((t) => t.startsWith('CDP goes to 01:00:0c:cc:cc:cc.'))).toBe(true);
	});

	it('pairs a DNS answer with its query, counts the sections and follows a name pointer', () => {
		expect(about(of('dns', 0), 'Transaction ID')).toEqual(['The client picks the transaction ID at random. The answer must repeat it and come back to source port 51000, so a forged answer would have to guess both (RFC 5452).']);
		const answer = of('dns', 1);
		expect(texts(answer, 'length')).toContain('The header counts each section: 1 question, 1 answer, 0 authority records and 0 additional records. The sections follow in that order, with no lengths of their own.');
		const pointer = answer.links.find((l) => l.text.includes('a pointer'))!;
		expect(pointer.text).toBe("The answer’s name is two bytes, c0 0c: a pointer. The top two bits set mean the name is elsewhere in the message, here at offset 12, which is the question’s name, www.example.com (RFC 1035, 4.1.4). It saves repeating the name.");
		expect(pointer.to[0].start - answer.envelopes[pointer.layer].header.start).toBe(12);
	});

	it('explains DHCP: the cookie, the client MAC, the broadcast reply and the server identifier', () => {
		const discover = of('dhcp', 0);
		expect(texts(discover, 'next')).toContain('After the fixed 236 bytes kept from BOOTP, the four bytes 63 82 53 63, the “magic cookie”, say that DHCP options follow (RFC 2131). The message type is one of those options.');
		expect(about(discover, 'Client MAC')[0]).toMatch(/^The client MAC repeats the Ethernet source address\./);
		const offer = of('dhcp', 1);
		expect(about(offer, 'Broadcast flag')).toEqual(['The reply goes to the broadcast address, as the broadcast flag asks: the client cannot take a unicast reply before it has an address. The client MAC field says whom it is for.']);
		expect(about(offer, 'Server identifier')[0]).toMatch(/^The server identifier repeats the IP source\./);
		// Relayed: the frame comes from the relay, not the client.
		const relayed = [...exampleById('dhcp')!.packets[0]];
		relayed.splice(6, 6, ...B.mac('00:00:5e:00:53:99'));
		expect(about(explain(decodePacket(Uint8Array.from(relayed))), 'Client MAC')).toEqual(['The client MAC, 00:00:5e:00:53:0a, differs from the Ethernet source address, 00:00:5e:00:53:99, as when a relay forwards the message.']);
	});

	it('reads the LACP states, LLDP and CDP items and the spanning tree bridge IDs', () => {
		expect(about(of('lacp', 0), 'Actor state')).toEqual(['Both states read in sync, collecting and distributing: this link carries traffic in the bundle. The partner fields repeat what this side last heard from the other.']);
		const waiting = [...exampleById('lacp')!.packets[0]];
		const s = decodePacket(Uint8Array.from(waiting)).layers.find((l) => l.name === 'LACP')!.start;
		waiting[s + 38] = 0x05;
		waiting.fill(0, s + 26, s + 32);
		expect(about(explain(decodePacket(Uint8Array.from(waiting))), 'Actor state')).toEqual(['The link carries traffic in the bundle only once both states read in sync, collecting and distributing; here the partner does not. The partner fields repeat what this side last heard from the other; a partner system of all zeros means it has heard nothing yet.']);
		const lldp = of('lldp', 0);
		expect(about(lldp, 'Chassis ID')).toEqual([
			'Each item is a TLV: two bytes holding a 7-bit type and a 9-bit length, then the value. This first one is type 1, the chassis ID, with 7 bytes of value. The list ends with type 0 and length 0.',
			'The chassis ID is a MAC address, here the same as the Ethernet source.',
		]);
		expect(about(lldp, 'Time to live')[0]).toMatch(/^Time to live 120 s:/);
		expect(about(of('cdp', 0), 'Device ID')[0]).toMatch(/^After the version, hold time and checksum, each item is a TLV: .* The first is type 1, the device ID, 12 bytes in all\.$/);
		expect(about(of('cdp', 0), 'Hold time')).toEqual(['Hold time 180 s: the neighbor keeps this entry for 180 seconds unless a new message comes.']);
		expect(about(of('stp', 0), 'Sending bridge')).toEqual(['The root bridge and the sending bridge are the same: the sender is the root, so its root path cost is 0.']);
		expect(about(of('stp', 1), 'Sending bridge')).toEqual(['The sender, 32768 / 00:00:5e:00:53:a2, is not the root, 24576 / 00:00:5e:00:53:a1. Root path cost 20000 is the total cost of the links between them, from the sender’s root port.']);
	});

	it('follows the TCP handshake, the MSS and a ping', () => {
		expect(about(of('tcp', 0), 'Sequence number')).toEqual(['The sender picks its first sequence number, 1564090112, at random. A SYN uses up one number though it carries no data, so the answer acknowledges 1564090113.']);
		expect(about(of('tcp', 1), 'Acknowledgment')).toEqual(["This side picks its own first sequence number, 2621564928, and acknowledges 1564090113: the other side’s SYN, 1564090112, plus one."]);
		expect(about(of('tcp', 2), 'Acknowledgment')).toEqual(['Acknowledgment 2621564929 is the next byte this side expects from the other: everything before it has arrived.']);
		expect(about(of('tcp', 1), 'Option: MSS')).toEqual(["MSS 1400 bytes is the largest segment this side will take; with the 20-byte IPv4 header and the 20-byte TCP header that is a 1440-byte packet. Each side states its own and sends no more than the other’s. A router on the path may lower it (MSS clamping)."]);
		const ping = of('ping', 0);
		const echo = ping.links.find((l) => l.fields.includes('Identifier'))!;
		expect(echo.text).toBe('The reply must carry the same identifier and sequence number and send the data back unchanged: that is how ping pairs a reply with its request.');
		expect(ping.envelopes[echo.target!].name).toBe('ICMP data');
		expect(about(of('ping6', 1), 'Identifier')[0]).toMatch(/^The identifier and sequence number repeat the request’s/);
	});
});

describe('every packet', () => {
	// What must hold for any packet: links name real fields, point inside the packet, and the
	// envelopes nest.
	function check(packet: Packet) {
		const x = explain(packet);
		const size = packet.bytes.length;
		const inside = (s: { start: number; end: number }) => s.start >= 0 && s.end <= size && s.start <= s.end;
		for (const link of x.links) {
			const layer = packet.layers[link.layer];
			for (const name of link.fields) expect(layer.fields.map((f) => f.name), `${link.text} names ${name}`).toContain(name);
			expect(inside(link.from), link.text).toBe(true);
			for (const span of link.to) expect(inside(span), link.text).toBe(true);
			if (link.target !== undefined) expect(packet.layers[link.target]).toBeDefined();
			expect(link.text).not.toMatch(/undefined|NaN|\(\)|  /);
			// The parts of a length add up to what it covers.
			const parts = link.kind === 'length' ? [...link.text.matchAll(/\((\d+)\)/g)].map((m) => Number(m[1])) : [];
			if (parts.length) expect(parts.reduce((a, b) => a + b, 0), link.text).toBe(link.to[0].end - link.to[0].start);
		}
		x.envelopes.forEach((e, i) => {
			expect(e.layer).toBe(i);
			if (e.payload) {
				expect(e.payload.start).toBe(e.header.end);
				expect(inside(e.payload)).toBe(true);
			}
			const parent = x.envelopes.slice(0, i).findLast((p) => p.depth === e.depth - 1);
			if (e.depth > 0) expect(parent?.payload && e.header.start >= parent.payload.start && e.header.end <= parent.payload.end).toBe(true);
		});
		return x;
	}

	const built = [
		vxlanPing(4),
		vxlanPing(6, { dscp: 46 }),
		B.padded(B.ethernet('ff:ff:ff:ff:ff:ff', A, 0x0806, B.arp(1, A, '192.0.2.1', '00:00:00:00:00:00', '192.0.2.2'))),
		B.ethernet(Z, A, 0x0800, B.ipv4({ src: '198.51.100.1', dst: '198.51.100.2', proto: 47 }, B.gre(0x0800, B.ipv4({ src: '192.0.2.1', dst: '203.0.113.9', proto: 6 }, B.tcp(50000, 443, { flags: 2 }))))),
		// ERSPAN type II: GRE with a sequence number, then the 8-byte ERSPAN header (VLAN 10, session 5).
		B.ethernet(Z, A, 0x0800, B.ipv4({ src: '198.51.100.1', dst: '198.51.100.9', proto: 47 }, [0x10, 0, 0x88, 0xbe, 0, 0, 0, 1, 0x10, 0x0a, 0, 5, 0, 0, 0, 0, ...B.ethernet(Z, A, 0x0800, B.ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 1 }, B.icmp(8, 0, [0, 1, 0, 1])))])),
	];

	it('explains ERSPAN without an MTU, as a mirrored frame is not forwarded', () => {
		const x = check(decode(built[4]));
		expect(texts(x, 'tunnel')[0]).toBe(
			"The outer addresses, 198.51.100.1 → 198.51.100.9, are the switch that mirrored the frame and the collector it is sent to. The underlay routes only on them; the inner packet keeps the hosts’ own addresses, 192.0.2.1 → 192.0.2.2.",
		);
		expect(texts(x, 'tunnel').at(-1)).toBe('ERSPAN adds 50 bytes in front of the inner IP packet: the IPv4 header (20), GRE header (8), ERSPAN type II header (8) and inner Ethernet header (14).');
	});

	it('holds for the samples and the built packets', () => {
		for (const packet of [...samples, ...built.map(decode), ...PACKET_EXAMPLES.flatMap((e) => e.packets.map((b) => decodePacket(b)))]) check(packet);
	});

	it('holds for every cut-short and damaged version of them', () => {
		// A fixed generator, so a failure can be repeated.
		let seed = 7;
		const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
		// The examples get fewer damaged copies, as there are many of them.
		const sources: [number[], number][] = [
			...[...parseHexDump(example).packets.map((b) => [...b]), ...built].map((b): [number[], number] => [b, 300]),
			...PACKET_EXAMPLES.flatMap((e) => e.packets.map((b): [number[], number] => [[...b], 60])),
		];
		for (const [source, copies] of sources) {
			for (let length = 0; length <= source.length; length++) check(decodePacket(Uint8Array.from(source.slice(0, length))));
			for (let n = 0; n < copies; n++) {
				const damaged = [...source];
				for (let k = 0; k < 3; k++) damaged[Math.floor(random() * damaged.length)] = Math.floor(random() * 256);
				check(decodePacket(Uint8Array.from(damaged)));
			}
		}
	}, 30_000);
});

describe('IPsec ESP', () => {
	it('says what the SPI and the sequence number are for, and that the rest cannot be read', () => {
		const packet = decodePacket(exampleById('esp')!.packets[0]);
		const x = explain(packet);
		const esp = packet.layers.findIndex((l) => l.name === 'ESP');
		const own = x.links.filter((l) => l.layer === esp).map((l) => l.text);
		expect(own[0]).toMatch(/^SPI 0x[0-9a-f]{8} names the security association/);
		expect(own[1]).toMatch(/^Sequence number \d+ counts the packets/);
		expect(own[2]).toMatch(/^The other \d+ bytes are the encrypted payload/);
	});
});

describe('wording', () => {
	it('uses typographic quotes and apostrophes in every sentence the page shows', () => {
		const packets = [...samples, ...PACKET_EXAMPLES.flatMap((e) => e.packets.map((b) => decodePacket(b)))];
		for (const packet of packets) {
			const words = [...explain(packet).links.map((l) => l.text), ...packet.issues.map((i) => i.text), packet.info, ...packet.layers.flatMap((l) => l.fields.map((f) => f.note ?? ''))];
			for (const text of words) expect(text, text).not.toMatch(/['"]/);
		}
	});
});
