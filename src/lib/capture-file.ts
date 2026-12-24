// Reads pcap and pcapng files, and writes pcap, for the packet decoder.

import type { Begin } from './packet';
import type { Time } from './packet-time';

export interface Capture {
	// The first packets in the file, with the link header the capture adds taken off.
	packets: Uint8Array[];
	// Where each of those starts, from the file's link type.
	starts: Begin[];
	// When each was captured; a pcapng simple packet block has no time.
	times: (Time | undefined)[];
	// How many packets the file holds.
	total: number;
	// Packets left out because their link type is not Ethernet or IP, such as Wi-Fi.
	unreadable: number;
}

// Strips the link header a capture adds, and says where the packet then starts. A Linux
// "cooked" capture (from the "any" interface) gives the EtherType, which may be ARP or
// anything else, not only IP.
function fromLink(type: number, data: Uint8Array): { bytes: Uint8Array; start: Begin } | null {
	const etherType = (at: number) => {
		const value = data.length >= at + 2 ? (data[at] << 8) | data[at + 1] : 0;
		return value >= 0x600 ? value : 'auto';
	};
	if (type === 1) return { bytes: data, start: 'ethernet' };
	// Raw IP.
	if (type === 12 || type === 101 || type === 228 || type === 229) return { bytes: data, start: 'ip' };
	// Loopback.
	if (type === 0 || type === 108) return { bytes: data.subarray(4), start: 'ip' };
	if (type === 113) return { bytes: data.subarray(16), start: etherType(14) };
	if (type === 276) return { bytes: data.subarray(20), start: etherType(0) };
	return null;
}

// Reads a pcap or pcapng file. Returns null if the bytes are neither.
export function readCaptureFile(file: Uint8Array, limit = Infinity): Capture | null {
	const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
	if (file.length < 24) return null;
	const out: Capture = { packets: [], starts: [], times: [], total: 0, unreadable: 0 };
	const add = (type: number, start: number, length: number, time?: Time) => {
		if (length < 0 || start + length > file.length) return false;
		const packet = fromLink(type, file.subarray(start, start + length));
		out.total++;
		if (!packet) out.unreadable++;
		else if (packet.bytes.length && out.packets.length < limit) {
			out.packets.push(packet.bytes);
			out.starts.push(packet.start);
			out.times.push(time);
		}
		return true;
	};

	const magic = view.getUint32(0, false);
	// pcap: a 24-byte file header, then a 16-byte header before each packet.
	if ([0xa1b2c3d4, 0xd4c3b2a1, 0xa1b23c4d, 0x4d3cb2a1].includes(magic)) {
		const little = magic === 0xd4c3b2a1 || magic === 0x4d3cb2a1;
		// The second word of each time is in nanoseconds for the 0xa1b23c4d magic, else microseconds.
		const nano = magic === 0xa1b23c4d || magic === 0x4d3cb2a1;
		const type = view.getUint32(20, little) & 0xffff;
		for (let p = 24; p + 16 <= file.length; ) {
			const length = view.getUint32(p + 8, little);
			const ns = BigInt(view.getUint32(p, little)) * 1_000_000_000n + BigInt(view.getUint32(p + 4, little)) * (nano ? 1n : 1000n);
			if (!add(type, p + 16, length, { ns, digits: nano ? 9 : 6 })) break;
			p += 16 + length;
		}
		return out;
	}

	// pcapng: a chain of blocks, each with its type and length.
	if (magic !== 0x0a0d0d0a) return null;
	let little = true;
	// Each interface's link type, and its time unit: 10^-6 s unless its if_tsresol option says
	// otherwise, plus its if_tsoffset in seconds (pcapng, section 4.2).
	let links: { type: number; resolution: number; binary: boolean; offset: bigint }[] = [];
	const timeAt = (link: (typeof links)[number] | undefined, p: number): Time | undefined => {
		if (!link) return undefined;
		const units = (BigInt(view.getUint32(p, little)) << 32n) | BigInt(view.getUint32(p + 4, little));
		const ns = link.binary
			? (units * 1_000_000_000n) / (1n << BigInt(link.resolution))
			: link.resolution <= 9
				? units * 10n ** BigInt(9 - link.resolution)
				: units / 10n ** BigInt(link.resolution - 9);
		return { ns: ns + link.offset * 1_000_000_000n, digits: link.binary ? 9 : Math.min(link.resolution, 9) };
	};
	for (let p = 0; p + 12 <= file.length; ) {
		const type = view.getUint32(p, little);
		if (type === 0x0a0d0d0a) {
			// A section header says which way round the numbers are, and starts a new list of interfaces.
			little = view.getUint32(p + 8, true) === 0x1a2b3c4d;
			links = [];
		}
		const size = view.getUint32(p + 4, little);
		if (size < 12 || p + size > file.length) break;
		if (type === 1) links.push(interfaceOf(view, p, size, little));
		else if (type === 6 && size >= 32) {
			const link = links[view.getUint32(p + 8, little)];
			add(link?.type ?? -1, p + 28, Math.min(view.getUint32(p + 20, little), size - 32), timeAt(link, p + 12));
		} else if (type === 3 && size >= 16) add(links[0]?.type ?? -1, p + 12, Math.min(view.getUint32(p + 8, little), size - 16));
		p += size + ((4 - (size % 4)) % 4);
	}
	return out;
}

// A pcapng interface description block: its link type, then options from byte 16, each a code,
// a length and a value padded to 4 bytes, ended by code 0. Code 9 is if_tsresol (one byte: the
// low bits are a power of ten, or of two when the top bit is set), code 14 if_tsoffset.
function interfaceOf(view: DataView, p: number, size: number, little: boolean) {
	const link = { type: view.getUint16(p + 8, little), resolution: 6, binary: false, offset: 0n };
	for (let q = p + 16; q + 4 <= p + size - 4; ) {
		const code = view.getUint16(q, little);
		const length = view.getUint16(q + 2, little);
		if (code === 0 || q + 4 + length > p + size - 4) break;
		if (code === 9 && length >= 1) {
			const value = view.getUint8(q + 4);
			link.binary = !!(value & 0x80);
			link.resolution = value & 0x7f;
		}
		if (code === 14 && length >= 8) link.offset = view.getBigInt64(q + 4, little);
		q += 4 + length + ((4 - (length % 4)) % 4);
	}
	return link;
}

// A pcap file of these packets, for Wireshark: link type 1 when they start at the Ethernet
// header, 101 (raw IP) when at the IP header. A hex dump has no times, so the packets are a
// millisecond apart from the start of 1970, which Wireshark shows as such.
// With a time for every packet, the file keeps them, in nanoseconds when any was finer than
// microseconds; otherwise the packets are a millisecond apart, as before.
export function writePcap(packets: Uint8Array[], linkType: 1 | 101, times: (Time | undefined)[] = []): Uint8Array<ArrayBuffer> {
	const timed = packets.length > 0 && packets.every((_, i) => times[i]);
	const nano = timed && times.some((t) => t!.digits > 6);
	const size = 24 + packets.reduce((n, p) => n + 16 + p.length, 0);
	const file = new Uint8Array(size);
	const view = new DataView(file.buffer);
	view.setUint32(0, nano ? 0xa1b23c4d : 0xa1b2c3d4, true);
	view.setUint16(4, 2, true);
	view.setUint16(6, 4, true);
	view.setUint32(16, 262144, true);
	view.setUint32(20, linkType, true);
	let p = 24;
	packets.forEach((packet, i) => {
		const ns = timed ? times[i]!.ns : BigInt(i) * 1_000_000n;
		view.setUint32(p, Number(ns / 1_000_000_000n), true);
		view.setUint32(p + 4, Number(nano ? ns % 1_000_000_000n : (ns % 1_000_000_000n) / 1000n), true);
		view.setUint32(p + 8, packet.length, true);
		view.setUint32(p + 12, packet.length, true);
		file.set(packet, p + 16);
		p += 16 + packet.length;
	});
	return file;
}
