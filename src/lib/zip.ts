// A minimal ZIP writer: files are stored without compression, which every unzip tool reads and
// which keeps this to a CRC and some headers. Used to download several rendered configs at once.

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

export function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

// MS-DOS date and time, as ZIP stores them: two-second steps, years from 1980.
function dosTime(date: Date): [time: number, day: number] {
	const year = Math.max(date.getFullYear(), 1980);
	return [
		(date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
		((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	];
}

export interface ZipEntry {
	name: string;
	data: string | Uint8Array;
}

export function zip(entries: ZipEntry[], date = new Date()): Uint8Array<ArrayBuffer> {
	const encoder = new TextEncoder();
	const [time, day] = dosTime(date);
	const local: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;

	for (const entry of entries) {
		const name = encoder.encode(entry.name);
		const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
		const crc = crc32(data);

		// Version 2.0, bit 11 set: the name is UTF-8. Method 0: stored.
		const head = new DataView(new ArrayBuffer(30));
		head.setUint32(0, 0x04034b50, true);
		head.setUint16(4, 20, true);
		head.setUint16(6, 0x0800, true);
		head.setUint16(8, 0, true);
		head.setUint16(10, time, true);
		head.setUint16(12, day, true);
		head.setUint32(14, crc, true);
		head.setUint32(18, data.length, true);
		head.setUint32(22, data.length, true);
		head.setUint16(26, name.length, true);
		head.setUint16(28, 0, true);
		local.push(new Uint8Array(head.buffer), name, data);

		const dir = new DataView(new ArrayBuffer(46));
		dir.setUint32(0, 0x02014b50, true);
		dir.setUint16(4, 20, true);
		dir.setUint16(6, 20, true);
		dir.setUint16(8, 0x0800, true);
		dir.setUint16(10, 0, true);
		dir.setUint16(12, time, true);
		dir.setUint16(14, day, true);
		dir.setUint32(16, crc, true);
		dir.setUint32(20, data.length, true);
		dir.setUint32(24, data.length, true);
		dir.setUint16(28, name.length, true);
		dir.setUint32(42, offset, true);
		central.push(new Uint8Array(dir.buffer), name);

		offset += 30 + name.length + data.length;
	}

	const centralSize = central.reduce((n, part) => n + part.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, entries.length, true);
	end.setUint16(10, entries.length, true);
	end.setUint32(12, centralSize, true);
	end.setUint32(16, offset, true);

	const parts = [...local, ...central, new Uint8Array(end.buffer)];
	const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

// A file name that is safe on Windows, macOS and Linux: "core-sw1/2" becomes "core-sw1_2".
export function safeFileName(name: string): string {
	const cleaned = name
		.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
		.replace(/^[.\s]+|[.\s]+$/g, '')
		.slice(0, 120);
	return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) || !cleaned ? `_${cleaned}` : cleaned;
}
