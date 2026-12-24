import { describe, expect, it } from 'vitest';
import { decodePacket } from '../src/lib/packet';
import { arp, bytes, ethernet, icmp, ipv4, ipv6, ip6, mac, tcp, u16, udp, vxlan } from '../src/lib/packet-build';
import { PACKET_EXAMPLES, exampleById } from '../src/lib/packet-examples';
import { relate } from '../src/lib/packet-pairs';

const A = '00:00:5e:00:53:0a';
const B = '00:00:5e:00:53:01';

const related = (packets: (Uint8Array | number[])[]) => relate(packets.map((p) => decodePacket(Uint8Array.from(p))));
const example = (id: string) => relate(exampleById(id)!.packets.map((p) => decodePacket(p)));

const echo = (src: string, dst: string, type: number, id: number, seq: number) => ethernet(B, A, 0x0800, ipv4({ src, dst, proto: 1 }, icmp(type, 0, [...u16(id), ...u16(seq)])));
const query = (src: string, dst: string, sport: number, dport: number, id: number, response = false) =>
	ethernet(B, A, 0x0800, ipv4({ src, dst, proto: 17 }, udp(sport, dport, [...u16(id), ...u16(response ? 0x8180 : 0x0100), 0, 0, 0, 0, 0, 0, 0, 0])));

describe('the examples', () => {
	it('pair each reply with its request', () => {
		expect(example('ping')).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
		expect(example('ping6')).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
		expect(example('arp')).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
		expect(example('neighbor')).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
		expect(example('dns')).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
		expect(example('dhcp')).toEqual([{ answeredBy: 1 }, { replyTo: 0 }, { answeredBy: 3 }, { replyTo: 2 }]);
		// The SYN-ACK answers the SYN; the ACK and the client hello answer nothing.
		expect(example('tcp')).toEqual([{ answeredBy: 1 }, { replyTo: 0 }, {}, {}]);
		// Inside the tunnel, the inner ping.
		expect(example('vxlan')).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
	});

	it('say which packet an ICMP error is about', () => {
		expect(example('traceroute')).toEqual([{}, { about: 0 }]);
	});

	it('never link a packet to itself or to a later one', () => {
		for (const e of PACKET_EXAMPLES) {
			relate(e.packets.map((p) => decodePacket(p))).forEach((r, i) => {
				for (const to of [r.replyTo, r.about]) if (to !== undefined) expect(to, e.id).toBeLessThan(i);
				if (r.answeredBy !== undefined) expect(r.answeredBy, e.id).toBeGreaterThan(i);
			});
		}
	});
});

describe('near misses, which stay unlinked', () => {
	it('an echo reply from another address, or with another sequence number', () => {
		const request = echo('192.0.2.10', '203.0.113.5', 8, 7, 1);
		expect(related([request, echo('203.0.113.6', '192.0.2.10', 0, 7, 1)])).toEqual([{}, {}]);
		expect(related([request, echo('203.0.113.5', '192.0.2.10', 0, 7, 2)])).toEqual([{}, {}]);
		expect(related([request, echo('203.0.113.5', '192.0.2.10', 0, 7, 1)])).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
	});

	it('a reply that comes before its request', () => {
		expect(related([echo('203.0.113.5', '192.0.2.10', 0, 7, 1), echo('192.0.2.10', '203.0.113.5', 8, 7, 1)])).toEqual([{}, {}]);
	});

	it('a DNS response on other ports, or a query asked twice', () => {
		const ask = query('192.0.2.10', '192.0.2.53', 51000, 53, 0x1a2b);
		expect(related([ask, query('192.0.2.53', '192.0.2.10', 53, 51001, 0x1a2b, true)])).toEqual([{}, {}]);
		// Two open queries with the same key: either could be the one answered.
		expect(related([ask, ask, query('192.0.2.53', '192.0.2.10', 53, 51000, 0x1a2b, true)])).toEqual([{}, {}, {}]);
	});

	it('a second reply, which still answers the one request, while the request keeps the first', () => {
		const reply = echo('203.0.113.5', '192.0.2.10', 0, 7, 1);
		expect(related([echo('192.0.2.10', '203.0.113.5', 8, 7, 1), reply, reply])).toEqual([{ answeredBy: 1 }, { replyTo: 0 }, { replyTo: 0 }]);
	});

	it('a SYN-ACK that acknowledges another sequence number', () => {
		const out = (segment: number[]) => ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '203.0.113.5', proto: 6 }, segment));
		const back = (segment: number[]) => ethernet(A, B, 0x0800, ipv4({ src: '203.0.113.5', dst: '192.0.2.10', proto: 6 }, segment));
		const syn = out(tcp(51000, 443, { seq: 1000, flags: 0x02 }));
		expect(related([syn, back(tcp(443, 51000, { seq: 9, ack: 1000, flags: 0x12 }))])).toEqual([{}, {}]);
		expect(related([syn, back(tcp(443, 51000, { seq: 9, ack: 1001, flags: 0x12 }))])).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
		// A reset answers nothing here, even with the right number.
		expect(related([syn, back(tcp(443, 51000, { seq: 0, ack: 1001, flags: 0x14 }))])).toEqual([{}, {}]);
		// The sequence number wraps around.
		const late = out(tcp(51000, 443, { seq: 0xffffffff, flags: 0x02 }));
		expect(related([late, back(tcp(443, 51000, { seq: 9, ack: 0, flags: 0x12 }))])).toEqual([{ answeredBy: 1 }, { replyTo: 0 }]);
	});

	it('gratuitous ARP, an ARP probe and a duplicate address probe, which expect no reply', () => {
		const gratuitous = ethernet('ff:ff:ff:ff:ff:ff', A, 0x0806, arp(1, A, '192.0.2.10', '00:00:00:00:00:00', '192.0.2.10'));
		const probe = ethernet('ff:ff:ff:ff:ff:ff', A, 0x0806, arp(1, A, '0.0.0.0', '00:00:00:00:00:00', '192.0.2.10'));
		const reply = ethernet(A, B, 0x0806, arp(2, B, '192.0.2.10', A, '192.0.2.10'));
		expect(related([gratuitous, reply])).toEqual([{}, {}]);
		expect(related([probe, reply])).toEqual([{}, {}]);
		const dad = ethernet('33:33:ff:00:00:10', A, 0x86dd, ipv6({ src: '::', dst: 'ff02::1:ff00:10', next: 58, hops: 255 }, icmp(135, 0, [0, 0, 0, 0], ip6('2001:db8::10'))));
		const taken = ethernet('33:33:00:00:00:01', B, 0x86dd, ipv6({ src: '2001:db8::10', dst: 'ff02::1', next: 58, hops: 255 }, icmp(136, 0, [0x20, 0, 0, 0], [...ip6('2001:db8::10'), 2, 1, ...mac(B)])));
		expect(related([dad, taken])).toEqual([{}, {}]);
	});

	it('an ICMP error whose quote matches two earlier packets, or none', () => {
		const probe = ipv4({ src: '192.0.2.10', dst: '203.0.113.5', proto: 17, ttl: 1, id: 0x5a01, df: false }, udp(44001, 33434, Array(8).fill(0)));
		const sent = ethernet(B, A, 0x0800, probe);
		const error = ethernet(A, B, 0x0800, ipv4({ src: '192.0.2.1', dst: '192.0.2.10', proto: 1, ttl: 255 }, icmp(11, 0, [0, 0, 0, 0], probe.slice(0, 28))));
		expect(related([sent, error])).toEqual([{}, { about: 0 }]);
		expect(related([sent, sent, error])).toEqual([{}, {}, {}]);
		expect(related([error])).toEqual([{}]);
		// A router changes the TTL and the checksum, which are left out.
		const quoted = [...probe.slice(0, 28)];
		quoted[8] = 0;
		quoted[10] ^= 0xff;
		const changed = ethernet(A, B, 0x0800, ipv4({ src: '192.0.2.1', dst: '192.0.2.10', proto: 1, ttl: 255 }, icmp(11, 0, [0, 0, 0, 0], quoted)));
		expect(related([sent, changed])).toEqual([{}, { about: 0 }]);
	});

	it('an ICMPv6 error about a packet inside a tunnel, through its inner header', () => {
		const inner = ipv6({ src: '2001:db8::10', dst: '2001:db8:5::5', next: 17, hops: 1 }, udp(44001, 33434, Array(8).fill(0)));
		const sent = ethernet(B, A, 0x0800, ipv4({ src: '203.0.113.1', dst: '203.0.113.2', proto: 17 }, udp(52011, 4789, vxlan(10100, ethernet(B, A, 0x86dd, inner)))));
		const error = ethernet(A, B, 0x86dd, ipv6({ src: '2001:db8::1', dst: '2001:db8::10', next: 58, hops: 64 }, icmp(3, 0, [0, 0, 0, 0], inner)));
		expect(related([bytes(sent), error])).toEqual([{}, { about: 0 }]);
	});
});
