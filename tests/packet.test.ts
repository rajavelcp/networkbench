import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readCaptureFile, writePcap } from '../src/lib/capture-file';
import { parseHexDump, toHexDump } from '../src/lib/hex-dump';
import { type Packet, decodePacket } from '../src/lib/packet';
import { formatGap, formatSince, formatTime } from '../src/lib/packet-time';

const example = readFileSync(new URL('../src/data/example-capture.txt', import.meta.url), 'utf8');
const hexOf = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const field = (packet: Packet, layer: string, name: string) => packet.layers.find((l) => l.name === layer)?.fields.find((f) => f.name === name);
const value = (packet: Packet, layer: string, name: string) => field(packet, layer, name)?.value;

// A TCP SYN from 192.168.0.1 to 192.168.0.2, starting at the IP header.
const SYN = '4500003c1c4640004006 9d22 c0a80001c0a80002 d6a80050 00000001 00000000 a002 7210 0000 0000 020405b40402080a0000000100000000 01030307';

describe('reading hex dumps', () => {
	it('reads a Cisco monitor capture dump, ignoring the text column and headings', () => {
		const { packets, ignored } = parseHexDump(example);
		expect(packets.map((p) => p.length)).toEqual([70, 74, 124, 84]);
		expect(ignored).toBe(4);
		expect(hexOf(packets[0]).slice(0, 24)).toBe('00000c9ff06e005056a81b2c');
	});

	it('reads tcpdump -x, tshark and plain hex the same way', () => {
		const want = '4500003c1c46400040069d22c0a80001c0a80002';
		const tcpdump = '\t0x0000:  4500 003c 1c46 4000 4006 9d22 c0a8 0001  E..<.F@.@..\'....\n\t0x0010:  c0a8 0002                                ....';
		const tshark = '0000  45 00 00 3c 1c 46 40 00 40 06 9d 22 c0 a8 00 01   E..<.F@.@..\'....\n0010  c0 a8 00 02                                       ....';
		const hexdump = '00000000  45 00 00 3c 1c 46 40 00  40 06 9d 22 c0 a8 00 01  |E..<.F@.@..\'....|\n00000010  c0 a8 00 02                                       |....|';
		for (const text of [tcpdump, tshark, hexdump, want, '45:00:00:3c:1c:46:40:00:40:06:9d:22:c0:a8:00:01:c0:a8:00:02', '0x45, 0x00, 0x00, 0x3c, 0x1c, 0x46, 0x40, 0x00,\n0x40, 0x06, 0x9d, 0x22, 0xc0, 0xa8, 0x00, 0x01, 0xc0, 0xa8, 0x00, 0x02']) {
			const { packets } = parseHexDump(text);
			expect(packets.map(hexOf)).toEqual([want]);
		}
	});

	it('reads offsets followed by a whole line of hex run together, never the offset as data', () => {
		const want = '005056a81b2c00000c9ff06e0800450000341c4640004006';
		const text = '0000:  005056a81b2c00000c9ff06e08004500\n0010:  00341c4640004006';
		const dump = parseHexDump(text);
		expect(dump.packets.map(hexOf)).toEqual([want]);
		expect(dump.short).toBeUndefined();
		// A line too long to be one row is not read as plain hex, offset and all.
		expect(parseHexDump(`0000: ${'45'.repeat(70)}`).packets).toEqual([]);
	});

	it('reads a packet on one line whole, however long the line is', () => {
		const bytes = Array.from({ length: 80 }, (_, i) => (i + 0x40).toString(16).padStart(2, '0'));
		const groups = (n: number, size: number) => bytes.slice(0, n).join('').match(new RegExp(`.{1,${size * 2}}`, 'g'))!.join(' ');
		const read = (text: string) => parseHexDump(text).packets.map(hexOf);
		for (const [n, size] of [[17, 1], [32, 1], [32, 2], [42, 4], [32, 32], [64, 64], [80, 1]]) {
			const want = bytes.slice(0, n).join('');
			const line = `0000: ${groups(n, size)}`;
			expect(read(line), line).toEqual([want]);
			expect(read(`  ${line}`), line).toEqual([want]);
			// With a text column, behind a gap or a single space.
			for (const gap of ['   ', ' ']) expect(read(`${line}${gap}${'E.|'.repeat(n).slice(0, n)}`), line).toEqual([want]);
			expect(read(`Packet 1\n${line}\nPacket 2\n${line}`), line).toEqual([want, want]);
		}
		const long = bytes.join(' ');
		expect(read(`0000: ${long}\n0050: ${long}`)).toEqual([bytes.join('').repeat(2)]);
	});

	it('does not take text that looks like hex for more of a full line', () => {
		const pairs = '31 32 33 34 35 36 37 38 39 30 31 32 33 34 35 36';
		const want = pairs.replaceAll(' ', '');
		for (const data of [pairs, want, want.replace(/.{8}(?=.)/g, '$& ')])
			for (const text of ['   1234 5678 9012 3456', '  AB', ' 1234567890123456', ' 12 4.67890123456', ' 12345678901234.6'])
				expect(parseHexDump(`0000: ${data}${text}`).packets.map(hexOf), data + text).toEqual([want]);
	});

	it('says when a line holds more that may be data, rather than cutting it unsaid', () => {
		const pairs = Array.from({ length: 32 }, (_, i) => (i + 0x40).toString(16));
		const eights = [0, 8, 16, 24].map((at) => pairs.slice(at, at + 8).join(' '));
		const joined = pairs.join('');
		// A double space after every 8 bytes, or groups of different sizes run together.
		for (const data of [eights.join('  '), eights.slice(0, 3).join('  '), `${eights.slice(0, 2).join('  ')}  50 51`, `${joined.slice(0, 32)} ${joined.slice(32, 48)}`]) {
			expect(parseHexDump(`Packet 1\n0000: ${data}`).unread, data).toEqual({ line: 2, offset: 0, bytes: 16 });
		}
		// The next offset says how long the line is, so all of it is read.
		const whole = parseHexDump(`0000: ${eights.join('  ')}\n0020: 60 61`);
		expect(whole.unread).toBeUndefined();
		expect(whole.packets.map(hexOf)).toEqual([`${joined}6061`]);
	});

	it('does not take a text column for unread data, though it looks like hex', () => {
		const line = (chars: string, text: string) => `0000: ${Array.from(chars, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(' ')}${text}`;
		for (const [chars, text] of [
			['1234567890123456', ' 1234567890123456'],
			['1234567890123456', '   12345678 90123456'],
			['1234567890123456', '   1234 5678 9012 3456'],
			['12345678AB      ', '   12345678AB'],
			['12 45 78AB\x00\xe8|<>"', '   12 45 78AB.h|<>"'],
			['12 45678AB\x00\x01\x02\x03\x04\x05', '   12.45678AB......'],
		]) {
			const dump = parseHexDump(line(chars, text));
			expect(dump.packets.map((p) => p.length), text).toEqual([16]);
			expect(dump.unread, text).toBeUndefined();
		}
	});

	it('tells a short last line’s text from its data by what it says, not by its length', () => {
		// Text with a | in it, and text whose last character is a space.
		for (const chars of ['ED|a6CDC|', '4e7066|B', 'b32df8E1 0C ']) {
			const bytes = Uint8Array.from(chars, (c) => c.charCodeAt(0));
			expect(parseHexDump(toHexDump([bytes])).packets, chars).toEqual([bytes]);
		}
		// Three bytes after a gap are eight characters, as many as the bytes before them.
		for (const eight of ['31 32 33 34 35 36 37 38', '00 00 00 00 00 00 00 00'])
			for (const more of ['45 00 00', '45 00 00 14']) expect(hexOf(parseHexDump(`0000: ${eight}  ${more}`).packets[0])).toBe(`${eight}${more}`.replaceAll(' ', ''));
	});

	it('never reads an offset as data, indented or not', () => {
		for (const line of ['0010:', '0000: 450 000', `0000: ${'45'.repeat(80)}`, '0x0010:'])
			for (const indent of ['', '  ', '\t']) expect(parseHexDump(indent + line), indent + line).toMatchObject({ packets: [], ignored: 1 });
	});

	it('names a line that holds fewer bytes than the next offset says, rather than closing the gap', () => {
		const text = '0000: 45000014 00004000\n0010: 40060000 c0000201 c0000202';
		expect(parseHexDump(text).short).toEqual({ line: 1, offset: 0, bytes: 8, step: 16 });
		// A pager prompt between two full lines is not a gap.
		const paged = '0000: 0102 0304 0506 0708 090a 0b0c 0d0e 0f10\n --More-- \n0010: 1112';
		expect(parseHexDump(paged).short).toBeUndefined();
	});

	it('does not take a text column that looks like hex for data', () => {
		const text = '0000  31 32 33 34 35 36 37 38 39 30 31 32 33 34 35 36   1234 5678 9012 3456\n0010  41 42                                             AB';
		expect(hexOf(parseHexDump(text).packets[0])).toBe('313233343536373839303132333435364142');
	});

	it('starts a new packet when the offsets start again, and carries on past a pager prompt', () => {
		const text = '0000: 0102 0304\n0000: 0506\n --More-- \n0002: 0708';
		expect(parseHexDump(text).packets.map(hexOf)).toEqual(['01020304', '05060708']);
	});

	it('reads the older IOS dump, which starts part way along a line of memory', () => {
		const text = '65A1F2A0:                   0026 0B1C2D40          .&..-@\n65A1F2B0: 0019E8A2 1E100800 4500003C           ..h"....E..<';
		expect(hexOf(parseHexDump(text).packets[0])).toBe('00260b1c2d400019e8a21e1008004500003c');
	});

	it('splits plain hex into packets at blank lines', () => {
		expect(parseHexDump('0102\n0304\n\n0506').packets.map(hexOf)).toEqual(['01020304', '0506']);
	});
});

describe('reading capture files', () => {
	it('reads back a pcap file it wrote, at the Ethernet or the IP header', () => {
		const frames = parseHexDump(example).packets;
		const capture = readCaptureFile(writePcap(frames, 1))!;
		expect(capture.packets).toEqual(frames);
		expect(capture.total).toBe(4);
		const ip = [frames[0].subarray(18)];
		const raw = readCaptureFile(writePcap(ip, 101))!;
		expect(raw.packets).toEqual(ip);
		expect(raw.starts).toEqual(['ip']);
	});

	const frames = parseHexDump(example).packets;
	const u32 = (n: number, little = true) => {
		const b = new Uint8Array(4);
		new DataView(b.buffer).setUint32(0, n, little);
		return [...b];
	};
	const u16 = (n: number) => [n & 255, n >> 8];
	const pad = (bytes: number[]) => [...bytes, ...Array((4 - (bytes.length % 4)) % 4).fill(0)];
	const block = (type: number, body: number[]) => [...u32(type), ...u32(body.length + 12), ...body, ...u32(body.length + 12)];

	it('reads pcap, in either byte order', () => {
		for (const little of [true, false]) {
			const file = [...u32(0xa1b2c3d4, little), 0, 0, 0, 0, ...u32(0, little), ...u32(0, little), ...u32(65535, little), ...u32(1, little)];
			for (const frame of frames) file.push(...u32(1, little), ...u32(0, little), ...u32(frame.length, little), ...u32(frame.length, little), ...frame);
			const capture = readCaptureFile(Uint8Array.from(file), 3)!;
			expect(capture).toMatchObject({ total: 4, unreadable: 0 });
			expect(capture.packets.map(hexOf)).toEqual(frames.slice(0, 3).map(hexOf));
		}
	});

	it('reads pcapng, with a link type for each interface', () => {
		const cooked = [...Array(14).fill(0), 8, 0, ...frames[0].subarray(18)];
		const file = [
			...block(0x0a0d0d0a, [...u32(0x1a2b3c4d), 1, 0, 0, 0, ...Array(8).fill(255)]),
			...block(1, [...u16(1), 0, 0, ...u32(0)]),
			...block(1, [...u16(113), 0, 0, ...u32(0)]),
			...block(1, [...u16(105), 0, 0, ...u32(0)]),
			...block(6, [...u32(0), ...u32(0), ...u32(0), ...u32(frames[0].length), ...u32(frames[0].length), ...pad([...frames[0]])]),
			...block(6, [...u32(1), ...u32(0), ...u32(0), ...u32(cooked.length), ...u32(cooked.length), ...pad(cooked)]),
			...block(6, [...u32(2), ...u32(0), ...u32(0), ...u32(4), ...u32(4), 1, 2, 3, 4]),
		];
		const capture = readCaptureFile(Uint8Array.from(file))!;
		expect(capture).toMatchObject({ total: 3, unreadable: 1 });
		expect(hexOf(capture.packets[0])).toBe(hexOf(frames[0]));
		// The Linux cooked header is taken off, leaving a packet that starts at the IP header.
		expect(decodePacket(capture.packets[1]).path).toEqual(['IPv4', 'TCP']);
	});

	// 2026-12-09 05:04:27 UTC.
	const SECONDS = Date.UTC(2026, 11, 9, 5, 4, 27) / 1000;

	it('reads each packet’s time from pcap, in microseconds or nanoseconds', () => {
		for (const [magic, fraction, text] of [
			[0xa1b2c3d4, 123456, '2026-12-09 05:04:27.123456 UTC'],
			[0xa1b23c4d, 123456789, '2026-12-09 05:04:27.123456789 UTC'],
		] as const) {
			const file = [...u32(magic), 2, 0, 4, 0, ...u32(0), ...u32(0), ...u32(65535), ...u32(1)];
			file.push(...u32(SECONDS), ...u32(fraction), ...u32(frames[0].length), ...u32(frames[0].length), ...frames[0]);
			const capture = readCaptureFile(Uint8Array.from(file))!;
			expect(formatTime(capture.times[0]!)).toBe(text);
		}
	});

	it('reads pcapng times in the interface’s unit, microseconds by default', () => {
		const at = (units: bigint) => [...u32(Number(units >> 32n)), ...u32(Number(units & 0xffffffffn))];
		const packet = (iface: number, units: bigint) => block(6, [...u32(iface), ...at(units), ...u32(frames[0].length), ...u32(frames[0].length), ...pad([...frames[0]])]);
		const file = [
			...block(0x0a0d0d0a, [...u32(0x1a2b3c4d), 1, 0, 0, 0, ...Array(8).fill(255)]),
			...block(1, [...u16(1), 0, 0, ...u32(0)]),
			// if_tsresol 9: nanoseconds; then the end of the options.
			...block(1, [...u16(1), 0, 0, ...u32(0), ...u16(9), ...u16(1), 9, 0, 0, 0, 0, 0, 0, 0]),
			...block(3, [...u32(frames[0].length), ...pad([...frames[0]])]),
			...packet(0, BigInt(SECONDS) * 1_000_000n + 250_000n),
			...packet(1, BigInt(SECONDS) * 1_000_000_000n + 5n),
		];
		const capture = readCaptureFile(Uint8Array.from(file))!;
		expect(capture.times.map((t) => t && formatTime(t))).toEqual([undefined, '2026-12-09 05:04:27.250000 UTC', '2026-12-09 05:04:27.000000005 UTC']);
	});

	it('keeps the times through the hex dump and Save as pcap', () => {
		const times = [
			{ ns: BigInt(SECONDS) * 1_000_000_000n + 123_456_000n, digits: 6 },
			{ ns: BigInt(SECONDS + 1) * 1_000_000_000n, digits: 6 },
		];
		const text = toHexDump(frames.slice(0, 2), [], times);
		expect(text.split('\n')[0]).toBe(`Packet 1, ${frames[0].length} bytes, at 2026-12-09 05:04:27.123456 UTC`);
		const dump = parseHexDump(text);
		expect(dump.times).toEqual(times);
		expect(readCaptureFile(writePcap(dump.packets, 1, dump.times))!.times).toEqual(times);
		// Finer than microseconds: the file is written in nanoseconds.
		const fine = [{ ns: 5n, digits: 9 }];
		expect(readCaptureFile(writePcap([frames[0]], 1, fine))!.times).toEqual(fine);
		// A packet without a time: all a millisecond apart, as before.
		expect(readCaptureFile(writePcap(frames.slice(0, 2), 1, [times[0]]))!.times.map((t) => t!.ns)).toEqual([0n, 1_000_000n]);
		// The heading's time and its start are read together.
		const ip = parseHexDump(toHexDump([frames[0].subarray(14)], ['ip'], [times[0]]));
		expect([ip.starts[0], ip.times[0]]).toEqual(['ip', times[0]]);
	});

	it('writes times since the first packet and gaps between packets, never finer than captured', () => {
		expect(formatSince(12_345_678_000n, 6)).toBe('12.345678');
		expect(formatSince(0n, 6)).toBe('0.000000');
		expect(formatSince(5n, 9)).toBe('0.000000005');
		expect(formatSince(2_000_000_000n, 0)).toBe('2');
		expect(formatSince(-1_500_000_000n, 3)).toBe('-1.500');
		expect(formatGap(123_000n, 6)).toBe('0.123 ms');
		expect(formatGap(12_345_678n, 6)).toBe('12.346 ms');
		expect(formatGap(12_000_000n, 3)).toBe('12 ms');
		expect(formatGap(1_250_000_000n, 6)).toBe('1.250 s');
		expect(formatGap(1_250_000_000n, 0)).toBe('1 s');
	});

	it('leaves other files alone', () => {
		expect(readCaptureFile(new TextEncoder().encode(example))).toBeNull();
	});

	it('writes a hex dump that reads back the same', () => {
		expect(toHexDump(frames)).toBe(example.trim());
		expect(parseHexDump(toHexDump(frames)).packets.map(hexOf)).toEqual(frames.map(hexOf));
	});
});

describe('decoding packets', () => {
	const packets = parseHexDump(example).packets.map((bytes) => decodePacket(bytes));

	it('decodes a tagged TCP SYN', () => {
		const p = packets[0];
		expect(p.path).toEqual(['Ethernet', 'VLAN 110', 'IPv4', 'TCP']);
		expect(p.flow).toBe('10.10.110.25 → 10.20.30.40');
		expect(p.info).toBe('51514 → 443 [SYN] seq 2864434397 win 64240 len 0');
		expect(value(p, 'Ethernet', 'Destination')).toBe('00:00:0c:9f:f0:6e');
		expect(field(p, 'Ethernet', 'Destination')?.note).toBe('HSRP version 2 virtual MAC, group 110');
		expect(value(p, 'IPv4', 'Flags')).toBe('DF');
		expect(field(p, 'IPv4', 'Checksum')?.note).toBe('Correct');
		expect(value(p, 'TCP', 'Destination port')).toBe('443 (HTTPS)');
		expect(field(p, 'TCP', 'Checksum')?.note).toBe('Correct');
		expect(value(p, 'TCP', 'Option: MSS')).toBe('1460 bytes');
		expect(field(p, 'TCP', 'Option: window scale')?.note).toBe('Its window values are multiplied by 256');
		expect(p.issues).toEqual([]);
		// Every byte belongs to exactly one layer.
		expect(p.layers.map((l) => [l.start, l.end])).toEqual([[0, 14], [14, 18], [18, 38], [38, 70]]);
	});

	it('decodes an ICMP error and the packet it quotes', () => {
		const p = packets[1];
		expect(p.path).toEqual(['Ethernet', 'VLAN 110', 'IPv4', 'ICMP']);
		expect(p.flow).toBe('10.10.110.1 → 10.10.110.25');
		expect(p.info).toBe('Destination unreachable: fragmentation needed, but DF is set, MTU 1400, about 10.10.110.25 → 10.20.30.40');
		expect(value(p, 'IPv4', 'DSCP')).toBe('48 (CS6)');
		expect(value(p, 'ICMP', 'Next-hop MTU')).toBe('1400 bytes');
		expect(field(p, 'ICMP', 'Checksum')?.note).toBe('Correct');
		expect(value(p, 'Original IPv4', 'Total length')).toBe('1500 bytes');
		expect(value(p, 'Original TCP', 'Captured')).toBe('8 of 20 bytes');
		expect(p.issues).toHaveLength(1);
	});

	it('decodes the frame inside VXLAN', () => {
		const p = packets[2];
		expect(p.path).toEqual(['Ethernet', 'IPv4', 'UDP', 'VXLAN 10110', 'Ethernet', 'IPv4', 'ICMP']);
		expect(p.flow).toBe('10.10.110.25 → 10.10.120.80');
		expect(p.info).toBe('Echo request, id 1, seq 7');
		expect(field(p, 'UDP', 'Checksum')?.note).toBe('Not used');
		expect(p.issues).toEqual([]);
	});

	it('decodes a DNS reply', () => {
		const p = packets[3];
		expect(p.info).toBe('DNS response to A intranet.example.net: no such name (NXDOMAIN)');
		expect(field(p, 'UDP', 'Checksum')?.note).toBe('Correct');
		expect(field(p, 'DNS', 'Result')?.flag).toBe('warn');
	});

	it('works out that a dump starts at the IP header', () => {
		const p = decodePacket(parseHexDump(SYN).packets[0]);
		expect(p.path).toEqual(['IPv4', 'TCP']);
		expect(p.info).toBe('54952 → 80 [SYN] seq 1 win 29200 len 0');
		expect(value(p, 'TCP', 'Option: timestamps')).toBe('1, echo 0');
	});

	it('reports a wrong checksum and what it should be', () => {
		const bytes = parseHexDump(SYN).packets[0];
		bytes[8] = 63;
		const p = decodePacket(bytes, 'ip');
		expect(field(p, 'IPv4', 'Checksum')).toMatchObject({ value: '0x9d22', note: 'Wrong: should be 0x9e22', flag: 'warn' });
		expect(p.issues[0].text).toMatch(/header checksum is wrong/);
	});

	it('says when the capture stops short', () => {
		const p = decodePacket(parseHexDump(example).packets[0].subarray(0, 50));
		expect(p.issues.map((i) => i.text).join(' ')).toMatch(/52 bytes long but only 32 of them/);
		expect(p.layers.at(-1)?.fields[0].value).toBe('12 of 20 bytes');
	});

	it('marks padding after the IP packet as a trailer', () => {
		// An ARP request padded to the 60-byte minimum.
		const arp = `ffffffffffff 005056a81b2c 0806 0001 0800 06 04 0001 005056a81b2c 0a0a6e19 000000000000 0a0a6e01 ${'00'.repeat(18)}`;
		const p = decodePacket(parseHexDump(arp).packets[0]);
		expect(p.info).toBe('ARP: who has 10.10.110.1? Tell 10.10.110.25');
		expect(p.layers.at(-1)).toMatchObject({ name: 'Trailer', start: 42, end: 60 });
	});

	it('decodes IPv6 neighbor discovery', () => {
		const ns =
			'3333ff000001 005056a81b2c 86dd 6000000000203aff fe80000000000000025056fffea81b2c ff0200000000000000000001ff000001 8700 0000 00000000 20010db8000000000000000000000001 0101 005056a81b2c';
		const p = decodePacket(parseHexDump(ns).packets[0]);
		expect(p.path).toEqual(['Ethernet', 'IPv6', 'ICMPv6']);
		expect(p.info).toBe('Neighbor solicitation: who has 2001:db8::1?');
		expect(value(p, 'ICMPv6', 'Source link-layer address')).toBe('00:50:56:a8:1b:2c');
		expect(field(p, 'ICMPv6', 'Checksum')?.flag).toBe('warn');
	});

	it('shows an all-ones lifetime as infinite, in an RA prefix and a DHCP lease', () => {
		const prefix = (valid: string) => `0304 40c0 ${valid} ffffffff 00000000 20010db8000000010000000000000000`;
		const ra = (valid: string) =>
			`333300000001 005056a81b2c 86dd 6000000000303aff fe80000000000000025056fffea81b2c ff020000000000000000000000000001 8600 0000 40 00 0708 00000000 00000000 ${prefix(valid)}`;
		expect(field(decodePacket(parseHexDump(ra('ffffffff')).packets[0]), 'ICMPv6', 'Prefix')?.note).toBe('on-link, used for SLAAC, valid infinite');
		expect(field(decodePacket(parseHexDump(ra('00278d00')).packets[0]), 'ICMPv6', 'Prefix')?.note).toBe('on-link, used for SLAAC, valid 30d 0h 0m');

		const dhcp = (lease: string) => {
			const bootp = `02010600 00000001 0000 0000 00000000 0a000064 0a000001 00000000 005056a81b2c${'00'.repeat(10)}${'00'.repeat(192)} 63825363 350105 3304${lease} ff`.replace(/\s/g, '');
			const udp = `0043 0044 ${(8 + bootp.length / 2).toString(16).padStart(4, '0')} 0000 ${bootp}`.replace(/\s/g, '');
			return parseHexDump(`4500${(20 + udp.length / 2).toString(16).padStart(4, '0')}00004000401100000a0000010a000064${udp}`).packets[0];
		};
		const lease = (hex: string) => decodePacket(dhcp(hex), 'ip').layers.flatMap((l) => l.fields).find((f) => f.name === 'Lease time')?.value;
		expect(lease('ffffffff')).toBe('infinite');
		expect(lease('00015180')).toBe('1d 0h 0m');
	});

	it('decodes a spanning tree BPDU in an 802.3 frame', () => {
		const bpdu = `0180c2000000 001b54c23a41 0027 424203 0000 02 02 3c 800a001b54c23a00 00000004 800a001b54c23a41 8001 0100 1400 0200 0f00 ${'00'.repeat(8)}`;
		const p = decodePacket(parseHexDump(bpdu).packets[0]);
		expect(p.path).toEqual(['Ethernet', 'RSTP']);
		expect(value(p, 'Spanning tree', 'Root bridge')).toBe('32778 / 00:1b:54:c2:3a:00');
		expect(field(p, 'Spanning tree', 'Flags')?.note).toBe('designated port, learning, forwarding');
		expect(value(p, 'Spanning tree', 'Hello time')).toBe('2 s');
	});

	it('reads the server name from a TLS client hello', () => {
		const name = hexOf(new TextEncoder().encode('example.com'));
		const hello = `0303${'00'.repeat(32)}00 0002 1301 0100 0014 0000 0010 000e 00 000b ${name}`.replace(/\s/g, '');
		const record = `16 0301 ${(hello.length / 2 + 4).toString(16).padStart(4, '0')} 01 ${(hello.length / 2).toString(16).padStart(6, '0')} ${hello}`.replace(/\s/g, '');
		const tcp = `c93a01bb 00000001 00000001 5018 0200 0000 0000 ${record}`.replace(/\s/g, '');
		const ip = `4500${(20 + tcp.length / 2).toString(16).padStart(4, '0')}000040004006 0000 0a0a6e19 0a141e28 ${tcp}`;
		const p = decodePacket(parseHexDump(ip).packets[0], 'ip');
		expect(p.path).toEqual(['IPv4', 'TCP', 'TLS']);
		expect(value(p, 'TLS', 'Server name')).toBe('example.com');
	});
});

describe('fixes', () => {
	const inner = '005056a81b2c 001b54c23a41 0806 0001 0800 06 04 0001 005056a81b2c 0a0a6e19 000000000000 0a0a6e01'.replace(/\s/g, '');
	const inGre = (gre: string) => {
		const body = `${gre}${inner}`.replace(/\s/g, '');
		return decodePacket(bytesOf(`4500${(20 + body.length / 2).toString(16).padStart(4, '0')}00000000ff2f0000c6336401c6336402${body}`), 'ip');
	};

	it('reads ERSPAN without a sequence number as type I, which has no header', () => {
		const p = inGre('0000 88be');
		expect(p.layers.map((l) => l.name)).toEqual(['IPv4', 'GRE', 'Ethernet', 'ARP']);
		expect(p.path).toEqual(['IPv4', 'GRE', 'ERSPAN', 'Ethernet', 'ARP']);
		expect(inGre('1000 88be 00000001 1014000a00000003').layers.map((l) => l.name)).toEqual(['IPv4', 'GRE', 'ERSPAN type II', 'Ethernet', 'ARP']);
	});

	it('does not check a checksum while a routing header has segments left', () => {
		// To 2001:db8::2 by way of 2001:db8::3; the UDP checksum is over 2001:db8::2.
		const at = (left: string, dst: string) =>
			decodePacket(bytesOf(`6000000000222b40 20010db8000000000000000000000001 ${dst} 1102 04 ${left} 00000000 20010db8000000000000000000000002 1f90 1f91 000a ${check} 6869`), 'ip');
		const sum = bytesOf('20010db8000000000000000000000001 20010db8000000000000000000000002 000a 0011 1f90 1f91 000a 6869').reduce((total, byte, i) => total + (i % 2 ? byte : byte << 8), 0);
		const check = (~((sum & 0xffff) + (sum >> 16)) & 0xffff).toString(16).padStart(4, '0');
		const waypoint = at('01', '20010db8000000000000000000000003');
		expect(field(waypoint, 'UDP', 'Checksum')?.flag).toBeUndefined();
		expect(waypoint.issues).toEqual([]);
		expect(field(at('00', '20010db8000000000000000000000002'), 'UDP', 'Checksum')?.note).toBe('Correct');
	});

	const bytesOf = (text: string) => Uint8Array.from((text.replace(/\s/g, '').match(/../g) ?? []).map((pair) => parseInt(pair, 16)));
	// Fills in a correct IPv4 header checksum.
	const withChecksum = (header: string) => {
		const b = bytesOf(header);
		let sum = 0;
		for (let i = 0; i < 20; i += 2) sum += (b[i] << 8) | b[i + 1];
		while (sum > 0xffff) sum = (sum & 0xffff) + (sum >> 16);
		const check = ~sum & 0xffff;
		b[10] = check >> 8;
		b[11] = check & 255;
		return hexOf(b);
	};

	it('warns when either LACP side is defaulted', () => {
		const side = (state: string) => `01 14 8000 001b54c23a41 0001 8000 0001 ${state} 000000`;
		const lacp = (actor: string, partner: string) =>
			`0180c2000002 001b54c23a41 8809 01 01 ${side(actor)} ${side(partner)} 03 10 ${'00'.repeat(14)} ${'00'.repeat(52)}`;
		const warned = (p: Packet) => p.issues.some((i) => /defaulted/.test(i.text));
		expect(warned(decodePacket(bytesOf(lacp('3d', '47'))))).toBe(true);
		expect(warned(decodePacket(bytesOf(lacp('47', '3d'))))).toBe(true);
		expect(warned(decodePacket(bytesOf(lacp('3d', '3d'))))).toBe(false);
	});

	it('decodes an IPv6 packet whose payload length is zero', () => {
		const p = decodePacket(bytesOf(`000000000001 000000000002 86dd 60000000 0000 11 40 ${'20010db8000000000000000000000001'} ${'20010db8000000000000000000000002'} 1f90 0035 000c 0000 01020304`));
		expect(p.path).toEqual(['Ethernet', 'IPv6', 'UDP']);
		expect(p.layers.some((l) => l.name === 'Trailer')).toBe(false);
	});

	it('does not blame the outer packet for a stale checksum in a quoted one', () => {
		const quoted = '4500001c abcd 0000 01 11 ffff 0a0a6e19 08080808 d6a80035 00080000';
		const icmp = `0b00 0000 00000000 ${quoted}`;
		const outer = withChecksum(`4500${(20 + bytesOf(icmp).length).toString(16).padStart(4, '0')} 0000 0000 40 01 0000 0a0a6e01 0a0a6e19`);
		const p = decodePacket(bytesOf(outer + icmp.replace(/\s/g, '')), 'ip');
		expect(p.issues.some((i) => /router would drop/.test(i.text))).toBe(false);
		expect(field(p, 'Original IPv4', 'Checksum')?.note).toMatch(/quoted/);
	});

	it('keeps the EtherType of a Linux cooked capture, through the hex dump and back', () => {
		const arp = '0001 0800 06 04 0001 005056a81b2c 0a0a6e19 000000000000 0a0a6e01';
		const sll = [...bytesOf(`0000 0001 0006 005056a81b2c0000 0806`), ...bytesOf(arp)];
		const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
		const file = Uint8Array.from([...u32(0xa1b2c3d4), 2, 0, 4, 0, ...u32(0), ...u32(0), ...u32(65535), ...u32(113), ...u32(0), ...u32(0), ...u32(sll.length), ...u32(sll.length), ...sll]);
		const capture = readCaptureFile(file)!;
		expect(capture.starts).toEqual([0x0806]);
		const dump = parseHexDump(toHexDump(capture.packets, capture.starts));
		expect(dump.starts).toEqual([0x0806]);
		expect(decodePacket(dump.packets[0], dump.starts[0]).info).toBe('ARP: who has 10.10.110.1? Tell 10.10.110.25');
	});

	it('reads a long dump quickly', () => {
		const frames = Array.from({ length: 200 }, () => new Uint8Array(1500).fill(0x45));
		const started = performance.now();
		expect(parseHexDump(toHexDump(frames)).packets).toHaveLength(200);
		expect(performance.now() - started).toBeLessThan(2000);
	});
});
