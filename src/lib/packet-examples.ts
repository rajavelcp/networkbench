// The packet decoder's examples: one short exchange per protocol, built field by field by
// `packet-build.ts`, so lengths and checksums are right and nothing is copied from a real
// network. Each has a sentence or two on what to look at, which the tests check against what
// the decoder and the Explain view say about it. Opened with `?example=<id>`.

import { arp, type Bytes, bytes, ethernet, gre, icmp, ip4, ip6, ipv4, ipv6, mac, padded, sum, tcp, text, u16, u32, udp, vxlan } from './packet-build';
import { toHexDump } from './hex-dump';

export interface PacketExample {
	id: string;
	group: string;
	title: string;
	look: string;
	packets: Uint8Array[];
}

export const EXAMPLE_GROUPS = ['Basics', 'Path and errors', 'Services', 'Tunnels and overlays', 'Layer 2 control'] as const;

// The cast: a host, its router, a DNS server on the same subnet and a server further away.
const HOST = '192.0.2.10';
const HOST_MAC = '00:00:5e:00:53:0a';
const ROUTER = '192.0.2.1';
const ROUTER_MAC = '00:00:5e:00:53:01';
const RESOLVER = '192.0.2.53';
const RESOLVER_MAC = '00:00:5e:00:53:35';
const SERVER = '203.0.113.5';
const HOST6 = '2001:db8::10';
const ROUTER6 = '2001:db8::1';
const SERVER6 = '2001:db8:5::5';
const BROADCAST = 'ff:ff:ff:ff:ff:ff';

// Bytes that look random but are the same on every build: encrypted data, a TLS random.
function noise(seed: number, length: number): Bytes {
	let x = seed;
	return Array.from({ length }, () => ((x = (x * 1103515245 + 12345) % 2 ** 31) >> 23) & 255);
}

// The data a Linux ping sends: a timestamp, then counting bytes.
const PING_DATA = [...u32(0x6574f2a1), ...u32(0x000b3c12), ...Array.from({ length: 48 }, (_, i) => 0x10 + i)];
const echo = (type: number, id: number, seq: number) => icmp(type, 0, [...u16(id), ...u16(seq)], PING_DATA);

/* ---------- Basics ---------- */

const arpExchange = [
	padded(ethernet(BROADCAST, HOST_MAC, 0x0806, arp(1, HOST_MAC, HOST, '00:00:00:00:00:00', ROUTER))),
	padded(ethernet(HOST_MAC, ROUTER_MAC, 0x0806, arp(2, ROUTER_MAC, ROUTER, HOST_MAC, HOST))),
];

const ping = [
	ethernet(ROUTER_MAC, HOST_MAC, 0x0800, ipv4({ src: HOST, dst: SERVER, proto: 1, id: 0x3e1c }, echo(8, 0x1f2e, 1))),
	ethernet(HOST_MAC, ROUTER_MAC, 0x0800, ipv4({ src: SERVER, dst: HOST, proto: 1, ttl: 57, id: 0x9a4b, df: false }, echo(0, 0x1f2e, 1))),
];

const neighbor = [
	ethernet('33:33:ff:00:00:01', HOST_MAC, 0x86dd, ipv6({ src: HOST6, dst: 'ff02::1:ff00:1', next: 58, hops: 255 }, icmp(135, 0, [0, 0, 0, 0], [...ip6(ROUTER6), 1, 1, ...mac(HOST_MAC)]))),
	// Flags: router, solicited, override.
	ethernet(HOST_MAC, ROUTER_MAC, 0x86dd, ipv6({ src: ROUTER6, dst: HOST6, next: 58, hops: 255 }, icmp(136, 0, [0xe0, 0, 0, 0], [...ip6(ROUTER6), 2, 1, ...mac(ROUTER_MAC)]))),
];

const ping6 = [
	ethernet(ROUTER_MAC, HOST_MAC, 0x86dd, ipv6({ src: HOST6, dst: SERVER6, next: 58 }, icmp(128, 0, [...u16(0x2a01), ...u16(1)], PING_DATA))),
	ethernet(HOST_MAC, ROUTER_MAC, 0x86dd, ipv6({ src: SERVER6, dst: HOST6, next: 58, hops: 57 }, icmp(129, 0, [...u16(0x2a01), ...u16(1)], PING_DATA))),
];

/* ---------- Path and errors ---------- */

const probe = ipv4({ src: HOST, dst: SERVER, proto: 17, ttl: 1, id: 0x5a01, df: false }, udp(44001, 33434, Array(32).fill(0)));
const traceroute = [
	ethernet(ROUTER_MAC, HOST_MAC, 0x0800, probe),
	// RFC 792: the error quotes the IP header and the first 8 bytes of what it carried.
	ethernet(HOST_MAC, ROUTER_MAC, 0x0800, ipv4({ src: ROUTER, dst: HOST, proto: 1, ttl: 255, id: 0x0d41, df: false }, icmp(11, 0, [0, 0, 0, 0], probe.slice(0, 28)))),
];

// A full-size segment, as the router that could not forward it received it.
const large = ipv4({ src: HOST, dst: SERVER, proto: 6, ttl: 63, id: 0x2b10 }, tcp(51514, 443, { seq: 0x5d3a2000, ack: 0x9c41f000, flags: 0x18, window: 502 }, noise(1, 1460)));
const fragmentationNeeded = [ethernet(HOST_MAC, ROUTER_MAC, 0x0800, ipv4({ src: '198.51.100.7', dst: HOST, proto: 1, ttl: 254, id: 0x7713, df: false }, icmp(3, 4, [0, 0, ...u16(1400)], large.slice(0, 28))))];

const large6 = ipv6({ src: HOST6, dst: SERVER6, next: 6, hops: 63 }, tcp(51515, 443, { seq: 0x11d0a000, ack: 0x4be27000, flags: 0x18, window: 502 }, noise(2, 1440)));
// RFC 4443: as much of the packet as fits without the error going over 1280 bytes.
const packetTooBig = [ethernet(HOST_MAC, ROUTER_MAC, 0x86dd, ipv6({ src: '2001:db8:7::7', dst: HOST6, next: 58, hops: 63 }, icmp(2, 0, u32(1400), large6.slice(0, 1232))))];

/* ---------- Services ---------- */

const option = (code: number, value: Bytes): Bytes => [code, value.length, ...value];

function bootp(o: { op: 1 | 2; xid: number; yiaddr?: string; options: Bytes }): Bytes {
	return [
		o.op,
		1,
		6,
		0,
		...u32(o.xid),
		0,
		0,
		// The broadcast flag: the client cannot take a unicast reply before it has an address.
		0x80,
		0,
		...ip4('0.0.0.0'),
		...ip4(o.yiaddr ?? '0.0.0.0'),
		...ip4('0.0.0.0'),
		...ip4('0.0.0.0'),
		...mac(HOST_MAC),
		...Array(10 + 64 + 128).fill(0),
		0x63,
		0x82,
		0x53,
		0x63,
		...o.options,
		255,
	];
}

const XID = 0x3903f326;
const asked = [...option(12, text('host-10')), ...option(55, [1, 3, 6, 15, 51, 54])];
const given = (type: number) => [
	...option(53, [type]),
	...option(54, ip4(ROUTER)),
	...option(51, u32(86400)),
	...option(1, ip4('255.255.255.0')),
	...option(3, ip4(ROUTER)),
	...option(6, ip4(RESOLVER)),
	...option(15, text('example.net')),
];
const fromClient = (payload: Bytes) => ethernet(BROADCAST, HOST_MAC, 0x0800, ipv4({ src: '0.0.0.0', dst: '255.255.255.255', proto: 17, ttl: 64, df: false }, udp(68, 67, payload)));
const fromServer = (payload: Bytes) => ethernet(BROADCAST, ROUTER_MAC, 0x0800, ipv4({ src: ROUTER, dst: '255.255.255.255', proto: 17, ttl: 255, df: false }, udp(67, 68, payload)));
const dhcp = [
	fromClient(bootp({ op: 1, xid: XID, options: [...option(53, [1]), ...option(61, [1, ...mac(HOST_MAC)]), ...asked] })),
	fromServer(bootp({ op: 2, xid: XID, yiaddr: HOST, options: given(2) })),
	fromClient(bootp({ op: 1, xid: XID, options: [...option(53, [3]), ...option(61, [1, ...mac(HOST_MAC)]), ...option(50, ip4(HOST)), ...option(54, ip4(ROUTER)), ...asked] })),
	fromServer(bootp({ op: 2, xid: XID, yiaddr: HOST, options: given(5) })),
];

const QUESTION = [3, ...text('www'), 7, ...text('example'), 3, ...text('com'), 0, ...u16(1), ...u16(1)];
const dns = [
	ethernet(RESOLVER_MAC, HOST_MAC, 0x0800, ipv4({ src: HOST, dst: RESOLVER, proto: 17, id: 0x41c2, df: false }, udp(51000, 53, [...u16(0x1a2b), ...u16(0x0100), ...u16(1), 0, 0, 0, 0, 0, 0, ...QUESTION]))),
	ethernet(
		HOST_MAC,
		RESOLVER_MAC,
		0x0800,
		ipv4(
			{ src: RESOLVER, dst: HOST, proto: 17, id: 0x8e07, df: false },
			// The answer's name is a pointer, c0 0c, to the name in the question.
			udp(53, 51000, [...u16(0x1a2b), ...u16(0x8180), ...u16(1), ...u16(1), 0, 0, 0, 0, ...QUESTION, 0xc0, 0x0c, ...u16(1), ...u16(1), ...u32(300), ...u16(4), ...ip4(SERVER)]),
		),
	),
];

function clientHello(name: string): Bytes {
	const host = text(name);
	const extensions = [
		...u16(0),
		...u16(host.length + 5),
		...u16(host.length + 3),
		0,
		...u16(host.length),
		...host,
		// Supported versions: TLS 1.3.
		...u16(0x2b),
		...u16(3),
		2,
		0x03,
		0x04,
	];
	const body = [3, 3, ...noise(3, 32), 0, ...u16(6), 0x13, 0x01, 0x13, 0x02, 0xc0, 0x2f, 1, 0, ...u16(extensions.length), ...extensions];
	const handshake = [1, 0, ...u16(body.length), ...body];
	return [0x16, 3, 1, ...u16(handshake.length), ...handshake];
}

const CLIENT_SEQ = 0x5d3a1f00;
const SERVER_SEQ = 0x9c41e800;
const stamps = (mine: number, theirs: number) => [8, 10, ...u32(mine), ...u32(theirs)];
const out = (segment: Bytes) => ethernet(ROUTER_MAC, HOST_MAC, 0x0800, ipv4({ src: HOST, dst: SERVER, proto: 6, id: 0x4c00 + segment[13] }, segment));
const back = (segment: Bytes) => ethernet(HOST_MAC, ROUTER_MAC, 0x0800, ipv4({ src: SERVER, dst: HOST, proto: 6, ttl: 57 }, segment));
const handshake = [
	out(tcp(51514, 443, { seq: CLIENT_SEQ, flags: 0x02, window: 64240, options: [2, 4, ...u16(1460), 4, 2, ...stamps(1234567, 0), 1, 3, 3, 7] })),
	back(tcp(443, 51514, { seq: SERVER_SEQ, ack: CLIENT_SEQ + 1, flags: 0x12, window: 65160, options: [2, 4, ...u16(1400), 4, 2, ...stamps(7654321, 1234567), 1, 3, 3, 7] })),
	out(tcp(51514, 443, { seq: CLIENT_SEQ + 1, ack: SERVER_SEQ + 1, flags: 0x10, window: 502, options: [1, 1, ...stamps(1234590, 7654321)] })),
	out(tcp(51514, 443, { seq: CLIENT_SEQ + 1, ack: SERVER_SEQ + 1, flags: 0x18, window: 502, options: [1, 1, ...stamps(1234591, 7654321)] }, clientHello('www.example.com'))),
];

/* ---------- Tunnels and overlays ---------- */

// Two hosts in one subnet, behind two leaf switches; captured on leaf-1's uplink to the spine.
const LEAF1 = '198.51.100.1';
const LEAF2 = '198.51.100.2';
const LEAF1_MAC = '00:00:5e:00:53:b1';
const SPINE_MAC = '00:00:5e:00:53:c1';
const HOST_B = '192.0.2.20';
const HOST_B_MAC = '00:00:5e:00:53:14';
const vxlanPing = [
	ethernet(SPINE_MAC, LEAF1_MAC, 0x0800, ipv4({ src: LEAF1, dst: LEAF2, proto: 17, ttl: 255, id: 0x0001, keepChecksum: true }, udp(52011, 4789, vxlan(10100, ethernet(HOST_B_MAC, HOST_MAC, 0x0800, ipv4({ src: HOST, dst: HOST_B, proto: 1, id: 0x3e1d }, echo(8, 0x1f2f, 1))))))),
	ethernet(LEAF1_MAC, SPINE_MAC, 0x0800, ipv4({ src: LEAF2, dst: LEAF1, proto: 17, ttl: 254, id: 0x0001, keepChecksum: true }, udp(61207, 4789, vxlan(10100, ethernet(HOST_MAC, HOST_B_MAC, 0x0800, ipv4({ src: HOST_B, dst: HOST, proto: 1, id: 0x77a0, df: false }, echo(0, 0x1f2f, 1))))))),
];

// A GRE tunnel between two routers, captured on the first router's link to its provider.
const R1 = '198.51.100.1';
const R2 = '198.51.100.2';
const R1_MAC = '00:00:5e:00:53:a1';
const PROVIDER_MAC = '00:00:5e:00:53:e1';
const grePing = [
	ethernet(PROVIDER_MAC, R1_MAC, 0x0800, ipv4({ src: R1, dst: R2, proto: 47, ttl: 255, id: 0x0102 }, gre(0x0800, ipv4({ src: HOST, dst: SERVER, proto: 1, ttl: 63, id: 0x3e1e }, echo(8, 0x1f30, 1))))),
	ethernet(R1_MAC, PROVIDER_MAC, 0x0800, ipv4({ src: R2, dst: R1, proto: 47, ttl: 252, id: 0x0a31 }, gre(0x0800, ipv4({ src: SERVER, dst: HOST, proto: 1, ttl: 63, id: 0x9a4c, df: false }, echo(0, 0x1f30, 1))))),
];

// A switch mirrors an access port (VLAN 20) to a collector: ERSPAN type II in GRE with a
// sequence number.
const SWITCH = '198.51.100.11';
const COLLECTOR = '198.51.100.50';
const SWITCH_MAC = '00:00:5e:00:53:d1';
const mirrored = (seq: number, frame: Bytes) =>
	ethernet(PROVIDER_MAC, SWITCH_MAC, 0x0800, ipv4({ src: SWITCH, dst: COLLECTOR, proto: 47, ttl: 255, id: seq }, [0x10, 0x00, ...u16(0x88be), ...u32(seq), ...u16(0x1000 | 20), ...u16(10), ...u32(3), ...frame]));
const erspan = [mirrored(1, handshake[0]), mirrored(2, handshake[1])];

// One ping across an MPLS VPN: on a core link with two labels, then after the last core router
// has removed the outer one.
const label = (value: number, bottom: boolean, ttl: number) => u32(value * 4096 + (bottom ? 256 : 0) + ttl);
const vpnPing = ipv4({ src: HOST, dst: SERVER, proto: 1, ttl: 63, id: 0x3e1f }, echo(8, 0x1f31, 1));
const mpls = [
	ethernet('00:00:5e:00:53:f2', '00:00:5e:00:53:f1', 0x8847, [...label(16003, false, 254), ...label(24001, true, 254), ...vpnPing]),
	ethernet('00:00:5e:00:53:f3', '00:00:5e:00:53:f2', 0x8847, [...label(24001, true, 253), ...vpnPing]),
];

// IPsec between two sites: one security association each way.
// After the SPI and sequence number: a 16-byte IV, the encrypted data and a 12-byte check value.
const sealed = (spi: number, seed: number) => [...u32(spi), ...u32(1), ...noise(seed, 16 + 80 + 12)];
const ipsec = [
	ethernet(PROVIDER_MAC, R1_MAC, 0x0800, ipv4({ src: R1, dst: R2, proto: 50, ttl: 255, id: 0x0b01 }, sealed(0x2c1f8a01, 11))),
	ethernet(R1_MAC, PROVIDER_MAC, 0x0800, ipv4({ src: R2, dst: R1, proto: 50, ttl: 252, id: 0x0b02 }, sealed(0x7e04b3c2, 12))),
];

/* ---------- Layer 2 control ---------- */

const SW1_MAC = '00:00:5e:00:53:a1';
const SW2_MAC = '00:00:5e:00:53:a2';
const bridge = (priority: number, address: string) => [...u16(priority), ...mac(address)];

function bpdu(o: { flags: number; root: Bytes; cost: number; bridge: Bytes; port: number; age: number }): Bytes {
	const seconds = (n: number) => u16(n * 256);
	return [0, 0, 2, 2, o.flags, ...o.root, ...u32(o.cost), ...o.bridge, ...u16(o.port), ...seconds(o.age), ...seconds(20), ...seconds(2), ...seconds(15), 0];
}
const stpFrame = (from: string, body: Bytes) => padded(ethernet('01:80:c2:00:00:00', from, 3 + body.length, [0x42, 0x42, 0x03, ...body]));
const ROOT = bridge(24576, SW1_MAC);
const rstp = [
	// Proposal, from a designated port.
	stpFrame(SW1_MAC, bpdu({ flags: 0x0e, root: ROOT, cost: 0, bridge: ROOT, port: 0x8001, age: 0 })),
	// Agreement, from the root port, now learning and forwarding.
	stpFrame(SW2_MAC, bpdu({ flags: 0x78, root: ROOT, cost: 20000, bridge: bridge(32768, SW2_MAC), port: 0x8018, age: 1 })),
];

const tlv = (type: number, value: Bytes) => [...u16((type << 9) | value.length), ...value];
const lldpFrame = (from: string, name: string, port: string, description: string, address: string) =>
	ethernet('01:80:c2:00:00:0e', from, 0x88cc, [
		...tlv(1, [4, ...mac(from)]),
		...tlv(2, [5, ...text(port)]),
		...tlv(3, u16(120)),
		...tlv(4, text(description)),
		...tlv(5, text(name)),
		...tlv(6, text('Example switch software 1.0')),
		...tlv(8, [5, 1, ...ip4(address), 2, ...u32(0), 0]),
		...tlv(0, []),
	]);
const lldp = [lldpFrame(SW1_MAC, 'leaf-1', 'Ethernet1/1', 'to access-1', '192.0.2.101'), lldpFrame(SW2_MAC, 'access-1', 'Ethernet1/49', 'to leaf-1', '192.0.2.102')];

// Active, aggregatable, in sync, collecting, distributing.
const BUNDLED = 0x3d;
const side = (address: string, key: number, port: number) => [...u16(32768), ...mac(address), ...u16(key), ...u16(32768), ...u16(port), BUNDLED, 0, 0, 0];
const lacpdu = (from: string, actor: Bytes, partner: Bytes) => ethernet('01:80:c2:00:00:02', from, 0x8809, [1, 1, 1, 20, ...actor, 2, 20, ...partner, 3, 16, ...u16(0), ...Array(12).fill(0), 0, 0, ...Array(50).fill(0)]);
const lacp = [lacpdu(SW1_MAC, side(SW1_MAC, 10, 1), side(SW2_MAC, 20, 49)), lacpdu(SW2_MAC, side(SW2_MAC, 20, 49), side(SW1_MAC, 10, 1))];

function cdpFrame(): Bytes {
	const item = (type: number, value: Bytes) => [...u16(type), ...u16(4 + value.length), ...value];
	const message = [
		2,
		180,
		0,
		0,
		...item(1, text('access-1')),
		...item(2, [...u32(1), 1, 1, 0xcc, ...u16(4), ...ip4('192.0.2.102')]),
		...item(3, text('Ethernet1/49')),
		...item(4, u32(0x28)),
		...item(5, text('Example switch software 1.0')),
		...item(6, text('Example switch')),
		...item(10, u16(20)),
		...item(11, [1]),
	];
	const check = sum(message);
	message[2] = check >> 8;
	message[3] = check & 255;
	const body = [0xaa, 0xaa, 0x03, 0, 0, 0x0c, ...u16(0x2000), ...message];
	return padded(ethernet('01:00:0c:cc:cc:cc', SW2_MAC, body.length, body));
}

/* ---------- The list ---------- */

export const PACKET_EXAMPLES: PacketExample[] = [
	{
		id: 'arp',
		group: 'Basics',
		title: 'ARP request and reply',
		look: 'The request goes to every host on the segment, as the sender does not know the router’s MAC address yet. Only the router answers, straight to the sender. The 18 bytes after each ARP message are padding up to the smallest Ethernet frame.',
		packets: arpExchange.map(bytes),
	},
	{
		id: 'ping',
		group: 'Basics',
		title: 'Ping and its reply',
		look: 'The reply repeats the request’s identifier and sequence number, which is how ping pairs them. Both frames are addressed to or from the router’s MAC address, while the IP addresses are the two hosts: Ethernet is hop by hop, IP is end to end.',
		packets: ping.map(bytes),
	},
	{
		id: 'neighbor',
		group: 'Basics',
		title: 'IPv6 neighbor discovery',
		look: 'IPv6 has no ARP. The host asks with a neighbor solicitation sent to the solicited-node group of the router’s address, so only hosts whose addresses end the same way receive it. The answer carries the MAC address in an option, and a hop limit of 255 in both shows they never crossed a router.',
		packets: neighbor.map(bytes),
	},
	{
		id: 'ping6',
		group: 'Basics',
		title: 'IPv6 ping and its reply',
		look: 'ICMPv6 echo pairs a request and its reply as ping does on IPv4. IPv6 has no header checksum, so the ICMPv6 checksum covers the IPv6 addresses as well.',
		packets: ping6.map(bytes),
	},
	{
		id: 'traceroute',
		group: 'Path and errors',
		title: 'Traceroute: the first hop',
		look: 'The probe leaves with a time to live of 1, so the first router drops it and answers with time exceeded. The error quotes the start of the probe, its IP header and UDP ports, which is how traceroute knows which probe the answer is for. Its source is the router: the hop traceroute prints.',
		packets: traceroute.map(bytes),
	},
	{
		id: 'mtu',
		group: 'Path and errors',
		title: 'Fragmentation needed',
		look: 'A router on the path, 198.51.100.7, could not forward a 1500-byte packet with “do not fragment” set into a link of 1400 bytes. It tells the sender, quoting the start of the packet: compare the quoted total length with the next-hop MTU. If a firewall drops this message, large transfers stall.',
		packets: fragmentationNeeded.map(bytes),
	},
	{
		id: 'mtu6',
		group: 'Path and errors',
		title: 'IPv6 packet too big',
		look: 'IPv6 routers never fragment, so a packet larger than the next link always gets “packet too big” back, with that link’s MTU. The error quotes as much of the packet as fits in 1280 bytes, the smallest MTU IPv6 allows (RFC 4443).',
		packets: packetTooBig.map(bytes),
	},
	{
		id: 'dhcp',
		group: 'Services',
		title: 'DHCP: discover, offer, request, acknowledgment',
		look: 'The four messages share one transaction ID. The client has no address yet, so it sends from 0.0.0.0 to the broadcast address, and it sets the broadcast flag, so the server broadcasts its answers too. The address given is in “Offered address”; the mask, router, DNS servers and lease are options.',
		packets: dhcp.map(bytes),
	},
	{
		id: 'dns',
		group: 'Services',
		title: 'DNS query and answer',
		look: 'The answer repeats the query’s transaction ID and question, and goes back to the port the query came from, 51000. In the answer, the name is two bytes, c0 0c: a pointer to the name in the question, which DNS uses to save space.',
		packets: dns.map(bytes),
	},
	{
		id: 'tcp',
		group: 'Services',
		title: 'TCP handshake and TLS client hello',
		look: 'SYN, SYN-ACK, ACK: each side picks its own starting sequence number, and the other acknowledges it plus one. Each states its own MSS in an option, 1460 and 1400. Then the client sends a TLS client hello, whose server name, www.example.com, can be read before encryption starts.',
		packets: handshake.map(bytes),
	},
	{
		id: 'vxlan',
		group: 'Tunnels and overlays',
		title: 'VXLAN: a ping between two VTEPs',
		look: 'Captured on leaf-1’s uplink: a ping between two hosts in one subnet crosses the fabric inside VXLAN. The outer addresses are the two VTEPs, and the inner frame is exactly what the hosts sent. Both directions carry VNI 10100, but their outer source ports differ: each VTEP picks its own, usually from a hash of the inner headers. The destination port is always 4789.',
		packets: vxlanPing.map(bytes),
	},
	{
		id: 'gre',
		group: 'Tunnels and overlays',
		title: 'GRE tunnel',
		look: 'GRE adds 24 bytes over IPv4: a 20-byte outer IP header and a 4-byte GRE header, whose protocol field, 0x0800, says an IPv4 packet is inside. The outer addresses are the two routers; the inner packet keeps the hosts’ addresses and its own time to live.',
		packets: grePing.map(bytes),
	},
	{
		id: 'erspan',
		group: 'Tunnels and overlays',
		title: 'ERSPAN: mirrored frames',
		look: 'The switch copies each frame on the monitored port and sends it to the collector inside GRE and an ERSPAN header. The ERSPAN header keeps what the copy would lose: the session, 10, and the VLAN the frame was on, 20. GRE’s sequence number goes up by one with each copy, so the collector can tell when copies were lost.',
		packets: erspan.map(bytes),
	},
	{
		id: 'mpls',
		group: 'Tunnels and overlays',
		title: 'MPLS: two labels, then one',
		look: 'The same ping on two links of an MPLS VPN. On the first it carries two labels: the outer one, 16003, takes it across the core to the far edge router, and the inner one, 24001, tells that router which VPN it belongs to. The last core router removes the outer label (penultimate hop popping), so on the second link only 24001 is left. No label says what is under it: the IP header is found by its first four bits.',
		packets: mpls.map(bytes),
	},
	{
		id: 'esp',
		group: 'Tunnels and overlays',
		title: 'IPsec ESP',
		look: 'Everything after the SPI and the sequence number is encrypted, so not even the ports can be read. Each direction has its own security association, so the two SPIs differ, and each side numbers its own packets from 1.',
		packets: ipsec.map(bytes),
	},
	{
		id: 'stp',
		group: 'Layer 2 control',
		title: 'Rapid spanning tree: proposal and agreement',
		look: 'Rapid spanning tree brings a link up in one exchange. The switch with the better path to the root sends a proposal from its designated port; the other answers from its root port with an agreement and forwards at once, with no 30-second wait. The frames use an 802.3 length and an LLC header, not an EtherType.',
		packets: rstp.map(bytes),
	},
	{
		id: 'lldp',
		group: 'Layer 2 control',
		title: 'LLDP from both ends of a link',
		look: 'Each switch announces itself on the link, by default every 30 seconds: its name, the port it sent from and a management address. The time to live, 120 seconds, is how long the neighbor keeps the entry without hearing a new one.',
		packets: lldp.map(bytes),
	},
	{
		id: 'lacp',
		group: 'Layer 2 control',
		title: 'LACP from both ends of a bundle',
		look: 'Each side states who it is (actor) and what it has heard from the other (partner). The link joins the bundle when both agree: here both states read active, aggregatable, in sync, collecting and distributing, and each side’s partner fields repeat the other’s actor fields.',
		packets: lacp.map(bytes),
	},
	{
		id: 'cdp',
		group: 'Layer 2 control',
		title: 'CDP',
		look: 'Cisco’s discovery protocol, sent every 60 seconds by default, carries much the same as LLDP: the device name, the port it sent from, an address and the platform. It uses an 802.3 length and a SNAP header with Cisco’s organization code, 00000c, rather than an EtherType.',
		packets: [bytes(cdpFrame())],
	},
];

export const exampleById = (id: string) => PACKET_EXAMPLES.find((e) => e.id === id);
export const exampleDump = (example: PacketExample) => toHexDump(example.packets);
