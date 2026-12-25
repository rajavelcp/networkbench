// MTU and overhead arithmetic for the MTU calculator: builds the packet header by header, then
// solves for the inner MTU (from the underlay MTU) or the underlay MTU (from the inner MTU).

export type Tunnel = 'none' | 'gre' | 'ipip' | 'vxlan' | 'geneve' | 'wireguard';
export type IpsecMode = 'none' | 'tunnel' | 'transport';
export type Cipher = keyof typeof CIPHERS;
// Whose VPN gateway is at the far end of an IPsec tunnel: any device, or a cloud's.
export type Gateway = 'any' | 'aws' | 'azure';
export type PartKind = 'outer' | 'tunnel' | 'esp' | 'payload';

export interface MtuSettings {
	// 'inner': the inner MTU from the underlay MTU; 'outer': the underlay MTU from the inner MTU.
	mode: 'inner' | 'outer';
	// Underlay IP MTU (interface MTU with MPLS); with PPPoE, the access link's Ethernet MTU.
	mtu: number;
	want: number; // inner MTU wanted
	pppoe: boolean; // the underlay runs over a PPPoE session
	outer: 4 | 6;
	inner: 4 | 6;
	mpls: number; // label count
	tags: number; // 802.1Q tags on the underlay: 0, 1 or 2
	tunnel: Tunnel;
	grekey: boolean;
	greseq: boolean;
	geneveopts: number; // bytes of GENEVE options
	innertag: boolean; // 802.1Q tag on frames inside VXLAN or GENEVE
	ipsec: IpsecMode;
	cipher: Cipher;
	natt: boolean;
	gateway: Gateway; // counts only with IPsec in tunnel mode
}

export interface Part {
	name: string;
	bytes: number;
	kind: PartKind;
}

export type NoteKind = '' | 'warn' | 'bad';

export interface MtuResult {
	// Set when the overhead leaves no room for a packet; the other fields are then not meaningful.
	error?: string;
	parts: Part[]; // outermost first
	inner: number;
	outer: number; // underlay MTU; with PPPoE, the Ethernet MTU of the access link
	ppp?: number; // with PPPoE, the PPP session's MTU: outer less 8
	overhead: number;
	version: 4 | 6; // the inner packet's IP version
	mss: number; // TCP MSS for that version
	recommended: boolean; // the inner MTU is the cloud's recommendation, below what the headers leave
	frame: number; // underlay Ethernet frame without FCS
	notes: [NoteKind, string][];
}

// IV, integrity check and padding block for each ESP cipher (RFC 4106, 7634, 3602, 4868, 2404).
export const CIPHERS = {
	gcm: { iv: 8, icv: 16, block: 4 },
	chacha: { iv: 8, icv: 16, block: 4 },
	'cbc-sha256': { iv: 16, icv: 16, block: 16 },
	'cbc-sha384': { iv: 16, icv: 24, block: 16 },
	'cbc-sha512': { iv: 16, icv: 32, block: 16 },
	'cbc-sha1': { iv: 16, icv: 12, block: 16 },
} as const;

// What the clouds say about their VPN gateways, in the documents linked in src/data/sources.ts.
// - AWS: no jumbo frames, so the encrypted packet is at most 1500 bytes. Its table of MTU and MSS
//   per cipher is what the headers leave of 1500, so the table is worked out here, not copied; the
//   tests hold all its rows. No Path MTU Discovery. No ChaCha20-Poly1305 among its algorithms.
// - Azure: a recommended tunnel MTU of 1400 and MSS of 1350, whatever the cipher. The gateway itself
//   clamps the MSS to 1360 for IPv4 and 1340 for IPv6 over the internet, 1250 over ExpressRoute.
//   No ChaCha20-Poly1305, SHA-384 or SHA-512 among its IPsec algorithms.
const AWS_PACKET = 1500;
const AZURE_MTU = 1400;
const AZURE_MSS = 1350;
const NOT_OFFERED: Record<Exclude<Gateway, 'any'>, Cipher[]> = {
	aws: ['chacha'],
	azure: ['chacha', 'cbc-sha384', 'cbc-sha512'],
};

export const DEFAULTS: MtuSettings = {
	mode: 'inner',
	mtu: 1500,
	want: 1500,
	pppoe: false,
	outer: 4,
	inner: 4,
	mpls: 0,
	tags: 0,
	tunnel: 'none',
	grekey: false,
	greseq: false,
	geneveopts: 0,
	innertag: false,
	ipsec: 'none',
	cipher: 'gcm',
	natt: false,
	gateway: 'any',
};

const TUNNELS: Tunnel[] = ['none', 'gre', 'ipip', 'vxlan', 'geneve', 'wireguard'];
const IPSEC: IpsecMode[] = ['none', 'tunnel', 'transport'];
const GATEWAYS: Gateway[] = ['any', 'aws', 'azure'];

// Settings from the page's form, as strings. A missing field takes its default; an empty or
// invalid number counts as 0, so a cleared MTU field reports that nothing fits.
export function settingsFrom(values: Record<string, string | undefined>): MtuSettings {
	const count = (name: string, fallback: number) => {
		if (values[name] === undefined) return fallback;
		const n = Number(values[name]);
		return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
	};
	const flag = (name: string) => values[name] === '1';
	const pick = <T extends string | number>(name: string, allowed: readonly T[], fallback: T): T =>
		allowed.find((a) => String(a) === values[name]) ?? fallback;
	return {
		mode: pick('mode', ['inner', 'outer'] as const, DEFAULTS.mode),
		mtu: count('mtu', DEFAULTS.mtu),
		want: count('want', DEFAULTS.want),
		pppoe: flag('pppoe'),
		outer: pick('outer', [4, 6] as const, DEFAULTS.outer),
		inner: pick('inner', [4, 6] as const, DEFAULTS.inner),
		mpls: count('mpls', DEFAULTS.mpls),
		tags: pick('tags', [0, 1, 2] as const, 0),
		tunnel: pick('tunnel', TUNNELS, DEFAULTS.tunnel),
		grekey: flag('grekey'),
		greseq: flag('greseq'),
		geneveopts: count('geneveopts', DEFAULTS.geneveopts),
		innertag: flag('innertag'),
		ipsec: pick('ipsec', IPSEC, DEFAULTS.ipsec),
		cipher: pick('cipher', Object.keys(CIPHERS) as Cipher[], DEFAULTS.cipher),
		natt: flag('natt'),
		gateway: pick('gateway', GATEWAYS, DEFAULTS.gateway),
	};
}

const ipHeader = (version: 4 | 6) => (version === 6 ? 40 : 20);

// The cloud whose gateway ends the tunnel, or null: both clouds' VPNs are IPsec in tunnel mode.
const cloudOf = (s: MtuSettings) => (s.ipsec === 'tunnel' && s.gateway !== 'any' ? s.gateway : null);

// The TCP MSS to set for an inner MTU.
export function mssFor(s: MtuSettings, inner: number, version: 4 | 6): number {
	const fits = inner - ipHeader(version) - 20;
	return cloudOf(s) === 'azure' ? Math.min(fits, AZURE_MSS) : fits;
}

// The largest inner MTU for a cloud's gateway, whatever the underlay carries.
function cloudLimit(s: MtuSettings, cloud: 'aws' | 'azure'): number {
	// Without the access link's own layers, the underlay MTU is the size of the encrypted packet.
	const bare: MtuSettings = { ...s, mode: 'inner', pppoe: false, mpls: 0 };
	if (cloud === 'aws') return packet({ ...bare, mtu: AWS_PACKET }).inner;
	// Azure's figure is for what goes into IPsec, so an overlay inside it takes its share.
	const overlay = packet({ ...bare, ipsec: 'none', mtu: AZURE_MTU });
	return s.tunnel === 'none' ? AZURE_MTU : overlay.inner;
}

export function calculate(s: MtuSettings): MtuResult {
	const cloud = cloudOf(s);
	const result = packet(s);
	if (!cloud || result.error) return result;

	const limit = cloudLimit(s, cloud);
	if (s.mode === 'outer' && result.inner > limit) {
		result.error =
			cloud === 'aws'
				? `An AWS VPN has no jumbo frames, so with these settings it carries packets of up to ${limit} bytes. Ask for an inner MTU of ${limit} or less.`
				: `Microsoft recommends a tunnel MTU of ${AZURE_MTU} for an Azure VPN${s.tunnel === 'none' ? '' : `, which leaves ${limit} inside the overlay`}. Ask for an inner MTU of ${limit} or less.`;
		return result;
	}
	const notes: MtuResult['notes'] = [];
	if (NOT_OFFERED[cloud].includes(s.cipher))
		notes.push(['warn', `${cloud === 'aws' ? 'AWS' : 'Azure'} does not list this cipher for its VPN. Choose the one your tunnel uses.`]);
	if (cloud === 'aws')
		notes.push(['', 'AWS’s VPN does not support path MTU discovery, so set the MTU and MSS rather than rely on it. They depend on the cipher and NAT traversal: if the tunnel may agree on more than one cipher, use the lowest result.']);
	else
		notes.push(['', `Microsoft recommends a tunnel MTU of ${AZURE_MTU} and an MSS of ${AZURE_MSS}. The Azure gateway also lowers the MSS itself, to 1360 for IPv4 and 1340 for IPv6 over the internet, and to 1250 over ExpressRoute.`]);

	if (s.mode === 'outer' || result.inner <= limit) return { ...result, notes: [...notes, ...result.notes] };
	// The cloud's limit is below what the underlay would allow: show the packet that is really sent.
	const sent = packet({ ...s, mode: 'outer', want: limit });
	if (cloud === 'aws') notes.push(['', `AWS’s VPN has no jumbo frames, so an underlay MTU of ${s.mtu} gives no more than one of ${AWS_PACKET} would.`]);
	// The PPP session keeps its own MTU, however small the packets in it.
	return { ...sent, ppp: result.ppp, recommended: cloud === 'azure', notes: [...notes, ...sent.notes] };
}

// The packet from the headers alone, before any cloud's limits.
function packet(s: MtuSettings): MtuResult {
	const outerName = s.outer === 6 ? 'IPv6' : 'IPv4';
	const cipher = CIPHERS[s.cipher];
	// Transport mode with no overlay adds no IP header: the packet keeps its own outside ESP.
	const own = s.ipsec === 'transport' && s.tunnel === 'none' ? ipHeader(s.outer) : 0;
	const version = own ? s.outer : s.inner;
	const innerTag = s.innertag ? 4 : 0;

	const overlay: Part[] = [];
	const trailer: Part[] = [];
	if (s.tunnel === 'gre') overlay.push({ name: 'GRE', bytes: 4 + (s.grekey ? 4 : 0) + (s.greseq ? 4 : 0), kind: 'tunnel' });
	if (s.tunnel === 'vxlan' || s.tunnel === 'geneve') {
		overlay.push(
			{ name: 'UDP', bytes: 8, kind: 'tunnel' },
			s.tunnel === 'vxlan'
				? { name: 'VXLAN', bytes: 8, kind: 'tunnel' }
				: { name: 'GENEVE', bytes: 8 + Math.ceil(s.geneveopts / 4) * 4, kind: 'tunnel' },
			{ name: innerTag ? 'Ethernet + 802.1Q' : 'Ethernet', bytes: 14 + innerTag, kind: 'tunnel' },
		);
	}
	if (s.tunnel === 'wireguard') {
		overlay.push({ name: 'UDP', bytes: 8, kind: 'tunnel' }, { name: 'WireGuard', bytes: 16, kind: 'tunnel' });
		trailer.push({ name: 'Poly1305 tag', bytes: 16, kind: 'tunnel' });
	}

	// Outside the payload: PPPoE, MPLS, the delivery IP header, and ESP's header when encrypting.
	// PPPoE is a 6-byte PPPoE header and a 2-byte PPP protocol field (RFC 2516).
	const before: Part[] = [];
	if (s.pppoe) before.push({ name: 'PPPoE + PPP', bytes: 8, kind: 'outer' });
	if (s.mpls) before.push({ name: `MPLS ×${s.mpls}`, bytes: 4 * s.mpls, kind: 'outer' });
	const delivery: Part = { name: outerName, bytes: ipHeader(s.outer), kind: 'outer' };
	let inside: Part[] = [];
	if (s.ipsec === 'none') {
		if (s.tunnel !== 'none') before.push(delivery);
		before.push(...overlay);
	} else {
		before.push(delivery);
		if (s.natt) before.push({ name: 'UDP (NAT-T)', bytes: 8, kind: 'esp' });
		before.push({ name: 'ESP', bytes: 8, kind: 'esp' }, { name: 'IV', bytes: cipher.iv, kind: 'esp' });
		// Tunnel mode wraps a whole packet, so an overlay keeps its own IP header inside ESP.
		// Transport mode shares the outer header with the overlay.
		inside = s.ipsec === 'tunnel' && s.tunnel !== 'none' ? [{ ...delivery, kind: 'tunnel' }, ...overlay] : overlay;
	}

	const sum = (parts: Part[]) => parts.reduce((total, p) => total + p.bytes, 0);
	const A = sum(before);
	const B = sum(inside) + sum(trailer) - own;
	const solveInner = s.mode === 'inner';
	let inner: number;
	let outer: number;
	let pad = 0;
	if (s.ipsec === 'none') {
		inner = solveInner ? s.mtu - A - B : s.want;
		outer = solveInner ? s.mtu : A + B + inner;
	} else if (solveInner) {
		// ESP pads payload + 2 trailer bytes up to a whole number of blocks.
		const padded = Math.floor((s.mtu - A - cipher.icv) / cipher.block) * cipher.block;
		inner = padded - 2 - B;
		outer = s.mtu;
		pad = outer - A - cipher.icv - 2 - B - inner;
	} else {
		inner = s.want;
		const padded = Math.ceil((B + inner + 2) / cipher.block) * cipher.block;
		pad = padded - B - inner - 2;
		outer = A + padded + cipher.icv;
	}

	const parts: Part[] = [
		...before,
		...inside,
		{ name: own ? 'Payload' : 'Inner packet', bytes: inner - own, kind: 'payload' },
		...trailer,
		...(s.ipsec === 'none'
			? []
			: [
					...(pad ? [{ name: 'Padding', bytes: pad, kind: 'esp' as PartKind }] : []),
					{ name: 'ESP trailer', bytes: 2, kind: 'esp' as PartKind },
					{ name: 'ICV', bytes: cipher.icv, kind: 'esp' as PartKind },
				]),
	];

	const overhead = outer - inner;
	const mss = mssFor(s, inner, version);
	const frame = outer + 14 + 4 * s.tags;
	const result: MtuResult = { parts, inner, outer, overhead, version, mss, recommended: false, frame, notes: [] };
	if (s.pppoe) result.ppp = outer - 8;

	if (inner < 68) {
		result.error = solveInner
			? 'The overhead leaves no room for a packet. Raise the underlay MTU or remove a layer.'
			: 'The inner MTU needs to be at least 68 bytes, the smallest IPv4 allows.';
		return result;
	}

	const notes = result.notes;
	if (version === 6 && inner < 1280) notes.push(['bad', `IPv6 needs an MTU of at least 1280; ${inner} will not carry IPv6.`]);
	if (s.ipsec !== 'none' && solveInner)
		notes.push(['', `ESP pads to ${cipher.block}-byte blocks, so the inner MTU moves in steps of ${cipher.block} as the underlay MTU changes.`]);
	if (s.ipsec === 'transport' && s.tunnel === 'none')
		notes.push(['warn', 'Transport mode protects the payload of the packet itself, which keeps its one IP header. Between gateways it is normally used under GRE or another tunnel.']);
	if (s.tunnel === 'wireguard') notes.push(['', 'WireGuard defaults its interface MTU to 1420, which fits an IPv6 underlay with a 1500 MTU.']);
	if (s.pppoe && !solveInner && outer > 1500)
		notes.push(['warn', `The PPPoE link needs an Ethernet MTU of ${outer}, more than 1500. That works only where the access provider supports RFC 4638.`]);
	else if (s.pppoe)
		notes.push(['', 'PPPoE takes 8 bytes, so a 1500-byte Ethernet link carries 1492-byte packets. Where the access provider supports RFC 4638, an Ethernet MTU of 1508 gives a full 1500 inside PPP.']);
	else if (!solveInner && outer > 1500)
		notes.push(['warn', `That is more than the usual 1500. Every hop on the underlay needs an MTU of at least ${outer}.`]);
	return result;
}
