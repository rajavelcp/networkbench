import { describe, expect, it } from 'vitest';
import { parseHexDump } from '../src/lib/hex-dump';
import { decodePacket, type Packet } from '../src/lib/packet';
import { EXAMPLE_GROUPS, PACKET_EXAMPLES, exampleById, exampleDump } from '../src/lib/packet-examples';
import { explain } from '../src/lib/packet-explain';

const decoded = (id: string) => exampleById(id)!.packets.map((b) => decodePacket(b));
// A field's value in the nth layer of that name.
const value = (p: Packet, layer: string, field: string, nth = 0) => p.layers.filter((l) => l.name === layer)[nth]?.fields.find((f) => f.name === field)?.value;
const texts = (p: Packet) => explain(p).links.map((l) => l.text);

describe('the list', () => {
	it('has unique ids, in groups, in the groups’ order', () => {
		const ids = PACKET_EXAMPLES.map((e) => e.id);
		expect(new Set(ids).size).toBe(ids.length);
		const order = PACKET_EXAMPLES.map((e) => EXAMPLE_GROUPS.indexOf(e.group as (typeof EXAMPLE_GROUPS)[number]));
		expect(order.every((g) => g >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(ids).toEqual(['arp', 'ping', 'neighbor', 'ping6', 'traceroute', 'mtu', 'mtu6', 'dhcp', 'dns', 'tcp', 'vxlan', 'gre', 'erspan', 'mpls', 'esp', 'stp', 'lldp', 'lacp', 'cdp']);
	});

	it('writes each as a hex dump that reads back to the same bytes', () => {
		for (const example of PACKET_EXAMPLES) {
			expect(parseHexDump(exampleDump(example)).packets, example.id).toEqual(example.packets);
		}
	});

	it('keeps to the site’s writing style in what to look at', () => {
		for (const { id, look } of PACKET_EXAMPLES) {
			expect(look, id).not.toMatch(/\b\w+n[’']t\b|\b(it|that|there|what)[’']s\b/i);
			expect(look, id).toMatch(/\.$/);
		}
	});
});

describe('every example', () => {
	it('decodes without a fault: every checksum correct, nothing flagged, every link sound', () => {
		for (const example of PACKET_EXAMPLES) {
			for (const p of example.packets.map((b) => decodePacket(b))) {
				const where = `${example.id}: ${p.info}`;
				expect(p.issues.filter((i) => i.kind !== ''), where).toEqual([]);
				for (const layer of p.layers) {
					for (const f of layer.fields) {
						expect(f.flag, `${where}, ${layer.name} ${f.name}`).toBeUndefined();
						if (f.name === 'Checksum' && !layer.name.startsWith('Original')) expect(['Correct', 'Not used'], `${where}, ${layer.name}`).toContain(f.note);
					}
				}
				const x = explain(p);
				expect(x.links.filter((l) => l.flag), where).toEqual([]);
				for (const l of x.links) expect(l.text, where).not.toMatch(/undefined|NaN/);
			}
		}
	});

	it('pins what each packet is', () => {
		const infos = Object.fromEntries(PACKET_EXAMPLES.map((e) => [e.id, e.packets.map((b) => decodePacket(b).info)]));
		expect(infos).toEqual({
			arp: ['ARP: who has 192.0.2.1? Tell 192.0.2.10', 'ARP: 192.0.2.1 is at 00:00:5e:00:53:01'],
			ping: ['Echo request, id 7982, seq 1', 'Echo reply, id 7982, seq 1'],
			neighbor: ['Neighbor solicitation: who has 2001:db8::1?', 'Neighbor advertisement: 2001:db8::1 is at 00:00:5e:00:53:01'],
			ping6: ['Echo request, id 10753, seq 1', 'Echo reply, id 10753, seq 1'],
			traceroute: ['44001 → 33434 len 32', 'Time exceeded: TTL reached zero in transit, about 192.0.2.10 → 203.0.113.5'],
			mtu: ['Destination unreachable: fragmentation needed, but DF is set, MTU 1400, about 192.0.2.10 → 203.0.113.5'],
			mtu6: ['Packet too big, MTU 1400, about 2001:db8::10 → 2001:db8:5::5'],
			dhcp: ['DHCP Discover for 00:00:5e:00:53:0a', 'DHCP Offer for 00:00:5e:00:53:0a', 'DHCP Request for 00:00:5e:00:53:0a', 'DHCP ACK for 00:00:5e:00:53:0a'],
			dns: ['DNS query A www.example.com', 'DNS response to A www.example.com: 1 answer'],
			tcp: [
				'51514 → 443 [SYN] seq 1564090112 win 64240 len 0',
				'443 → 51514 [SYN, ACK] seq 2621564928 ack 1564090113 win 65160 len 0',
				'51514 → 443 [ACK] seq 1564090113 ack 2621564929 win 502 len 0',
				'TLS client hello for www.example.com',
			],
			vxlan: ['Echo request, id 7983, seq 1', 'Echo reply, id 7983, seq 1'],
			gre: ['Echo request, id 7984, seq 1', 'Echo reply, id 7984, seq 1'],
			erspan: ['51514 → 443 [SYN] seq 1564090112 win 64240 len 0', '443 → 51514 [SYN, ACK] seq 2621564928 ack 1564090113 win 65160 len 0'],
			mpls: ['Echo request, id 7985, seq 1', 'Echo request, id 7985, seq 1'],
			esp: ['ESP SPI 0x2c1f8a01 seq 1', 'ESP SPI 0x7e04b3c2 seq 1'],
			stp: ['RSTP from 24576 / 00:00:5e:00:53:a1, root 24576 / 00:00:5e:00:53:a1, cost 0', 'RSTP from 32768 / 00:00:5e:00:53:a2, root 24576 / 00:00:5e:00:53:a1, cost 20000'],
			lldp: ['LLDP from leaf-1, Ethernet1/1', 'LLDP from access-1, Ethernet1/49'],
			lacp: ['LACP actor 00:00:5e:00:53:a1 key 10 port 1', 'LACP actor 00:00:5e:00:53:a2 key 20 port 49'],
			cdp: ['CDP from access-1, Ethernet1/49'],
		});
	});
});

// Each example's "look" sentence makes claims about its packets; these check them.
describe('what each example says to look at is true', () => {
	it('arp', () => {
		const [request, reply] = decoded('arp');
		expect(value(request, 'Ethernet', 'Destination')).toBe('ff:ff:ff:ff:ff:ff');
		expect(value(reply, 'Ethernet', 'Destination')).toBe(value(request, 'Ethernet', 'Source'));
		for (const p of [request, reply]) {
			expect(value(p, 'Trailer', 'Length')).toBe('18 bytes');
			expect(p.layers.at(-1)!.fields[0].note).toBe('Padding up to the smallest Ethernet frame');
		}
	});

	it('ping', () => {
		const [request, reply] = decoded('ping');
		for (const field of ['Identifier', 'Sequence number']) expect(value(reply, 'ICMP', field)).toBe(value(request, 'ICMP', field));
		expect(value(request, 'Ethernet', 'Destination')).toBe('00:00:5e:00:53:01');
		expect(value(reply, 'Ethernet', 'Source')).toBe('00:00:5e:00:53:01');
		expect(request.flow).toBe('192.0.2.10 → 203.0.113.5');
	});

	it('neighbor', () => {
		const [solicitation, advertisement] = decoded('neighbor');
		for (const p of [solicitation, advertisement]) expect(value(p, 'IPv6', 'Hop limit')).toBe('255');
		expect(texts(solicitation)).toContain(
			"It is sent to the target’s solicited-node multicast address: ff02::1:ff, then the target’s last 24 bits (RFC 4291). Only hosts whose addresses end that way listen, instead of every host on the link.",
		);
		expect(value(advertisement, 'ICMPv6', 'Target link-layer address')).toBe('00:00:5e:00:53:01');
	});

	it('ping6', () => {
		const [request, reply] = decoded('ping6');
		expect(value(request, 'IPv6', 'Checksum')).toBeUndefined();
		expect(texts(request).some((t) => t.startsWith('The checksum covers the ICMPv6 message and, unlike ICMP for IPv4, the IPv6 source and destination addresses'))).toBe(true);
		expect(value(reply, 'ICMPv6', 'Identifier')).toBe(value(request, 'ICMPv6', 'Identifier'));
	});

	it('traceroute', () => {
		const [probe, error] = decoded('traceroute');
		expect(value(probe, 'IPv4', 'Time to live')).toBe('1');
		for (const field of ['Source port', 'Destination port']) expect(value(error, 'Original UDP', field)).toBe(value(probe, 'UDP', field));
		expect(value(error, 'IPv4', 'Source')).toBe('192.0.2.1');
	});

	it('mtu', () => {
		const [error] = decoded('mtu');
		expect(value(error, 'IPv4', 'Source')).toBe('198.51.100.7');
		expect(value(error, 'Original IPv4', 'Total length')).toBe('1500 bytes');
		expect(value(error, 'Original IPv4', 'Flags')).toBe('DF');
		expect(value(error, 'ICMP', 'Next-hop MTU')).toBe('1400 bytes');
	});

	it('mtu6', () => {
		const [error] = decoded('mtu6');
		expect(error.bytes.length - 14).toBe(1280);
		expect(value(error, 'Original IPv6', 'Payload length')).toBe('1460 bytes');
		expect(value(error, 'ICMPv6', 'MTU')).toBe('1400 bytes');
	});

	it('dhcp', () => {
		const messages = decoded('dhcp');
		expect(new Set(messages.map((p) => value(p, 'DHCP', 'Transaction ID'))).size).toBe(1);
		for (const p of [messages[0], messages[2]]) expect(p.flow).toBe('0.0.0.0 → 255.255.255.255');
		for (const p of messages) {
			expect(value(p, 'DHCP', 'Broadcast flag')).toBe('Set');
			expect(value(p, 'IPv4', 'Destination')).toBe('255.255.255.255');
		}
		for (const p of [messages[1], messages[3]]) {
			expect(value(p, 'DHCP', 'Offered address')).toBe('192.0.2.10');
			for (const option of ['Subnet mask', 'Router', 'DNS servers', 'Lease time']) expect(value(p, 'DHCP', option), option).toBeDefined();
		}
	});

	it('dns', () => {
		const [query, answer] = decoded('dns');
		expect(value(answer, 'DNS', 'Transaction ID')).toBe(value(query, 'DNS', 'Transaction ID'));
		expect(value(answer, 'DNS', 'Question')).toBe(value(query, 'DNS', 'Question'));
		expect(value(query, 'UDP', 'Source port')).toBe('51000');
		expect(value(answer, 'UDP', 'Destination port')).toBe('51000');
		// After the Ethernet, IP and UDP headers (42 bytes), the DNS header and the question, the answer starts with the pointer c0 0c.
		const question = 42 + 12 + 17 + 4;
		expect([...answer.bytes.subarray(question, question + 2)]).toEqual([0xc0, 0x0c]);
	});

	it('tcp', () => {
		const [syn, synAck, ack, hello] = decoded('tcp');
		const n = (p: Packet, field: string) => Number(value(p, 'TCP', field));
		expect(n(synAck, 'Acknowledgment')).toBe(n(syn, 'Sequence number') + 1);
		expect(n(ack, 'Acknowledgment')).toBe(n(synAck, 'Sequence number') + 1);
		expect(value(syn, 'TCP', 'Option: MSS')).toBe('1460 bytes');
		expect(value(synAck, 'TCP', 'Option: MSS')).toBe('1400 bytes');
		expect(value(hello, 'TLS', 'Server name')).toBe('www.example.com');
	});

	it('vxlan', () => {
		const [request, reply] = decoded('vxlan');
		for (const p of [request, reply]) {
			expect(value(p, 'VXLAN', 'VNI')).toBe('10100');
			expect(value(p, 'UDP', 'Destination port')).toBe('4789 (VXLAN)');
		}
		expect(value(request, 'UDP', 'Source port')).not.toBe(value(reply, 'UDP', 'Source port'));
		expect(value(request, 'IPv4', 'Source')).toBe('198.51.100.1');
		expect(value(request, 'IPv4', 'Source', 1)).toBe('192.0.2.10');
		expect(value(request, 'IPv4', 'Destination', 1)).toBe('192.0.2.20');
	});

	it('gre', () => {
		const [request] = decoded('gre');
		expect(value(request, 'GRE', 'Protocol')).toBe('0x0800 (IPv4)');
		expect(texts(request)).toContain('GRE adds 24 bytes in front of the inner IP packet: the IPv4 header (20) and GRE header (4). An inner packet of 1500 bytes needs an underlay IP MTU of 1524.');
		expect(value(request, 'IPv4', 'Source')).toBe('198.51.100.1');
		expect(value(request, 'IPv4', 'Source', 1)).toBe('192.0.2.10');
	});

	it('erspan', () => {
		const copies = decoded('erspan');
		expect(copies.map((p) => value(p, 'ERSPAN type II', 'Session ID'))).toEqual(['10', '10']);
		expect(copies.map((p) => value(p, 'ERSPAN type II', 'VLAN'))).toEqual(['20', '20']);
		expect(copies.map((p) => value(p, 'GRE', 'Sequence number'))).toEqual(['1', '2']);
	});

	it('mpls', () => {
		expect(decoded('mpls').map((p) => p.path[1])).toEqual(['MPLS 16003/24001', 'MPLS 24001']);
	});

	it('esp', () => {
		const [out, back] = decoded('esp');
		expect(value(out, 'ESP', 'SPI')).not.toBe(value(back, 'ESP', 'SPI'));
		expect([value(out, 'ESP', 'Sequence number'), value(back, 'ESP', 'Sequence number')]).toEqual(['1', '1']);
		expect(out.layers.map((l) => l.name)).toEqual(['Ethernet', 'IPv4', 'ESP']);
	});

	it('stp', () => {
		const [proposal, agreement] = decoded('stp');
		expect(proposal.layers.find((l) => l.name === 'Spanning tree')!.fields[1].note).toBe('proposal, designated port');
		expect(agreement.layers.find((l) => l.name === 'Spanning tree')!.fields[1].note).toBe('root port, learning, forwarding, agreement');
		for (const p of [proposal, agreement]) {
			expect(value(p, 'Ethernet', 'Length')).toBe('39 bytes');
			expect(p.layers[1].name).toBe('LLC');
		}
	});

	it('lldp', () => {
		for (const p of decoded('lldp')) {
			expect(value(p, 'LLDP', 'Time to live')).toBe('120 s');
			expect(value(p, 'LLDP', 'Management address')).toMatch(/^192\.0\.2\.10[12]$/);
		}
	});

	it('lacp', () => {
		const [one, two] = decoded('lacp');
		for (const p of [one, two]) {
			for (const who of ['Actor', 'Partner']) expect(p.layers[1].fields.find((f) => f.name === `${who} state`)!.note).toBe('active, aggregatable, in sync, collecting, distributing');
		}
		for (const field of ['system', 'key', 'port']) {
			expect(value(one, 'LACP', `Partner ${field}`)).toBe(value(two, 'LACP', `Actor ${field}`));
			expect(value(two, 'LACP', `Partner ${field}`)).toBe(value(one, 'LACP', `Actor ${field}`));
		}
	});

	it('cdp', () => {
		const [p] = decoded('cdp');
		expect(value(p, 'LLC and SNAP', 'Organization')).toBe('0x00000c');
		expect(value(p, 'CDP', 'Hold time')).toBe('180 s');
		expect(value(p, 'Ethernet', 'EtherType')).toBeUndefined();
	});
});
