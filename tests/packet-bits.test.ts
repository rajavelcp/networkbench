import { describe, expect, it } from 'vitest';
import { decodePacket } from '../src/lib/packet';
import { readBits } from '../src/lib/packet-bits';
import { PACKET_EXAMPLES, exampleById } from '../src/lib/packet-examples';
import { type Link, explain } from '../src/lib/packet-explain';

const decoded = (id: string, n = 0) => decodePacket(exampleById(id)!.packets[n]);
// The first sentence from that field in any of the example's packets.
const linkOf = (id: string, layer: string, field: string | null) => {
	for (const bytes of exampleById(id)!.packets) {
		const packet = decodePacket(bytes);
		const link = explain(packet).links.find((l) => packet.layers[l.layer].name === layer && (field === null ? l.fields.length === 0 : l.fields[0] === field) && (layer !== 'DNS' || readBits(packet, l)));
		if (link) return { packet, link };
	}
	throw new Error(`no ${field} in ${id}`);
};
const shown = (r: ReturnType<typeof readBits>) => r && { bits: r.groups.map((g) => (g.marked ? `[${g.bits}]` : g.bits)).join(' '), words: r.words };

describe('bit readings in the Explain caption', () => {
	it('splits the IPv4 and TCP header length bytes, marking the length', () => {
		const ip = linkOf('dhcp', 'IPv4', 'Header length');
		expect(shown(readBits(ip.packet, ip.link))).toEqual({ bits: '0100 [0101]', words: 'version 4, header length 5 × 4 = 20 bytes' });
		const tcp = linkOf('tcp', 'TCP', 'Header length');
		const r = readBits(tcp.packet, tcp.link)!;
		const words = Number(tcp.packet.layers[tcp.link.layer].fields.find((f) => f.name === 'Header length')!.value.match(/^\d+/)![0]) / 4;
		expect(shown(r)).toEqual({ bits: `[${words.toString(2).padStart(4, '0')}] 0000`, words: `header length ${words} × 4 = ${words * 4} bytes, reserved 0` });
	});

	it('reads an MPLS label stack entry, a DHCP flag, LACP state and a DNS name pointer', () => {
		const mpls = linkOf('mpls', 'MPLS', 'Label 1');
		const bytes = [...mpls.packet.bytes.subarray(mpls.link.from.start, mpls.link.from.end)];
		const entry = bytes.reduce((n, b) => n * 256 + b, 0);
		expect(readBits(mpls.packet, mpls.link)!.words).toBe(`label ${Math.floor(entry / 4096)}, traffic class ${(entry >> 9) & 7}, bottom of stack ${(entry >> 8) & 1}, TTL ${entry & 255}`);
		// The decoder's "Label 1" is the whole entry: the label is checked, but no part is marked.
		expect(readBits(mpls.packet, mpls.link)!.groups.map((g) => g.marked)).toEqual([false, false, false, false]);

		const dhcp = linkOf('dhcp', 'DHCP', 'Broadcast flag');
		expect(shown(readBits(dhcp.packet, dhcp.link))).toEqual({ bits: '[1] 000000000000000', words: 'broadcast flag 1, reserved 0' });

		const lacp = linkOf('lacp', 'LACP', 'Actor state');
		const state = lacp.packet.bytes[lacp.link.from.start];
		const names = ['Activity', 'Timeout', 'Aggregation', 'Synchronization', 'Collecting', 'Distributing', 'Defaulted', 'Expired'];
		const set = names.filter((_, bit) => state & (1 << bit)).reverse();
		expect(readBits(lacp.packet, lacp.link)!.words).toBe(set.length ? `set: ${set.join(', ')}` : 'none set');

		const dns = linkOf('dns', 'DNS', null);
		expect(shown(readBits(dns.packet, dns.link))).toEqual({ bits: '11 00000000001100', words: 'pointer bits 3, offset 12' });
	});

	it('reads the IPv4 flags with the fragment offset, and DSCP with ECN', () => {
		const packet = decoded('dhcp');
		const ipv4 = packet.layers.findIndex((l) => l.name === 'IPv4');
		const s = packet.layers[ipv4].start;
		const fragment: Link = { kind: 'next', layer: ipv4, fields: ['Fragment offset'], from: { start: s + 6, end: s + 8 }, to: [], text: '' };
		const flags = packet.bytes[s + 6];
		expect(readBits(packet, fragment)!.words).toBe(`reserved 0, DF ${(flags >> 6) & 1}, MF ${(flags >> 5) & 1}, fragment offset 0 × 8 = 0 bytes`);
		const vxlan = linkOf('vxlan', 'IPv4', 'DSCP');
		const tos = vxlan.packet.bytes[vxlan.link.from.start];
		expect(readBits(vxlan.packet, vxlan.link)!.words).toBe(`DSCP ${tos >> 2}, ECN ${tos & 3}`);
	});

	it('gives no reading when the marked part does not match the value the decoder shows', () => {
		const { packet, link } = linkOf('dhcp', 'IPv4', 'Header length');
		const field = packet.layers[link.layer].fields.find((f) => f.name === 'Header length')!;
		field.value = '24 bytes';
		expect(readBits(packet, link)).toBeNull();
	});

	it('accounts for every bit, and marks at most one part', () => {
		for (const example of PACKET_EXAMPLES)
			for (const bytes of example.packets) {
				const packet = decodePacket(bytes);
				for (const link of explain(packet).links) {
					const bits = readBits(packet, link);
					if (!bits) continue;
					expect(bits.groups.map((g) => g.bits).join('').length).toBe((link.from.end - link.from.start) * 8);
					expect(bits.groups.filter((g) => g.marked).length).toBeLessThanOrEqual(1);
				}
			}
	});
});
