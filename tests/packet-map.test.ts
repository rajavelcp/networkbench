import { describe, expect, it } from 'vitest';
import { decodePacket } from '../src/lib/packet';
import { PACKET_EXAMPLES, exampleById } from '../src/lib/packet-examples';
import { explain } from '../src/lib/packet-explain';
import { COVERS, DATA_UNITS, arcLabels, fieldLabel, layoutMap, linkAt, placeBeside, readAs } from '../src/lib/packet-map';

const measure = (text: string) => text.length * 6.5;
const layout = (bytes: Uint8Array, width = 600) => {
	const packet = decodePacket(bytes);
	return { packet, map: layoutMap(explain(packet), bytes.length, width, measure, 10, 10) };
};

describe('the Explain map', () => {
	it('draws headers to scale and squeezes long data', () => {
		const { map } = layout(exampleById('mtu6')!.packets[0]);
		expect(map.squeezed).toBe(true);
		const [ethernet, ipv6] = map.rows;
		// Ethernet's 14 bytes against IPv6's 40.
		expect((ethernet.header[1] - ethernet.header[0]) / (ipv6.header[1] - ipv6.header[0])).toBeCloseTo(14 / 40);
		const data = map.rows.at(-1)!;
		// The data the ICMPv6 error quotes, named so on the map.
		expect(data.name).toBe('quoted HTTPS data');
		expect(data.header[1] - data.header[0]).toBeCloseTo((ethernet.header[1] - ethernet.header[0]) * (DATA_UNITS / 14));
		const { map: arp } = layout(exampleById('arp')!.packets[0]);
		expect(arp.squeezed).toBe(false);
	});

	it('numbers the bar where each header starts, and says what each row carries', () => {
		const dhcp = PACKET_EXAMPLES.find((e) => e.id === 'dhcp')!;
		const bytes = dhcp.packets[0];
		const { map } = layout(bytes, 900);
		expect(map.offsets.map((o) => o.byte)).toEqual([0, 14, 34, 42, bytes.length]);
		expect(map.rows[0].carries).toBe(bytes.length - 14);
	});

	it('names a marked field with its value, and draws lengths and checksums as brackets', () => {
		const bytes = PACKET_EXAMPLES.find((e) => e.id === 'dhcp')!.packets[0];
		const packet = decodePacket(bytes);
		const x = explain(packet);
		const total = x.links.find((l) => l.fields[0] === 'Total length')!;
		expect(COVERS.has(total.kind)).toBe(true);
		expect(fieldLabel(packet, total)).toEqual({ text: `Total length = ${packet.layers[total.layer].fields.find((f) => f.name === 'Total length')!.value}`, warn: false });
		const next = x.links.find((l) => l.kind === 'next')!;
		expect(COVERS.has(next.kind)).toBe(false);
		const two = x.links.find((l) => l.fields.length === 2);
		if (two) expect(fieldLabel(packet, two)).toEqual({ text: two.fields.join(' and '), warn: false });
	});

	it('reads the marked bytes as the field’s number only when they are that number', () => {
		const packet = decodePacket(PACKET_EXAMPLES.find((e) => e.id === 'dhcp')!.packets[0]);
		const links = explain(packet).links;
		const byField = (name: string) => links.find((l) => l.fields.length === 1 && l.fields[0] === name && packet.layers[l.layer].name === 'IPv4')!;
		const total = packet.layers[byField('Total length').layer].fields.find((f) => f.name === 'Total length')!.value;
		const n = Number(total.match(/^\d+/)![0]);
		expect(readAs(packet, byField('Total length'))).toBe(`0x${n.toString(16).padStart(4, '0')} = ${n}`);
		expect(readAs(packet, byField('Protocol'))).toBe('17');
		// 4 bits of the first byte: the bytes are not the value, so there is no reading.
		expect(readAs(packet, byField('Header length'))).toBeNull();
		// A hex value or an address is not a plain number.
		expect(readAs(packet, byField('Checksum'))).toBeNull();
		// Over every example, a reading is always the shown number.
		for (const example of PACKET_EXAMPLES)
			for (const bytes of example.packets) {
				const p = decodePacket(bytes);
				for (const link of explain(p).links) {
					const reads = readAs(p, link);
					if (reads === null) continue;
					const value = p.layers[link.layer].fields.find((f) => f.name === link.fields[0])!.value;
					expect(value.startsWith(reads.split(' = ').at(-1)!), `${example.id} ${link.fields[0]}`).toBe(true);
				}
			}
	});

	it('names the arcs where the names fit, shorter where they do not, never touching or crossing another', () => {
		const arc = (name: string, from: number, to: number, top = 40) => ({ name, from, to, top });
		// Two arcs side by side: "Protocol" would touch "EtherType", which is placed first.
		expect(arcLabels([arc('EtherType', 30, 70), arc('Protocol', 60, 80)], measure, 600).map((l) => l.text)).toEqual(['EtherType']);
		// "Destination port" would touch "Protocol"; "Port" fits.
		expect(arcLabels([arc('Protocol', 100, 160), arc('Destination port', 180, 210)], measure, 600).map((l) => l.text)).toEqual(['Protocol', 'Port']);
		// Off the drawing's edge: left out.
		expect(arcLabels([arc('Type', 590, 599)], measure, 600)).toEqual([]);
		// A low label under a taller arc that rises through its line is left out; the taller one's is kept.
		expect(arcLabels([arc('EtherType', 100, 110, 46), arc('Next header', 60, 300, 20)], measure, 600).map((l) => l.text)).toEqual(['Next header']);
		// An arc with no name gets no label, but still keeps others off it.
		expect(arcLabels([arc('', 100, 200, 20), arc('EtherType', 140, 150, 46)], measure, 600)).toEqual([]);
		const [label] = arcLabels([arc('Protocol', 100, 160, 30)], measure, 600);
		expect(label).toEqual({ text: 'Protocol', x: 130, y: 26 });
	});

	it('says whether a checksum is correct, and marks a wrong one', () => {
		const bytes = PACKET_EXAMPLES.find((e) => e.id === 'dhcp')!.packets[0];
		const checksumOf = (b: Uint8Array) => {
			const packet = decodePacket(b);
			const link = explain(packet).links.find((l) => l.kind === 'checksum' && packet.layers[l.layer].name === 'IPv4')!;
			return { label: fieldLabel(packet, link), value: packet.layers[link.layer].fields.find((f) => f.name === 'Checksum')!.value };
		};
		const good = checksumOf(bytes);
		expect(good.label).toEqual({ text: `Checksum = ${good.value}, correct`, warn: false });
		// The IPv4 checksum is bytes 24 and 25.
		const broken = bytes.slice();
		broken[25] ^= 0xff;
		const bad = checksumOf(broken);
		expect(bad.label).toEqual({ text: `Checksum = ${bad.value}, wrong`, warn: true });
	});

	it('places a label beside a row, before it when after has no room, and cuts it short only when neither has', () => {
		expect(placeBeside('Total length = 298', [100, 200], measure, 600)).toEqual({ text: 'Total length = 298', x: 206, anchor: 'start' });
		expect(placeBeside('Total length = 298', [400, 560], measure, 600)).toEqual({ text: 'Total length = 298', x: 394, anchor: 'end' });
		const cut = placeBeside('Total length = 298', [40, 160], measure, 240)!;
		expect(cut.text.endsWith('…')).toBe(true);
		expect(cut.x + measure(cut.text)).toBeLessThanOrEqual(240);
		expect(placeBeside('Total length = 298', [10, 590], measure, 600)).toBeNull();
	});

	it('marks where data is drawn shorter, and the rows a short capture cuts', () => {
		const { map } = layout(exampleById('mtu6')!.packets[0]);
		expect(map.breaks.length).toBeGreaterThan(0);
		// Each break lies inside the squeezed data it marks, which ends the packet here.
		const data = map.rows.at(-1)!;
		for (const b of map.breaks) expect(b).toBeGreaterThan(data.header[0]);
		expect(layout(exampleById('arp')!.packets[0]).map.breaks).toEqual([]);

		const full = PACKET_EXAMPLES.find((e) => e.id === 'dhcp')!.packets[0];
		expect(layout(full).map.rows.some((row) => row.cut)).toBe(false);
		const { map: short } = layout(full.slice(0, 200));
		// Ethernet has no length of its own; IPv4 and UDP count bytes past the capture's end.
		expect(short.rows.filter((row) => row.cut).map((row) => row.name)).toEqual(expect.arrayContaining(['IPv4', 'UDP']));
		expect(short.rows[0].cut).toBe(false);
	});

	it('says how many counted bytes are past the end of a short capture', () => {
		const full = PACKET_EXAMPLES.find((e) => e.id === 'dhcp')!.packets[0];
		const lengths = (bytes: Uint8Array) => explain(decodePacket(bytes)).links.filter((l) => l.kind === 'length' && l.fields[0] === 'Total length');
		expect(lengths(full)[0].beyond).toBeUndefined();
		const [total] = lengths(full.slice(0, 200));
		expect(total.to).toEqual([{ start: 14, end: 200 }]);
		expect(total.beyond).toBe(full.length - 200);
	});

	it('finds the sentence about the field under the pointer', () => {
		const bytes = PACKET_EXAMPLES.find((e) => e.id === 'dhcp')!.packets[0];
		const packet = decodePacket(bytes);
		const x = explain(packet);
		const map = layoutMap(x, bytes.length, 900, measure, 1, 1);
		const ipv4 = packet.layers.findIndex((l) => l.name === 'IPv4');
		const field = (name: string) => x.links.findIndex((l) => l.layer === ipv4 && l.fields[0] === name);
		const middle = (i: number) => (map.x(x.links[i].from.start) + map.x(x.links[i].from.end)) / 2;
		// In the IPv4 row, on the Protocol byte and on Total length.
		expect(linkAt(x, map, ipv4, middle(field('Protocol')))).toBe(field('Protocol'));
		expect(linkAt(x, map, ipv4, middle(field('Total length')))).toBe(field('Total length'));
		// Just beside a 1-byte field (on TTL, which has no sentence) still finds it; far from every
		// field finds nothing.
		expect(linkAt(x, map, ipv4, map.x(x.links[field('Protocol')].from.start) - 3)).toBe(field('Protocol'));
		expect(linkAt(x, map, ipv4, map.x(bytes.length) - 2)).toBeNull();
		// On the bar, any layer's field: the UDP destination port.
		const udp = packet.layers.findIndex((l) => l.name === 'UDP');
		const port = x.links.findIndex((l) => l.layer === udp && l.fields[0] === 'Destination port');
		expect(linkAt(x, map, null, middle(port))).toBe(port);
		// A row only offers its own layer's fields.
		expect(linkAt(x, map, ipv4, middle(port))).not.toBe(port);
	});

	it('names the rows inside a tunnel, so its two IPv4 rows are told apart', () => {
		const { map } = layout(exampleById('vxlan')!.packets[0]);
		expect(map.rows.map((row) => row.name)).toEqual(expect.arrayContaining(['IPv4', 'inner IPv4', 'inner Ethernet']));
	});

	it('fills the width, steps each row down from the one carrying it, and keeps labels on the drawing', () => {
		for (const example of PACKET_EXAMPLES) {
			for (const bytes of example.packets) {
				for (const width of [320, 600, 900]) {
					const { packet, map } = layout(bytes, width);
					expect(map.x(0)).toBe(10);
					// Byte numbers: from 0 to the packet's length, in order, never touching.
					expect(map.offsets[0].byte).toBe(0);
					expect(map.offsets.at(-1)!.byte).toBe(bytes.length);
					const spans = map.offsets.map((o) => {
						const w = measure(String(o.byte));
						return o.anchor === 'start' ? [o.x, o.x + w] : o.anchor === 'end' ? [o.x - w, o.x] : [o.x - w / 2, o.x + w / 2];
					});
					for (let k = 1; k < spans.length; k++) expect(spans[k][0], `${example.id} at ${width}`).toBeGreaterThan(spans[k - 1][1]);
					for (const o of map.offsets) expect(packet.layers.some((l) => l.start === o.byte) || o.byte === bytes.length).toBe(true);
					expect(map.x(bytes.length)).toBeCloseTo(width - 10);
					for (let b = 1; b <= bytes.length; b++) expect(map.x(b)).toBeGreaterThanOrEqual(map.x(b - 1));
					map.rows.forEach((row, i) => {
						expect(row.header[0], `${example.id} ${row.name}`).toBeCloseTo(map.x(packet.layers[i].start));
						if (row.payload) expect(row.payload[0]).toBeCloseTo(row.header[1]);
						const text = measure(row.name);
						const [from, to] = row.label.anchor === 'start' ? [row.label.x, row.label.x + text] : [row.label.x - text, row.label.x];
						expect(from, `${example.id} ${row.name} at ${width}`).toBeGreaterThanOrEqual(0);
						expect(to, `${example.id} ${row.name} at ${width}`).toBeLessThanOrEqual(width);
					});
				}
			}
		}
	});
});
