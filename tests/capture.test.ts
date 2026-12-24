import { describe, expect, it } from 'vitest';
import { type Packet, testPacket } from '../src/lib/acl/analyze';
import { type Acl, parseConfig } from '../src/lib/acl/cisco';
import {
	type CaptureSettings,
	DEFAULTS,
	type FlowInput,
	MAX_RULES,
	type PlatformOutput,
	type Protocol,
	type Rule,
	buildCapture,
	captures,
} from '../src/lib/capture/build';
import { EXAMPLES, MAX_FLOWS, decodeFlows, encodeFlows } from '../src/lib/capture/state';
import { type Family, bitsOf, formatAddress, maskFromPrefix, parseAddress } from '../src/lib/ip';
import { decodePacket } from '../src/lib/packet';
import { ethernet, gre, icmp, ipv4, ipv6, tcp, udp } from '../src/lib/packet-build';
import { parseFilter, testPacket as filterPacket } from '../src/lib/packet-filter';

const build = (flows: FlowInput[], s: Partial<CaptureSettings> = {}) => buildCapture({ ...DEFAULTS, ...s, flows });
const platform = (result: ReturnType<typeof build>, name: PlatformOutput['platform']) => result.platforms.find((p) => p.platform === name)!;
const blockText = (p: PlatformOutput, title: string) => p.blocks.find((b) => b.title === title)?.text;
const flow = (protocol: Protocol, a: string, aPorts: string, b: string, bPorts: string, oneWay = false): FlowInput => ({
	protocol,
	a: { address: a, ports: aPorts },
	b: { address: b, ports: bPorts },
	oneWay,
});

const WEB = flow('tcp', '192.0.2.10', '', '198.51.100.20', '443');
const WEB6 = flow('tcp', '2001:db8::10', '', '2001:db8:1::/48', '443');

describe('Cisco IOS-XE', () => {
	it('writes the access list with a line for each direction', () => {
		expect(blockText(platform(build([WEB]), 'Cisco IOS-XE'), 'Filter, in configuration mode')).toBe(
			[
				'configure terminal',
				'ip access-list extended CAP-FILTER',
				' permit tcp host 192.0.2.10 host 198.51.100.20 eq 443',
				' permit tcp host 198.51.100.20 eq 443 host 192.0.2.10',
				'end',
			].join('\n'),
		);
	});

	it('sets the capture up in the order of Cisco’s example, then stops, saves and cleans up', () => {
		const p = platform(build([WEB], { packets: 1000 }), 'Cisco IOS-XE');
		expect(p.blocks.slice(1).map((b) => [b.title, ...b.text.split('\n')])).toEqual([
			[
				'Set up and start',
				'monitor capture CAP access-list CAP-FILTER',
				'monitor capture CAP limit duration 60 packets 1000',
				'monitor capture CAP interface GigabitEthernet1/0/1 both',
				'monitor capture CAP buffer size 10',
				'monitor capture CAP start',
			],
			['Stop, look and save', 'monitor capture CAP stop', 'show monitor capture CAP buffer brief', 'monitor capture CAP export flash:CAP.pcap'],
			['Clean up', 'no monitor capture CAP', 'configure terminal', 'no ip access-list extended CAP-FILTER', 'end'],
		]);
	});

	it('writes one line only for a one-way flow', () => {
		const text = blockText(platform(build([flow('udp', '10.0.0.0/8', '', '192.0.2.53', '53', true)]), 'Cisco IOS-XE'), 'Filter, in configuration mode');
		expect(text).toContain(' permit udp 10.0.0.0 0.255.255.255 host 192.0.2.53 eq 53\nend');
	});

	it('writes prefixes, port ranges and ICMP', () => {
		const text = blockText(
			platform(build([flow('tcp', '192.0.2.0/25', '1024-65535', 'any', '80,443', true), flow('icmp', 'any', '', '192.0.2.1', '', true)]), 'Cisco IOS-XE'),
			'Filter, in configuration mode',
		);
		expect(text?.split('\n').slice(2, -1)).toEqual([
			' permit tcp 192.0.2.0 0.0.0.127 range 1024 65535 any eq 80',
			' permit tcp 192.0.2.0 0.0.0.127 range 1024 65535 any eq 443',
			' permit icmp any host 192.0.2.1',
		]);
	});

	it('captures on the control plane in place of an interface', () => {
		const p = platform(build([WEB], { iosAttach: 'control-plane', iosInterface: 'not used here' }), 'Cisco IOS-XE');
		expect(blockText(p, 'Set up and start')).toBe(
			[
				'monitor capture CAP access-list CAP-FILTER',
				'monitor capture CAP limit duration 60',
				'monitor capture CAP control-plane both',
				'monitor capture CAP buffer size 10',
				'monitor capture CAP start',
			].join('\n'),
		);
		const notes = p.notes.join(' ');
		expect(notes).toMatch(/traffic to and from the device itself/);
		expect(notes).toMatch(/without a rate limit/);
		expect(notes).not.toMatch(/physical ports only|not seen going out/);
	});

	it('says what an interface capture misses, and that management ports are out', () => {
		const interfaceNotes = platform(build([WEB]), 'Cisco IOS-XE').notes.join(' ');
		expect(interfaceNotes).toMatch(/physical ports only/);
		expect(interfaceNotes).toMatch(/not seen going out of an interface/);
		expect(interfaceNotes).not.toMatch(/without a rate limit/);
		for (const iosAttach of ['interface', 'control-plane'] as const) {
			expect(platform(build([WEB], { iosAttach }), 'Cisco IOS-XE').notes.join(' ')).toMatch(/management port, GigabitEthernet0\/0, cannot be captured/);
		}
	});

	it('notes fragments only when a line has ports', () => {
		const fragments = (flows: FlowInput[]) => platform(build(flows), 'Cisco IOS-XE').notes.join(' ');
		expect(fragments([WEB])).toMatch(/Fragments after the first carry no ports/);
		expect(fragments([flow('tcp', '192.0.2.10', '', '198.51.100.20', '')])).not.toMatch(/Fragments/);
		expect(fragments([flow('icmp', '192.0.2.10', '', 'any', '')])).not.toMatch(/Fragments/);
	});

	it('leaves the limit line out without a limit, and says what happens', () => {
		const p = platform(build([WEB], { seconds: null }), 'Cisco IOS-XE');
		expect(p.blocks[1].text).not.toContain('limit');
		expect(p.notes.join(' ')).toMatch(/until its 10 MB buffer is full/);
	});

	it('writes a circular buffer', () => {
		expect(platform(build([WEB], { circular: true, bufferMb: 20 }), 'Cisco IOS-XE').blocks[1].text).toContain('monitor capture CAP buffer circular size 20');
	});

	it('writes an IPv6 access list, with a note to check it', () => {
		const p = platform(build([WEB6]), 'Cisco IOS-XE');
		expect(blockText(p, 'Filter, in configuration mode')).toBe(
			[
				'configure terminal',
				'ipv6 access-list CAP-FILTER',
				' permit tcp host 2001:db8::10 2001:db8:1::/48 eq 443',
				' permit tcp 2001:db8:1::/48 eq 443 host 2001:db8::10',
				'end',
			].join('\n'),
		);
		expect(blockText(p, 'Clean up')).toContain('no ipv6 access-list CAP-FILTER');
		expect(p.notes.join(' ')).toMatch(/Check that the device accepts the IPv6 access list/);
	});

	it('gives IPv4 and IPv6 a capture each', () => {
		const p = platform(build([WEB, WEB6]), 'Cisco IOS-XE');
		expect(p.blocks.map((b) => b.title)).toEqual([
			'Filter, in configuration mode',
			'Set up and start (IPv4)',
			'Stop, look and save (IPv4)',
			'Set up and start (IPv6)',
			'Stop, look and save (IPv6)',
			'Clean up',
		]);
		expect(blockText(p, 'Filter, in configuration mode')).toContain('ip access-list extended CAP4-FILTER');
		expect(blockText(p, 'Set up and start (IPv6)')).toContain('monitor capture CAP6 access-list CAP6-FILTER');
		expect(blockText(p, 'Clean up')).toBe(
			['no monitor capture CAP4', 'no monitor capture CAP6', 'configure terminal', 'no ip access-list extended CAP4-FILTER', 'no ipv6 access-list CAP6-FILTER', 'end'].join(
				'\n',
			),
		);
		expect(p.notes[0]).toMatch(/a capture each/);
	});

	it('captures both families for a flow without addresses', () => {
		const text = blockText(platform(build([flow('icmp', 'any', '', 'any', '')]), 'Cisco IOS-XE'), 'Filter, in configuration mode');
		expect(text).toContain('ip access-list extended CAP4-FILTER\n permit icmp any any\nipv6 access-list CAP6-FILTER\n permit icmp any any');
	});

	it('writes "ipv6" for any protocol over IPv6', () => {
		expect(blockText(platform(build([flow('ip', '2001:db8::1', '', 'any', '', true)]), 'Cisco IOS-XE'), 'Filter, in configuration mode')).toContain(
			' permit ipv6 host 2001:db8::1 any',
		);
	});
});

describe('Cisco NX-OS', () => {
	const FILTER =
		'ip and tcp and ((ip.src == 192.0.2.10 and ip.dst == 198.51.100.20 and tcp.dstport == 443) or (ip.src == 198.51.100.20 and tcp.srcport == 443 and ip.dst == 192.0.2.10))';

	it('writes ethanalyzer and the session to the CPU as Cisco’s examples do', () => {
		const p = platform(build([WEB], { packets: 200, seconds: null }), 'Cisco NX-OS');
		expect(p.blocks.map((b) => [b.title, ...b.text.split('\n')])).toEqual([
			['Traffic to or from the switch itself', `ethanalyzer local interface inband display-filter "${FILTER}" limit-captured-frames 200`],
			[
				'Traffic through the switch: copy the port to the CPU',
				'configure terminal',
				'monitor session 1',
				' source interface Ethernet1/1 both',
				' destination interface sup-eth0',
				' no shut',
				'end',
			],
			['Watch the copied packets', `ethanalyzer local interface inband mirror display-filter "${FILTER}" limit-captured-frames 200`],
			['Clean up', 'configure terminal', 'no monitor session 1', 'end'],
		]);
	});

	it('uses the Wireshark filter, the one the cross-check tests', () => {
		for (const flows of [[WEB], [WEB6], [WEB, WEB6, flow('icmp', 'any', '', 'any', '')]]) {
			const result = build(flows);
			const filter = platform(result, 'Wireshark').filter!;
			expect(filter).not.toContain('"');
			for (const index of [0, 2]) expect(platform(result, 'Cisco NX-OS').blocks[index].text).toContain(` display-filter "${filter}" `);
		}
	});

	it('writes 0 without a packet limit, and leaves the time limit out with a note', () => {
		const p = platform(build([WEB]), 'Cisco NX-OS');
		expect(p.blocks[0].text).toMatch(/ limit-captured-frames 0$/);
		expect(p.blocks.map((b) => b.text).join('\n')).not.toMatch(/autostop|write/);
		expect(p.notes.join(' ')).toMatch(/runs until Ctrl\+C\. The time limit is left out/);
		expect(platform(build([WEB], { packets: 50 }), 'Cisco NX-OS').notes.join(' ')).toMatch(/The time limit is left out: Cisco shows/);
		expect(platform(build([WEB], { seconds: null }), 'Cisco NX-OS').notes.join(' ')).toMatch(/runs until Ctrl\+C\./);
	});

	it('keeps "|" out of the command, where it would start an output pipe', () => {
		const result = build([WEB, WEB6, flow('udp', 'any', '1-1023', '192.0.2.0/24', '53,123')]);
		for (const b of platform(result, 'Cisco NX-OS').blocks) expect(b.text).not.toContain('|');
	});

	it('names the management port', () => {
		expect(platform(build([WEB]), 'Cisco NX-OS').notes.join(' ')).toMatch(/"ethanalyzer local interface mgmt" with the same filter/);
	});

	it('says what is not offered', () => {
		const notes = platform(build([WEB]), 'Cisco NX-OS').notes.join(' ');
		expect(notes).toMatch(/filter on the session itself is not offered/);
		expect(notes).toMatch(/Saving to a file is not offered/);
		expect(notes).toMatch(/50 kbps/);
	});

	it('takes the interface', () => {
		expect(platform(build([WEB], { nxosInterface: 'port-channel10' }), 'Cisco NX-OS').blocks[1].text).toContain(' source interface port-channel10 both');
	});
});

describe('tcpdump', () => {
	it('writes the command with its limits and a parenthesized filter', () => {
		const p = platform(build([WEB], { packets: 1000 }), 'Linux tcpdump');
		expect(p.blocks[0].text).toBe(
			"sudo timeout 60 tcpdump -i eth0 -nn -s 0 -c 1000 -w CAP.pcap 'ip and tcp and ((src host 192.0.2.10 and dst host 198.51.100.20 and dst port 443) or (src host 198.51.100.20 and src port 443 and dst host 192.0.2.10))'",
		);
		expect(p.blocks[1].text).toBe('tcpdump -nn -r CAP.pcap');
	});

	it('writes prefixes, port ranges and both families', () => {
		expect(platform(build([flow('udp', '10.0.0.0/8', '5000-5100', 'any', '', true), flow('icmp', '2001:db8::/32', '', 'any', '', true)]), 'Linux tcpdump').filter).toBe(
			'(ip and udp and src net 10.0.0.0/8 and src portrange 5000-5100) or (ip6 and icmp6 and src net 2001:db8::/32)',
		);
	});

	it('shortens to the family and protocol when a rule matches all of it', () => {
		expect(platform(build([flow('tcp', 'any', '', 'any', ''), WEB]), 'Linux tcpdump').filter).toBe('(ip and tcp) or (ip6 and tcp)');
	});

	it('says how to add tagged packets without losing untagged ones', () => {
		expect(platform(build([WEB]), 'Linux tcpdump').notes.join(' ')).toMatch(/FILTER or \(vlan and \(FILTER\)\)/);
	});

	it('warns about extension headers only for IPv6 with a protocol', () => {
		expect(platform(build([WEB]), 'Linux tcpdump').notes.join(' ')).not.toMatch(/extension headers/);
		expect(platform(build([WEB6]), 'Linux tcpdump').notes.join(' ')).toMatch(/extension headers/);
	});
});

describe('Wireshark', () => {
	it('writes the display filter', () => {
		expect(platform(build([WEB]), 'Wireshark').filter).toBe(
			'ip and tcp and ((ip.src == 192.0.2.10 and ip.dst == 198.51.100.20 and tcp.dstport == 443) or (ip.src == 198.51.100.20 and tcp.srcport == 443 and ip.dst == 192.0.2.10))',
		);
	});

	it('notes quoted headers and tunnels', () => {
		const notes = platform(build([WEB]), 'Wireshark').notes.join(' ');
		expect(notes).toMatch(/ICMP errors that quote/);
		expect(notes).toMatch(/outer source address and the inner destination/);
	});

	it('writes prefixes, port ranges and ICMPv6', () => {
		expect(platform(build([flow('udp', '10.0.0.0/8', '5000-5100', 'any', '', true), flow('icmp', '2001:db8::/32', '', 'any', '', true)]), 'Wireshark').filter).toBe(
			'(ip and udp and ip.src == 10.0.0.0/8 and udp.srcport >= 5000 and udp.srcport <= 5100) or (ipv6 and icmpv6 and ipv6.src == 2001:db8::/32)',
		);
	});
});

describe('what is refused', () => {
	const errors = (flows: FlowInput[], s: Partial<CaptureSettings> = {}) => build(flows, s).errors.join(' ');

	it('needs a flow', () => expect(errors([])).toMatch(/at least one flow/));
	it('refuses a bad address', () => expect(errors([flow('ip', '192.0.2.300', '', 'any', '')])).toMatch(/Flow 1: "192.0.2.300" is not an address/));
	it('refuses a prefix length beyond the address', () => expect(errors([flow('ip', '192.0.2.0/33', '', 'any', '')])).toMatch(/not an address/));
	it('refuses mixed families', () => expect(errors([flow('ip', '192.0.2.1', '', '2001:db8::1', '')])).toMatch(/IPv4 address at one end/));
	it('refuses ports without TCP or UDP', () => expect(errors([flow('icmp', 'any', '53', 'any', '')])).toMatch(/ports need TCP or UDP/));
	it('refuses a bad port', () => expect(errors([flow('tcp', 'any', '70000', 'any', '')])).toMatch(/"70000" is not a port/));
	it('refuses a reversed range', () => expect(errors([flow('tcp', 'any', '90-80', 'any', '')])).toMatch(/"90-80" is not a port/));
	it('refuses a long capture name', () => expect(errors([WEB], { name: 'CAPTURE_1' })).toMatch(/at most 8 letters/));
	it('keeps room for the 4 and 6 when both families are captured', () => {
		expect(errors([WEB], { name: 'CAPTURE1' })).toBe('');
		expect(errors([WEB, WEB6], { name: 'CAPTURE1' })).toMatch(/at most 7 letters/);
	});
	it('refuses anything that could leave the command', () => {
		expect(errors([WEB], { linuxInterface: 'eth0; reboot' })).toMatch(/Linux interface/);
		expect(errors([WEB], { iosInterface: 'Gi1/0/1\nreload' })).toMatch(/IOS-XE interface/);
		expect(errors([WEB], { nxosInterface: 'Ethernet1/1 both\n no shut' })).toMatch(/NX-OS interface/);
		expect(errors([WEB], { iosExport: 'flash' })).toMatch(/file location/);
		expect(errors([WEB], { name: "x'y" })).toMatch(/capture name/);
	});
	it('keeps the limits within Cisco’s ranges', () => {
		expect(errors([WEB], { bufferMb: 101 })).toMatch(/1 to 100 MB/);
		expect(errors([WEB], { seconds: 0 })).toMatch(/1 to 1000000 seconds/);
		expect(errors([WEB], { packets: 1.5 })).toMatch(/whole number/);
	});
	it('refuses more filter lines than it writes', () => {
		const ports = Array.from({ length: 9 }, (_, i) => 1000 + i).join(',');
		expect(errors([flow('tcp', '192.0.2.1', ports, '192.0.2.2', ports)])).toMatch(new RegExp(`the most this tool writes is ${MAX_RULES}`));
	});
	it('returns no output with an error', () => expect(build([WEB], { bufferMb: 0 }).platforms).toEqual([]));
});

describe('the rules behind the output', () => {
	it('treats a /0 prefix and the full port range as any', () => {
		const { rules } = build([flow('tcp', '0.0.0.0/0', '0-65535', '192.0.2.1', '', true)]);
		expect(rules).toMatchObject([{ family: 4, src: null, sport: null }]);
	});
	it('uses the network of a prefix written with host bits', () => {
		expect(platform(build([flow('ip', '192.0.2.77/24', '', 'any', '', true)]), 'Linux tcpdump').filter).toBe('ip and src net 192.0.2.0/24');
	});
	it('does not repeat a rule that is its own reverse', () => {
		expect(build([flow('tcp', '192.0.2.1', '179', '192.0.2.1', '179')]).rules).toHaveLength(1);
	});
});

// --- Cross-check: the three outputs match exactly the packets the description matches.
// The IOS access list goes through the ACL analyzer's parser and first-match tester. The tcpdump
// filter is read by the small evaluator below, written from the pcap-filter man page for the
// syntax this tool writes: a check of the structure and the parentheses, not of tcpdump. The
// Wireshark filter goes through the packet decoder's filter (`packet-filter.ts`), tested on the
// packet's bytes, so the two tools are held to each other.

type Test = (p: Packet) => boolean;

function evaluator(text: string, flat: boolean, and: string, or: string, atom: (next: () => string, peek: () => string | undefined) => Test): Test {
	const tokens = text.replace(/[()]/g, ' $& ').split(/\s+/).filter(Boolean);
	let at = 0;
	const next = () => tokens[at++];
	const peek = () => tokens[at];
	const term = (): Test => {
		if (peek() !== '(') return atom(next, peek);
		next();
		const inner = flat ? flatExpression() : anyOf();
		expect(next()).toBe(')');
		return inner;
	};
	// tcpdump: "and" and "or" have the same precedence and associate to the left.
	const flatExpression = (): Test => {
		let left = term();
		while (peek() === and || peek() === or) {
			const operator = next();
			const [l, r] = [left, term()];
			left = operator === and ? (p) => l(p) && r(p) : (p) => l(p) || r(p);
		}
		return left;
	};
	// Wireshark: "and" binds tighter than "or".
	const allOf = (): Test => {
		const terms = [term()];
		while (peek() === and) {
			next();
			terms.push(term());
		}
		return (p) => terms.every((t) => t(p));
	};
	const anyOf = (): Test => {
		const terms = [allOf()];
		while (peek() === or) {
			next();
			terms.push(allOf());
		}
		return (p) => terms.some((t) => t(p));
	};
	const result = flat ? flatExpression() : anyOf();
	expect(at).toBe(tokens.length);
	return result;
}

const netTest = (text: string, family: Family) => {
	const [address, length] = text.split('/');
	const parsed = parseAddress(address)!;
	expect(parsed.family).toBe(family);
	const mask = maskFromPrefix(length === undefined ? bitsOf(family) : Number(length), bitsOf(family));
	return (value: bigint) => (value & mask) === (parsed.value & mask);
};
const ported = (p: Packet) => p.protocol === 6 || p.protocol === 17;
const BARE: Record<string, Test> = {
	ip: (p) => p.family === 4,
	ip6: (p) => p.family === 6,
	ipv6: (p) => p.family === 6,
	tcp: (p) => p.protocol === 6,
	udp: (p) => p.protocol === 17,
	icmp: (p) => p.family === 4 && p.protocol === 1,
	icmp6: (p) => p.family === 6 && p.protocol === 58,
	icmpv6: (p) => p.family === 6 && p.protocol === 58,
};

const bpf = (text: string) =>
	evaluator(text, true, 'and', 'or', (next) => {
		const word = next();
		if (word !== 'src' && word !== 'dst') {
			expect(['ip', 'ip6', 'tcp', 'udp', 'icmp', 'icmp6']).toContain(word);
			return BARE[word];
		}
		const kind = next();
		const value = next();
		if (kind === 'host' || kind === 'net') {
			expect(value.includes('/')).toBe(kind === 'net');
			const family: Family = value.includes(':') ? 6 : 4;
			const inside = netTest(value, family);
			return (p) => p.family === family && inside(p[word]);
		}
		expect(['port', 'portrange']).toContain(kind);
		const [lo, hi = lo] = value.split('-').map(Number);
		return (p) => ported(p) && p[`${word[0]}port` as 'sport' | 'dport']! >= lo && p[`${word[0]}port` as 'sport' | 'dport']! <= hi;
	});

// The packet as bytes: Ethernet, then IPv4 or IPv6, then the protocol's header.
function packetBytes(p: Packet): Uint8Array {
	const src = formatAddress(p.src, p.family);
	const dst = formatAddress(p.dst, p.family);
	const payload =
		p.protocol === 6
			? tcp(p.sport!, p.dport!, { flags: 0x10 })
			: p.protocol === 17
				? udp(p.sport!, p.dport!, [])
				: p.protocol === 1
					? icmp(8, 0, [0, 1, 0, 1])
					: p.protocol === 58
						? icmp(128, 0, [0, 1, 0, 1])
						: gre(0x0800, []);
	const ip = p.family === 4 ? ipv4({ src, dst, proto: p.protocol }, payload) : ipv6({ src, dst, next: p.protocol }, payload);
	return Uint8Array.from(ethernet('00:00:5e:00:53:01', '00:00:5e:00:53:0a', p.family === 4 ? 0x0800 : 0x86dd, ip));
}

const wireshark = (text: string): Test => {
	const parsed = parseFilter(text);
	if (!parsed.ok) throw new Error(`${text}: ${parsed.error}`);
	return (p) => {
		const { match, reasons } = filterPacket(parsed.filter, decodePacket(packetBytes(p)));
		if (match === null) throw new Error(`${text} cannot tell: ${reasons.join(' ')}`);
		return match;
	};
};

// What the IOS access lists capture: a packet decided by a permit line that is written out.
function iosTest(result: ReturnType<typeof build>): Test {
	const text = blockText(platform(result, 'Cisco IOS-XE'), 'Filter, in configuration mode')!;
	const lists = parseConfig(text, 'ios').lists.filter((l): l is Acl => l.kind === 'acl');
	for (const list of lists) for (const entry of list.entries) expect(entry.problem, entry.text).toBeUndefined();
	return (p) => {
		const acl = lists.find((l) => l.family === p.family);
		if (!acl) return false;
		const entry = acl.entries[testPacket(acl, p).decided];
		return entry.action === 'permit' && !entry.implicit;
	};
}

// A small seeded random generator, so failures repeat.
function rng(seed: number) {
	return () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};
}

const ADDRESSES: Record<Family, string[]> = {
	4: ['192.0.2.10', '192.0.2.0/24', '192.0.2.0/25', '198.51.100.20', '10.0.0.0/8', '0.0.0.0/0'],
	6: ['2001:db8::10', '2001:db8::/32', '2001:db8:1::/48', '2001:db8:1::20', 'fe80::/10', '::/0'],
};
const PORTS = ['', '', '443', '80,443', '1024-2000', '0-1023', '53', '65535'];
const PROTOCOLS: Protocol[] = ['ip', 'tcp', 'udp', 'icmp'];

// Every value at which a rule's answer can change: each end of each network and port range, and
// the value just outside it.
function boundaries(rules: Rule[]) {
	const addresses: Record<Family, Set<bigint>> = { 4: new Set([0n]), 6: new Set([0n]) };
	const ports = new Set([0, 65535]);
	for (const rule of rules) {
		const top = (1n << BigInt(bitsOf(rule.family))) - 1n;
		for (const net of [rule.src, rule.dst]) {
			if (!net) continue;
			const last = net.network | (top ^ maskFromPrefix(net.prefix, bitsOf(rule.family)));
			for (const value of [net.network - 1n, net.network, last, last + 1n]) if (value >= 0n && value <= top) addresses[rule.family].add(value);
		}
		for (const range of [rule.sport, rule.dport]) {
			if (!range) continue;
			for (const value of [range.lo - 1, range.lo, range.hi, range.hi + 1]) if (value >= 0 && value <= 65535) ports.add(value);
		}
	}
	return { addresses: { 4: [...addresses[4]], 6: [...addresses[6]] }, ports: [...ports] };
}

describe('every output matches the same packets', () => {
	const random = rng(20261116);
	const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
	const describePacket = (p: Packet) => `IPv${p.family} protocol ${p.protocol} ${p.src}:${p.sport} to ${p.dst}:${p.dport}`;

	it('for random flows, at every boundary', () => {
		let captured = 0;
		let missed = 0;
		for (let round = 0; round < 300; round++) {
			const flows: FlowInput[] = [];
			for (let i = 1 + Math.floor(random() * 3); i > 0; i--) {
				const protocol = pick(PROTOCOLS);
				const hasPorts = protocol === 'tcp' || protocol === 'udp';
				const family = pick([4, 6] as const);
				const address = () => (random() < 0.15 ? 'any' : pick(ADDRESSES[family]));
				flows.push(flow(protocol, address(), hasPorts ? pick(PORTS) : '', address(), hasPorts ? pick(PORTS) : '', random() < 0.4));
			}
			const result = build(flows);
			expect(result.errors).toEqual([]);
			const tests = {
				'IOS-XE access list': iosTest(result),
				tcpdump: bpf(platform(result, 'Linux tcpdump').filter!),
				Wireshark: wireshark(platform(result, 'Wireshark').filter!),
			};
			const { addresses, ports } = boundaries(result.rules);
			for (let i = 0; i < 400; i++) {
				const family = pick([4, 6] as const);
				const protocol = pick([6, 17, 1, 58, 47]);
				const packet: Packet = { family, protocol, src: pick(addresses[family]), dst: pick(addresses[family]) };
				if (protocol === 6 || protocol === 17) Object.assign(packet, { sport: pick(ports), dport: pick(ports) });
				const expected = captures(result.rules, packet);
				if (expected) captured++;
				else missed++;
				for (const [name, test] of Object.entries(tests)) {
					if (test(packet) !== expected) throw new Error(`${name} ${expected ? 'misses' : 'captures'} ${describePacket(packet)} for ${JSON.stringify(flows)}`);
				}
			}
		}
		// The packets tried must fall on both sides, or the check proves nothing.
		expect(captured).toBeGreaterThan(5000);
		expect(missed).toBeGreaterThan(5000);
		// The Wireshark filter is tested on 120,000 decoded packets.
	}, 30_000);
});

describe('the address bar and the examples', () => {
	it('keeps flows through the address bar', () => {
		for (const example of EXAMPLES) expect(decodeFlows(encodeFlows(example.settings.flows))).toEqual(example.settings.flows);
		expect(encodeFlows(EXAMPLES[1].settings.flows)).toBe(
			'tcp 192.0.2.0/24 - 198.51.100.20 80.443_tcp 2001:db8:10::/64 - 2001:db8:20::20 443_udp any - 198.51.100.53 53 1_icmp 192.0.2.10 - 198.51.100.20 -',
		);
	});

	it('reads an empty end as any, and skips what it cannot read', () => {
		expect(encodeFlows([flow('tcp', '', '', ' 192.0.2.1 ', '80, 443')])).toBe('tcp any - 192.0.2.1 80.443');
		expect(decodeFlows('nonsense_tcp any - 192.0.2.1 80.443_gre a - b -')).toEqual([flow('tcp', 'any', '', '192.0.2.1', '80,443')]);
		expect(decodeFlows('')).toEqual([]);
	});

	it('reads at most the number of flows the page shows', () => {
		expect(decodeFlows(Array(MAX_FLOWS + 3).fill('tcp any - any 443').join('_'))).toHaveLength(MAX_FLOWS);
	});

	it('builds the simple example: one IPv4 capture', () => {
		const result = buildCapture(EXAMPLES[0].settings);
		expect(result.errors).toEqual([]);
		expect(result.rules).toHaveLength(2);
		expect(platform(result, 'Cisco IOS-XE').blocks).toHaveLength(4);
	});

	it('builds the complex example: a capture for each family', () => {
		const result = buildCapture(EXAMPLES[1].settings);
		expect(result.errors).toEqual([]);
		expect(blockText(platform(result, 'Cisco IOS-XE'), 'Filter, in configuration mode')).toBe(
			[
				'configure terminal',
				'ip access-list extended WEB4-FILTER',
				' permit tcp 192.0.2.0 0.0.0.255 host 198.51.100.20 eq 80',
				' permit tcp host 198.51.100.20 eq 80 192.0.2.0 0.0.0.255',
				' permit tcp 192.0.2.0 0.0.0.255 host 198.51.100.20 eq 443',
				' permit tcp host 198.51.100.20 eq 443 192.0.2.0 0.0.0.255',
				' permit udp any host 198.51.100.53 eq 53',
				' permit icmp host 192.0.2.10 host 198.51.100.20',
				' permit icmp host 198.51.100.20 host 192.0.2.10',
				'ipv6 access-list WEB6-FILTER',
				' permit tcp 2001:db8:10::/64 host 2001:db8:20::20 eq 443',
				' permit tcp host 2001:db8:20::20 eq 443 2001:db8:10::/64',
				'end',
			].join('\n'),
		);
		expect(blockText(platform(result, 'Cisco IOS-XE'), 'Set up and start (IPv4)')).toContain('monitor capture WEB4 limit duration 300 packets 5000');
		expect(platform(result, 'Linux tcpdump').blocks[0].text).toMatch(/^sudo timeout 300 tcpdump -i eth0 -nn -s 0 -c 5000 -w WEB\.pcap '/);
	});
});
