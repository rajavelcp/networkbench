import { describe, expect, it } from 'vitest';
import { decodePacket } from '../src/lib/packet';
import { PACKET_EXAMPLES, exampleById } from '../src/lib/packet-examples';
import { relate } from '../src/lib/packet-pairs';
import { mirror } from '../src/lib/packet-mirror';

const pair = (id: string) => {
	const packets = exampleById(id)!.packets.map((b) => decodePacket(b));
	const reply = relate(packets).findIndex((r) => r.replyTo !== undefined);
	const request = relate(packets)[reply].replyTo!;
	return { request: packets[request], reply: packets[reply], mirrors: mirror(packets[request], packets[reply], request + 1) };
};
const summary = (id: string) => {
	const { reply, mirrors } = pair(id);
	return mirrors.map((m) => `${reply.layers[m.layer].name} ${m.how} ${m.text.split(':')[0]}`);
};

describe('what a reply repeats from its request', () => {
	it('ping: addresses swapped, identifier, sequence number and data the same', () => {
		expect(summary('ping')).toEqual([
			'Ethernet swapped Source and destination MAC addresses',
			'IPv4 swapped Source and destination addresses',
			'ICMP same Identifier and sequence number',
			'ICMP data same Data',
		]);
		const { mirrors } = pair('ping');
		expect(mirrors[0].text).toBe('Source and destination MAC addresses: packet 1’s, swapped. The reply comes from where the request went and goes back to where it came from.');
	});

	it('DNS: ports swapped, the ID and the question the same', () => {
		expect(summary('dns')).toEqual([
			'Ethernet swapped Source and destination MAC addresses',
			'IPv4 swapped Source and destination addresses',
			'UDP swapped Source and destination ports',
			'DNS same Transaction ID',
			'DNS same Question',
		]);
	});

	it('TCP: the SYN-ACK acknowledges the sequence number plus one', () => {
		const { request, reply, mirrors } = pair('tcp');
		const ack = mirrors.find((m) => m.how === 'plus one')!;
		const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
		const [{ request: seq, reply: acked }] = ack.pairs;
		expect((u32(request.bytes, seq.start) + 1) >>> 0).toBe(u32(reply.bytes, acked.start));
	});

	it('ARP and neighbor discovery: back to the sender only, as the request went to a shared address', () => {
		expect(summary('arp')).toEqual(['Ethernet back Destination MAC address', 'ARP same Sender address', 'ARP swapped Target MAC and address']);
		expect(summary('neighbor')).toEqual(['Ethernet back Destination MAC address', 'IPv6 back Destination address', 'ICMPv6 same Target']);
	});

	it('DHCP: says nothing of addresses the offer does not send back', () => {
		expect(summary('dhcp')).toEqual(['UDP swapped Source and destination ports', 'DHCP same Transaction ID', 'DHCP same Client MAC']);
	});

	it('a tunnel: outer with outer and inner with inner, the inner ones named so', () => {
		const lines = summary('vxlan');
		expect(lines).toEqual(expect.arrayContaining(['IPv4 swapped Source and destination addresses', 'IPv4 swapped Inner source and destination addresses']));
	});

	it('every pair it states holds in the bytes, in every example', () => {
		for (const example of PACKET_EXAMPLES) {
			const packets = example.packets.map((b) => decodePacket(b));
			relate(packets).forEach((relation, i) => {
				if (relation.replyTo === undefined) return;
				const request = packets[relation.replyTo];
				for (const m of mirror(request, packets[i], relation.replyTo + 1)) {
					expect(m.text, example.id).toMatch(new RegExp(`packet ${relation.replyTo + 1}’s`));
					expect(m.text).not.toMatch(/['"]/);
					for (const { request: a, reply: b } of m.pairs) {
						const from = [...request.bytes.subarray(a.start, a.end)];
						const to = [...packets[i].bytes.subarray(b.start, b.end)];
						expect(to.length).toBe(from.length);
						if (m.how !== 'plus one') expect(to, `${example.id} ${m.text}`).toEqual(from);
					}
				}
			});
		}
	});

	it('says nothing when the two packets do not repeat each other', () => {
		const ping = exampleById('ping')!.packets.map((b) => decodePacket(b));
		const dns = exampleById('dns')!.packets.map((b) => decodePacket(b));
		expect(mirror(ping[0], dns[1], 1).filter((m) => m.how === 'same')).toEqual([]);
	});
});
