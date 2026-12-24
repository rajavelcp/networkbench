import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseHexDump } from '../src/lib/hex-dump';
import { decodePacket } from '../src/lib/packet';
import { PACKET_EXAMPLES } from '../src/lib/packet-examples';
import { fieldNote } from '../src/lib/packet-fields';

const source = readFileSync(new URL('../src/lib/packet.ts', import.meta.url), 'utf8');
const capture = readFileSync(new URL('../src/data/example-capture.txt', import.meta.url), 'utf8');

// The decoder's functions and the layer names their fields appear under.
const LAYERS: Record<string, string[]> = {
	arp: ['ARP'],
	cdp: ['CDP'],
	dhcp: ['DHCP'],
	dns: ['DNS'],
	erspan: ['ERSPAN type II', 'ERSPAN type III'],
	esp: ['ESP'],
	ethernet: ['Ethernet'],
	gre: ['GRE'],
	icmp: ['ICMP'],
	icmp6: ['ICMPv6'],
	ipv4: ['IPv4'],
	ipv6: ['IPv6', 'IPv6 fragment header'],
	llc: ['LLC', 'LLC and SNAP'],
	lldp: ['LLDP'],
	mpls: ['MPLS'],
	slow: ['LACP'],
	stp: ['Spanning tree'],
	tcp: ['TCP'],
	tls: ['TLS'],
	trustsec: ['Cisco TrustSec'],
	udp: ['UDP'],
	vlan: ['802.1Q tag', 'QinQ outer tag'],
	vxlan: ['VXLAN'],
};

// Every field name written as text in each decoder function.
function namesIn(fn: string): string[] {
	const start = source.search(new RegExp(`^function ${fn}\\(`, 'm'));
	expect(start, fn).toBeGreaterThan(-1);
	const end = source.slice(start + 1).search(/^(export )?function /m);
	const body = source.slice(start, end < 0 ? undefined : start + 1 + end);
	const names = [...body.matchAll(/(?:name: |(?:mac|ip)Field\(|address\()'([^']+)'/g)].map((m) => m[1]);
	for (const m of body.matchAll(/name: `\$\{who\} ([a-z]+)`/g)) names.push(`Actor ${m[1]}`, `Partner ${m[1]}`);
	if (body.includes('name: `Label ${')) names.push('Label 1', 'Label 2');
	return names;
}

describe('field notes', () => {
	it('explain every field the decoder writes', () => {
		for (const [fn, layers] of Object.entries(LAYERS)) {
			for (const name of namesIn(fn)) {
				expect(
					layers.some((layer) => fieldNote(layer, name)),
					`${fn}: ${name}`,
				).toBe(true);
			}
		}
	});

	it('cover every field in the examples, and in damaged copies of them', () => {
		const sources = [...parseHexDump(capture).packets, ...PACKET_EXAMPLES.flatMap((e) => e.packets)];
		let seed = 11;
		const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
		for (const bytes of sources) {
			const copies = [bytes, ...Array.from({ length: 40 }, () => {
				const damaged = Uint8Array.from(bytes);
				for (let k = 0; k < 3; k++) damaged[Math.floor(random() * damaged.length)] = Math.floor(random() * 256);
				return damaged;
			})];
			for (const copy of copies) {
				for (const layer of decodePacket(copy).layers) {
					for (const field of layer.fields) expect(fieldNote(layer.name, field.name), `${layer.name}: ${field.name}`).toBeTruthy();
				}
			}
		}
	});

	it('are written as the rest of the site', () => {
		const notes = new Set<string>();
		for (const [fn, layers] of Object.entries(LAYERS)) for (const name of namesIn(fn)) for (const layer of layers) notes.add(fieldNote(layer, name) ?? '');
		notes.delete('');
		for (const note of notes) {
			expect(note, note).toMatch(/^[A-Z0-9“].*[.)]$/);
			expect(note, note).not.toMatch(/n[’']t\b|\b(it|that|there)[’']s\b|[’'](ll|re|ve|d)\b/i);
			expect(note.length, note).toBeLessThanOrEqual(400);
		}
	});

	it('read a quoted header’s fields as the header’s own', () => {
		expect(fieldNote('Original IPv4', 'Time to live')).toBe(fieldNote('IPv4', 'Time to live'));
		expect(fieldNote('IPv6 routing header', 'Segments left')).toMatch(/still has to visit/);
		expect(fieldNote('MPLS', 'Label 3')).toMatch(/^Four bytes: a 20-bit label/);
		expect(fieldNote('HTTPS data', 'Length')).toMatch(/does not read inside it/);
		expect(fieldNote('TCP', 'Option: fast open')).toBe('A TCP option the decoder names but does not read further.');
	});
});
