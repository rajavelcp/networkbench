// MAC address parsing, formatting and decoding for the MAC lookup. Addresses are held as 12
// uppercase hex digits.

import { formatAddress } from './ip';

export type MacStyle = 'colon' | 'hyphen' | 'dot' | 'bare';

// The usual ways a MAC is written: aa:bb:cc:dd:ee:ff, aa-bb-cc-dd-ee-ff, aabb.ccdd.eeff and
// aabbccddeeff. A full stop after one may end a sentence. Used to pick addresses out of pasted command output.
const MAC_PATTERN =
	/(?<![0-9a-f:.-])(?:[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{12})(?![0-9a-f:-]|\.[0-9a-f])/gi;

export function findMacs(text: string): string[] {
	return [...text.matchAll(MAC_PATTERN)].map((m) => m[0].replace(/[:.-]/g, '').toUpperCase());
}

export function formatMac(hex: string, style: MacStyle, upper = false): string {
	const h = upper ? hex : hex.toLowerCase();
	if (style === 'bare') return h;
	if (style === 'dot') return h.match(/.{4}/g)!.join('.');
	return h.match(/.{2}/g)!.join(style === 'colon' ? ':' : '-');
}

const firstOctet = (hex: string) => parseInt(hex.slice(0, 2), 16);
export const isMulticast = (hex: string) => (firstOctet(hex) & 1) === 1;
export const isLocal = (hex: string) => (firstOctet(hex) & 2) === 2;

// The IPv6 link-local address an interface with this MAC gets from modified EUI-64: flip the
// universal/local bit and put ff:fe in the middle (RFC 4291).
export function linkLocal(hex: string): string {
	const flipped = (firstOctet(hex) ^ 2).toString(16).padStart(2, '0') + hex.slice(2);
	const id = BigInt(`0x${flipped.slice(0, 6)}fffe${flipped.slice(6)}`);
	return formatAddress((0xfe80n << 112n) | id, 6);
}

// Addresses with a fixed meaning: protocol multicast groups and the virtual MACs that
// first-hop redundancy protocols use. Returns a description, or null.
export function special(hex: string): string | null {
	const tail = (from: number) => parseInt(hex.slice(from), 16);
	if (hex === 'FFFFFFFFFFFF') return 'Broadcast';
	if (hex === '000000000000') return 'All zeros: unset or invalid';
	if (hex.startsWith('01005E') && tail(6) <= 0x7fffff) {
		const low = tail(6);
		return `IPv4 multicast. Maps to 224.${low >> 16}.${(low >> 8) & 255}.${low & 255} and the 31 other groups that share its low 23 bits`;
	}
	if (hex.startsWith('3333FF')) return `IPv6 solicited-node multicast for addresses ending in ${hex.slice(6, 8).toLowerCase()}:${hex.slice(8).toLowerCase()} (ff02::1:ff${hex.slice(6, 8).toLowerCase()}:${hex.slice(8).toLowerCase()})`;
	if (hex === '333300000001') return 'IPv6 all-nodes multicast (ff02::1)';
	if (hex === '333300000002') return 'IPv6 all-routers multicast (ff02::2)';
	if (hex.startsWith('3333')) return `IPv6 multicast for groups ending in ${hex.slice(4, 8).toLowerCase()}:${hex.slice(8).toLowerCase()}`;
	if (hex.startsWith('00005E0001')) return `VRRP virtual router (IPv4), VRID ${tail(10)}`;
	if (hex.startsWith('00005E0002')) return `VRRP virtual router (IPv6), VRID ${tail(10)}`;
	if (hex.startsWith('00000C07AC')) return `HSRP version 1 virtual MAC, group ${tail(10)}`;
	if (hex.startsWith('00000C9FF')) return `HSRP version 2 virtual MAC, group ${tail(9)}`;
	if (hex === '01000CCCCCCC') return 'Cisco protocols: CDP, VTP, DTP, PAgP and UDLD';
	if (hex === '01000CCCCCCD') return 'Cisco PVST+ BPDUs';
	if (hex === '011B19000000') return 'PTP (IEEE 1588) over Ethernet';
	const bridge: Record<string, string> = {
		'0180C2000000': 'Spanning tree BPDUs (STP, RSTP, MSTP)',
		'0180C2000001': 'Ethernet flow control (PAUSE frames)',
		'0180C2000002': 'Slow protocols: LACP and Ethernet OAM',
		'0180C2000003': '802.1X (EAPOL), and LLDP to the nearest non-TPMR bridge',
		'0180C200000E': 'LLDP to the nearest bridge, and PTP peer delay',
	};
	if (bridge[hex]) return bridge[hex];
	if (/^0180C200000[0-9A-F]$/.test(hex)) return 'IEEE 802.1 reserved link-local group: bridges do not forward it';
	return null;
}

// The vendor list from /data/oui.txt: blocks of 24, 28 and 36 bits, keyed by their hex digits.
export type Vendors = Map<string, string>;

// What an address is, for its row: its vendor (or why it has none), the block that names the
// vendor, and a note when there is more to say. `vendor` is what lookupVendor found.
export function describeMac(hex: string, vendor: { name: string; block: string } | null) {
	const localUnicast = isLocal(hex) && !isMulticast(hex);
	// Locally administered unicast without a registered block: most often a phone or laptop's
	// private (randomised) address.
	const randomised = !vendor && localUnicast;
	const fallback = randomised
		? 'Probably a randomised private address, as phones and laptops use on Wi-Fi'
		: localUnicast
			? 'Locally administered, from an IEEE Company ID block'
			: '';
	return {
		hex,
		kind: hex === 'FFFFFFFFFFFF' ? 'Broadcast' : isMulticast(hex) ? 'Multicast' : 'Unicast',
		vendor: vendor?.name ?? (randomised ? 'None: locally administered' : 'Not registered'),
		block: vendor?.block ?? '',
		note: special(hex) ?? fallback,
	};
}

// The day the list was last refreshed, from the "# Updated YYYY-MM-DD" line the update script
// writes first, or '' when the line is missing. parseVendors skips that line, as it has no tab.
export function listDate(text: string): string {
	return text.match(/^# Updated (\d{4}-\d{2}-\d{2})\b/)?.[1] ?? '';
}

export function parseVendors(text: string): Vendors {
	const vendors: Vendors = new Map();
	for (const line of text.split('\n')) {
		const tab = line.indexOf('\t');
		if (tab > 0) vendors.set(line.slice(0, tab), line.slice(tab + 1));
	}
	return vendors;
}

// The most specific block wins: MA-S (/36), then MA-M (/28), then MA-L (/24). Group addresses
// belong to the block with the multicast bit cleared: 01:00:5e is IANA's 00:00:5e.
export function lookupVendor(vendors: Vendors, mac: string): { name: string; block: string } | null {
	const hex = (firstOctet(mac) & 0xfe).toString(16).padStart(2, '0').toUpperCase() + mac.slice(2);
	for (const digits of [9, 7, 6]) {
		const name = vendors.get(hex.slice(0, digits));
		if (name) return { name, block: `${formatMac(hex.slice(0, digits).padEnd(12, '0'), 'colon', true)}/${digits * 4}` };
	}
	return null;
}
