// Gives every address in a configuration another one, so that the configuration still reads the
// same: two addresses in one subnet stay in one subnet, a prefix still holds the addresses it held,
// and a network address stays a network address. Each bit of the network part is kept or flipped, by
// a random choice made once for the bits before it, so any two addresses share as many leading bits
// afterwards as they did before (the idea of Crypto-PAn, with a coin in place of a cipher: nothing
// in the output can be turned back without the coins, which stay in the page's memory).
//
// Public IPv4 addresses move to 240.0.0.0/4, which nobody uses, and public IPv6 to 3fff::/20, set
// aside for documentation (RFC 9637), so a replaced address never points at someone else's network
// and can be told from a real one at a glance. Private addresses stay in their private block. The
// last octet, and a short IPv6 interface ID such as ::1, are kept: .1 still looks like a gateway.
import { formatAddress, parseAddress } from '../ip';

type Family = 4 | 6;

export type Coin = () => 0 | 1;
export const randomCoin: Coin = () => (crypto.getRandomValues(new Uint8Array(1))[0] & 1) as 0 | 1;

const block = (text: string, prefix: number, family: Family) => ({ value: parseAddress(text)!.value, prefix, family });
const inside = (value: bigint, family: Family, b: ReturnType<typeof block>) => {
	const shift = BigInt((family === 4 ? 32 : 128) - b.prefix);
	return family === b.family && value >> shift === b.value >> shift;
};

// Addresses that say nothing about a network, or mean something fixed.
const KEPT = [
	block('0.0.0.0', 8, 4),
	block('127.0.0.0', 8, 4),
	block('169.254.0.0', 16, 4),
	block('192.0.0.0', 24, 4),
	block('192.0.2.0', 24, 4),
	block('192.88.99.0', 24, 4),
	block('198.18.0.0', 15, 4),
	block('198.51.100.0', 24, 4),
	block('203.0.113.0', 24, 4),
	block('224.0.0.0', 3, 4),
	block('::', 127, 6),
	block('ff00::', 8, 6),
	block('2001:db8::', 32, 6),
];
// Private blocks: an address keeps the block's own bits.
const PRIVATE = [block('10.0.0.0', 8, 4), block('100.64.0.0', 10, 4), block('172.16.0.0', 12, 4), block('192.168.0.0', 16, 4), block('fc00::', 7, 6), block('fe80::', 64, 6), block('::', 48, 6)];
// Prefixes in front of an IPv4 address, which gets the replacement it has elsewhere: ::ffff:0:0/96 and
// 64:ff9b::/96 (NAT64).
const HOLDS_IPV4 = [block('::ffff:0:0', 96, 6), block('64:ff9b::', 96, 6)];
const GLOBAL6 = block('2000::', 3, 6);

// The twelve bits of 3fff::/20 before a /32 say which block an address was in: eight for its /28 and the
// next four its own, so that a /29 still holds its addresses, or all twelve for its /32 when a
// configuration holds addresses from more /28 blocks than that leaves room for.
const slots6 = (lead: number) => 2 ** (lead - 20) - 1;
// Blocks this short belong to a registry or to everybody, and name no owner.
const REGISTRY6 = 16;
// 240 to 254: 255 starts a mask.
const FIRST_SLOT = 240n;
const SLOTS = 15;

// A mask or a wildcard, as its prefix length; null for anything else.
export function maskLength(text: string): number | null {
	if (!/^\d+\.\d+\.\d+\.\d+$/.test(text)) return null;
	let length = lengths.get(text);
	if (length === undefined) {
		if (lengths.size > 50_000) lengths.clear();
		lengths.set(text, (length = readMask(text)));
	}
	return length;
}

// The masks read so far: the same few stand on most lines.
const lengths = new Map<string, number | null>();

function readMask(text: string): number | null {
	const parsed = parseAddress(text);
	if (!parsed) return null;
	const bits = parsed.value.toString(2).padStart(32, '0');
	if (/^1*0*$/.test(bits)) return bits.lastIndexOf('1') + 1;
	return /^0*1*$/.test(bits) ? bits.indexOf('1') : null;
}

// Whether an address on its own is a mask or a wildcard. 0.0.0.0 to 0.255.255.255 are kept anyway.
export const isMask = (text: string) => {
	return (/^(255|254|252|248|240|224|192|128)\./.test(text) || /^\d+\.255\.255\.255$/.test(text)) && maskLength(text) !== null;
};

export class AddressMap {
	private coins = new Map<string, 0 | 1>();
	private slots4 = new Map<bigint, bigint>();
	private slots6 = new Map<bigint, bigint>();
	// How many leading bits of a public IPv4 address its new first bits stand for: 8, unless a
	// configuration holds addresses from more /8 blocks than there are free ones.
	private lead = 8;
	private lead6 = 28;
	// Replacements already worked out, as a configuration names most addresses more than once.
	private known = new Map<string, string>();

	constructor(private coin: Coin = randomCoin) {}

	// Reads the addresses to come, to choose how public blocks are laid out. short4 is true when so
	// many blocks are in use that prefixes shorter than /16 no longer hold what they held, and short6
	// when IPv6 prefixes shorter than /32 do not.
	prepare(addresses: Iterable<string>): { short4: boolean; short6: boolean } {
		const blocks = new Map([8, 16, 24].map((lead) => [lead, new Set<bigint>()]));
		const blocks6 = new Set<bigint>();
		for (const text of addresses) {
			const parsed = parseAddress(text);
			if (!parsed || this.home(parsed.value, parsed.family) !== null) continue;
			if (parsed.family === 6) blocks6.add(parsed.value >> 100n);
			else for (const [lead, seen] of blocks) seen.add(parsed.value >> BigInt(32 - lead));
		}
		const lead = [8, 16].find((l) => blocks.get(l)!.size <= SLOTS * 2 ** (l - 8)) ?? 24;
		if (lead !== this.lead || blocks.get(lead)!.size + this.slots4.size > SLOTS * 2 ** (lead - 8)) this.slots4.clear();
		this.lead = lead;
		const lead6 = blocks6.size <= slots6(28) ? 28 : 32;
		if (lead6 !== this.lead6 || blocks6.size + this.slots6.size > slots6(lead6)) this.slots6.clear();
		this.lead6 = lead6;
		// The blocks may be laid out in another way now.
		this.known.clear();
		return { short4: lead > 8, short6: lead6 > 28 };
	}

	// Whether a public IPv6 prefix is too short to hold afterwards what it held.
	losesCover(address: string, length: number, short6: boolean): boolean {
		const parsed = parseAddress(address);
		return parsed?.family === 6 && length > REGISTRY6 && length < (short6 ? 32 : 28) && this.home(parsed.value, 6) === null && inside(parsed.value, 6, GLOBAL6);
	}

	// The bits an address keeps: all of them, its private block's, or null for a public one.
	private home(value: bigint, family: Family): number | null {
		if (KEPT.some((b) => inside(value, family, b))) return family === 4 ? 32 : 128;
		return PRIVATE.find((b) => inside(value, family, b))?.prefix ?? null;
	}

	private flip(value: bigint, family: Family, from: number, to: number, force = false): bigint {
		const bits = family === 4 ? 32 : 128;
		let out = value;
		for (let depth = from; depth < to; depth++) {
			const key = `${family}/${depth}/${value >> BigInt(bits - depth)}`;
			// The first bit of a private block's own part always changes, so none comes out as it was.
			if (!this.coins.has(key)) this.coins.set(key, force && depth === from ? 1 : this.coin());
			if (this.coins.get(key)) out ^= 1n << BigInt(bits - 1 - depth);
		}
		return out;
	}

	private slot(slots: Map<bigint, bigint>, block: bigint): bigint {
		if (!slots.has(block)) slots.set(block, BigInt(slots.size));
		return slots.get(block)!;
	}

	private map4(value: bigint): bigint {
		const home = this.home(value, 4);
		if (home !== null) return home >= 24 ? value : this.flip(value, 4, home, 24, true);
		const rest = BigInt(32 - this.lead);
		const slot = this.slot(this.slots4, value >> rest) + (FIRST_SLOT << BigInt(this.lead - 8));
		return (slot << rest) | (this.flip(value, 4, this.lead, 24) & ((1n << rest) - 1n));
	}

	private map6(value: bigint): bigint {
		if (HOLDS_IPV4.some((b) => inside(value, 6, b))) {
			const inner = value & 0xffffffffn;
			return inner ? (value ^ inner) | this.map4(inner) : value;
		}
		let home = this.home(value, 6);
		if (home === 128) return value;
		let out = value;
		if (home === null && inside(value, 6, GLOBAL6)) {
			const rest = BigInt(128 - this.lead6);
			const slot = (this.slot(this.slots6, value >> rest) % BigInt(slots6(this.lead6))) + 1n;
			out = (((0x3fffn << BigInt(this.lead6 - 16)) | slot) << rest) | (value & ((1n << rest) - 1n));
			home = this.lead6;
		}
		const start = home ?? 3;
		// fc00::/7: the bit that tells fc from fd stays too.
		const from = start === 7 ? 8 : start;
		if (from < 64) out ^= value ^ this.flip(value, 6, from, 64, start === 7);
		// A long interface ID may be a MAC address or hold an IPv4 one.
		if ((value & ((1n << 64n) - 1n)) >> 16n) out ^= value ^ this.flip(value, 6, 64, 120, true);
		return out;
	}

	// The replacement for an address, or for the network it is when `length` is given and it has no
	// bits past it.
	map(text: string, length?: number): string {
		const key = `${text}/${length}`;
		let to = this.known.get(key);
		if (to === undefined) this.known.set(key, (to = this.replacement(text, length)));
		return to;
	}

	private replacement(text: string, length?: number): string {
		const parsed = parseAddress(text);
		if (!parsed) return text;
		const { family, value } = parsed;
		const bits = family === 4 ? 32 : 128;
		// 10.0.0.0 with no mask is the network of its class.
		if (length === undefined && family === 4) {
			const classful = value >> 24n < 128n ? 8 : value >> 24n < 192n ? 16 : 24;
			if (!(value & ((1n << BigInt(32 - classful)) - 1n))) length = classful;
		}
		// A prefix shorter than a block of public addresses covers more than one network.
		const mapped = family === 4 ? this.map4(value) : this.map6(value);
		const host = (1n << BigInt(bits - Math.min(length ?? bits, bits))) - 1n;
		if (!(value & host) && length !== undefined && length <= (family === 4 ? 7 : REGISTRY6) && this.home(value, family) === null) return text;
		const out = value & host ? mapped : mapped & ~host;
		return out === value ? text : formatAddress(out, family);
	}
}
