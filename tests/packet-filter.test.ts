import { describe, expect, it } from 'vitest';
import { decodePacket } from '../src/lib/packet';
import * as examples from '../src/lib/packet-examples';
import { exampleById } from '../src/lib/packet-examples';
import { bytes, dot1q, ethernet, icmp, ipv4, ipv6, tcp, u16, udp, vxlan } from '../src/lib/packet-build';
import { DECODER_FIELDS, FIELDS, type Node, SUPPORTED_PROTOCOLS, describeFilter, hitWords, packetFacts, parseFilter, testPacket } from '../src/lib/packet-filter';

const A = '00:00:5e:00:53:0a';
const B = '00:00:5e:00:53:01';

const parse = (text: string): Node => {
	const parsed = parseFilter(text);
	if (!parsed.ok) throw new Error(`${text}: ${parsed.error}`);
	return parsed.filter;
};
const error = (text: string) => {
	const parsed = parseFilter(text);
	if (parsed.ok) throw new Error(`${text} was read`);
	return parsed;
};
const match = (text: string, packet: Uint8Array | number[], number?: number) => testPacket(parse(text), decodePacket(Uint8Array.from(packet)), number).match;

const web = ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 6 }, tcp(51000, 443, { flags: 0x02 })));
const web6 = ethernet(B, A, 0x86dd, ipv6({ src: '2001:db8::10', dst: '2001:db8:1::20', next: 6 }, tcp(51000, 443, { flags: 0x12 })));
const tagged = ethernet(B, A, 0x8100, dot1q(110, 0x0800, ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 17 }, udp(5000, 5001, [1, 2, 3, 4]))));
// A VXLAN packet whose inner frame carries the web SYN: outer 203.0.113.1 → 203.0.113.2.
const tunnel = ethernet(B, A, 0x0800, ipv4({ src: '203.0.113.1', dst: '203.0.113.2', proto: 17 }, udp(52011, 4789, vxlan(10100, web))));

const mirror = (gre: number[]) => ethernet(B, A, 0x0800, ipv4({ src: '203.0.113.1', dst: '203.0.113.2', proto: 47 }, [...gre, ...web]));

describe('ERSPAN', () => {
	it('matches type I, which has no header, and type II', () => {
		for (const gre of [[0, 0, 0x88, 0xbe], [0x10, 0, 0x88, 0xbe, 0, 0, 0, 1, 0x10, 20, 0, 10, 0, 0, 0, 3]]) {
			expect(match('erspan', mirror(gre))).toBe(true);
			expect(match('tcp.dstport == 443', mirror(gre))).toBe(true);
		}
		expect(match('erspan', mirror([0, 0, 0x65, 0x58]))).toBe(false);
	});
});

describe('reading a filter', () => {
	it('takes the word and symbol forms alike', () => {
		expect(parse('ip.src == 192.0.2.1 and tcp.port eq 443')).toEqual(parse('ip.src==192.0.2.1 && tcp.port == 443'));
		expect(parse('not tcp or udp')).toEqual(parse('!tcp || udp'));
		expect(parse('tcp.port ne 80')).toEqual(parse('tcp.port != 80'));
		expect(parse('tcp.port any_ne 80')).toEqual(parse('tcp.port ~= 80'));
		expect(parse('tcp.port !== 80')).toEqual(parse('tcp.port ~= 80'));
	});

	it('binds not tighter than and, and and tighter than or', () => {
		expect(parse('arp or tcp and not udp')).toEqual({
			k: 'or',
			items: [
				{ k: 'test', name: 'arp', proto: true, op: 'present', values: [] },
				{
					k: 'and',
					items: [
						{ k: 'test', name: 'tcp', proto: true, op: 'present', values: [] },
						{ k: 'not', item: { k: 'test', name: 'udp', proto: true, op: 'present', values: [] } },
					],
				},
			],
		});
	});

	it('reads sets with ranges, the layer operator, and every kind of value', () => {
		expect(match('tcp.dstport in {80, 443, 8000..8080}', web)).toBe(true);
		expect(match('tcp.dstport in {80, 8000..8080}', web)).toBe(false);
		expect(match('ip.src#1 == 192.0.2.10', web)).toBe(true);
		expect(match('eth.src == 00-00-5e-00-53-0a', web)).toBe(true);
		expect(match('eth.src == 0000.5e00.530a', web)).toBe(true);
		expect(match('eth.type == 0x0800', web)).toBe(true);
		expect(match('tcp.flags.syn == true', web)).toBe(true);
		expect(match('ipv6.dst == 2001:db8:1::/48', web6)).toBe(true);
		expect(match('ip.dst >= 198.51.100.20 and ip.dst < 198.51.100.21', web)).toBe(true);
	});

	it('points at what it cannot read, and says why', () => {
		expect(error('ip.src == 192.0.2.1 and')).toMatchObject({ error: 'The filter ends too soon.' });
		expect(error('(tcp')).toMatchObject({ error: 'A “(” is not closed.', start: 0 });
		expect(error('tcp)')).toMatchObject({ error: 'This “)” has no “(” before it.', start: 3, end: 4 });
		expect(error('tcp udp')).toMatchObject({ error: 'Join tests with and or or.', start: 4, end: 7 });
		expect(error('tcp.port in {80 443}')).toMatchObject({ error: 'Put a comma between the members of a set, as Wireshark 4.0 and later require: {80, 443}.' });
		expect(error('tcp.port == 010').error).toContain('as octal');
		expect(error('tcp.port == 70000').error).toBe('tcp.port is at most 65535.');
		expect(error('ip.src == 10.0.0.0/33').error).toBe('The prefix length is 0 to 32.');
		expect(error('ip.src == 2001:db8::1').error).toContain('IPv4 address');
		expect(error('ip.src == router1').error).toContain('Wireshark would look “router1” up in DNS');
		expect(error('dns.qry.name == example.com').error).toContain('double quotes');
		expect(error('tcp.port == "443"').error).toBe('Write the value without quotes.');
		expect(error('tcp.flags.syn == 2').error).toBe('tcp.flags.syn is a flag: compare it with 1 or 0.');
		expect(error('ip.src < 10.0.0.0/8').error).toBe('A prefix goes only with ==, !=, ~= or ===.');
		expect(error('ip == 1').error).toBe('Compare a field of ip, such as ip.src, not the protocol itself.');
		expect(error('192.0.2.1').error).toBe('A filter starts with a field or protocol: ip.addr == 192.0.2.1, for one.');
	});

	it('refuses what it does not support, never half-applying it', () => {
		expect(error('tcp.stream eq 1').error).toContain('numbers each conversation itself');
		expect(error('tcp.analysis.retransmission').error).toContain('one packet at a time');
		expect(error('frame.len > 1000').error).toContain('length on the wire');
		expect(error('_ws.col.info contains "x"').error).toContain('columns and expert notes');
		expect(error('tls.handshake.type == 1').error).toContain('reassembling TCP');
		expect(error('ip.flags.df == 1').error).toBe('“ip.flags.df” is not a field this filter reads. Of ip, it reads ip.src, ip.dst, ip.addr, ip.proto, ip.ttl and ip.dsfield.dscp.');
		expect(error('http').error).toContain('reassembling TCP');
		expect(error('ospf').error).toBe('“ospf” is not a field or protocol this filter reads.');
		expect(error('host 192.0.2.1').error).toContain('tcpdump’s capture filter syntax');
		expect(error('tcp AND udp').error).toBe('Write “and” in lower case.');
		expect(error('dns.qry.name contains "example"').error).toContain('“contains” is not supported here');
		expect(error('dns.qry.name matches "ex.*"').error).toContain('“matches” is not supported here');
		expect(error('tcp.port xor udp').error).toContain('“xor” is not supported here');
		expect(error('ip.src == ip.dst').error).toContain('Comparing one field with another');
		expect(error('len(ip.src) == 4').error).toBe('Functions are not supported here.');
		expect(error('ip.src[0:2] == 0a:00').error).toBe('Slices are not supported here.');
		expect(error('ip.src#[1-2] == 192.0.2.1').error).toContain('Layer ranges');
		expect(error('tcp.port not in {80, 443}').error).toBe('Write it as not (tcp.port in {…}).');
		expect(error('tcp.port + 1 == 444').error).toBe('Arithmetic is not supported here.');
		expect(error('').error).toBe('The filter is empty.');
	});

	it('knows a field for every protocol it names, and a protocol for every field', () => {
		for (const [name, info] of Object.entries(FIELDS)) if (info.proto !== 'frame') expect(SUPPORTED_PROTOCOLS, name).toContain(info.proto);
	});
});

describe('matching as Wireshark does', () => {
	it('matches a field in any header without #, and in one header with it', () => {
		expect(match('ip.src == 192.0.2.10', tunnel)).toBe(true);
		expect(match('ip.src#1 == 192.0.2.10', tunnel)).toBe(false);
		expect(match('ip.src#2 == 192.0.2.10', tunnel)).toBe(true);
		expect(match('ip.src#3 == 192.0.2.10', tunnel)).toBe(false);
		expect(match('eth#2', tunnel)).toBe(true);
		expect(match('tcp.dstport == 443 and vxlan.vni == 10100', tunnel)).toBe(true);
	});

	it('reads != as no header equal, ~= as some header different, === as every header equal', () => {
		// The tunnel has 203.0.113.1 outside and 192.0.2.10 inside.
		expect(match('ip.src != 192.0.2.10', tunnel)).toBe(false);
		expect(match('ip.src ~= 192.0.2.10', tunnel)).toBe(true);
		expect(match('ip.src === 192.0.2.10', tunnel)).toBe(false);
		expect(match('ip.src === 192.0.2.10', web)).toBe(true);
		expect(match('ip.src != 203.0.113.9', tunnel)).toBe(true);
		// A packet without the field matches none of them, != included: checked in Wireshark on
		// 2026-12-10, where tcp.port != 443 left out the UDP, ICMP and ARP packets.
		expect(match('ip.src != 192.0.2.10', web6)).toBe(false);
		expect(match('not ip.src == 192.0.2.10', web6)).toBe(true);
		expect(match('ip.src ~= 192.0.2.10', web6)).toBe(false);
		expect(match('ip.src === 192.0.2.10', web6)).toBe(false);
	});

	it('reads ip.addr and tcp.port as either end', () => {
		expect(match('ip.addr == 198.51.100.20 and tcp.port == 51000', web)).toBe(true);
		expect(match('ip.addr != 198.51.100.20', web)).toBe(false);
	});

	it('tests a bare field for presence, so a flag matches set or not', () => {
		const ack = ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 6 }, tcp(51000, 443, { flags: 0x10 })));
		expect(match('tcp.flags.syn', ack)).toBe(true);
		expect(match('tcp.flags.syn == 1', ack)).toBe(false);
		expect(match('tcp.flags.ack == 1 and not tcp.flags.syn == 1', ack)).toBe(true);
	});

	it('reads the VLAN tag, the DSCP and the packet number', () => {
		expect(match('vlan.id == 110 and udp.dstport == 5001', tagged)).toBe(true);
		expect(match('vlan', web)).toBe(false);
		expect(match('frame.number == 3', web, 3)).toBe(true);
		expect(match('frame.number == 3', web)).toBe(null);
		expect(match('ip.dsfield.dscp == 46', ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 17, dscp: 46 }, udp(1, 2, []))))).toBe(true);
	});

	it('reads the header an ICMP error quotes as its own layer', () => {
		const [probe, error] = exampleById('traceroute')!.packets;
		expect(match('udp.dstport == 33434', probe)).toBe(true);
		expect(match('udp.dstport == 33434', error)).toBe(true);
		expect(match('ip.dst == 203.0.113.5', error)).toBe(true);
		expect(match('ip.dst#1 == 203.0.113.5', error)).toBe(false);
		const result = testPacket(parse('ip.dst == 203.0.113.5'), decodePacket(error));
		expect(result.hits.map(hitWords)).toEqual(['destination address 203.0.113.5, in the IPv4 header quoted in an ICMP error']);
	});

	it('reads DNS names and flags from the bytes', () => {
		const [query, answer] = exampleById('dns')!.packets;
		const name = testPacket(parse('dns.flags.response == 0'), decodePacket(query));
		expect(name.match).toBe(true);
		expect(match('dns.flags.response == 1', answer)).toBe(true);
		const facts = packetFacts(decodePacket(query));
		const dns = facts.entries.find((e) => 'proto' in e && e.proto === 'dns');
		const [qname] = (dns as { values: Map<string, string[]> }).values.get('dns.qry.name')!;
		expect(match(`dns.qry.name == "${qname}"`, query)).toBe(true);
		expect(match(`dns.qry.name == "${qname.toUpperCase()}"`, query)).toBe(false);
	});
});

describe('saying where a match came from', () => {
	it('names the outer and inner headers of a tunnel', () => {
		const result = testPacket(parse('ip.addr == 192.0.2.0/24 or ip.addr == 203.0.113.2'), decodePacket(bytes(tunnel)));
		expect(result.match).toBe(true);
		expect(result.hits.map(hitWords)).toEqual(['source or destination address 192.0.2.10, in the inner IPv4 header', 'source or destination address 203.0.113.2, in the outer IPv4 header']);
		expect(result.hits.map((h) => h.nth)).toEqual([2, 1]);
	});

	it('shows nothing for a packet that does not match, or matches through a negation', () => {
		expect(testPacket(parse('udp'), decodePacket(bytes(web))).hits).toEqual([]);
		expect(testPacket(parse('not udp'), decodePacket(bytes(web))).hits).toEqual([]);
	});
});

describe('cannot tell, never a guess', () => {
	it('when a header is cut short', () => {
		const cut = bytes(web).slice(0, 14 + 10);
		const result = testPacket(parse('ip.src == 192.0.2.10'), decodePacket(cut));
		expect(result.match).toBe(null);
		expect(result.reasons).toEqual(['The IPv4 header is cut short in this capture, so what Wireshark reads from it cannot be told.']);
		// The header is there, so a test for the protocol alone is answered.
		expect(match('ip', cut)).toBe(true);
		// Something else decides it either way.
		expect(match('ip.src == 192.0.2.10 and udp', cut)).toBe(false);
		expect(match('ip.src == 192.0.2.10 or eth', cut)).toBe(true);
	});

	it('but reads a cut TCP header as far as its bytes go, as Wireshark does', () => {
		// 10 bytes of TCP: the ports, and no flags.
		const cut = bytes(web).slice(0, 14 + 20 + 10);
		expect(match('tcp.dstport == 443', cut)).toBe(true);
		expect(match('tcp.flags.syn', cut)).toBe(false);
		expect(match('tcp.flags.ack == 1', cut)).toBe(false);
		// The match names no decoder field: the decoder lists none for a cut header.
		expect(testPacket(parse('tcp.dstport == 443'), decodePacket(cut)).hits[0].decoderField).toBeUndefined();
	});

	it('inside a fragment', () => {
		const first = ethernet(B, A, 0x0800, [...ipv4({ src: '192.0.2.10', dst: '198.51.100.20', proto: 6, df: false }, tcp(51000, 443, { flags: 0x18 }, Array(40).fill(0)))]);
		first[14 + 6] |= 0x20;
		const result = testPacket(parse('tcp.port == 443'), decodePacket(Uint8Array.from(first)));
		expect(result.match).toBe(null);
		expect(result.reasons[0]).toContain('This packet is a fragment.');
		expect(match('ip.src == 192.0.2.10', first)).toBe(true);
	});

	it('when Wireshark would pick another protocol by the lower port', () => {
		// To 4789 from 3000: this decoder reads VXLAN; Wireshark tries port 3000 first.
		const low = ethernet(B, A, 0x0800, ipv4({ src: '203.0.113.1', dst: '203.0.113.2', proto: 17 }, udp(3000, 4789, vxlan(10100, web))));
		expect(match('vxlan', low)).toBe(null);
		expect(match('udp.dstport == 4789', low)).toBe(true);
		// From 4789 to a high port: Wireshark reads VXLAN, this decoder does not.
		const back = ethernet(B, A, 0x0800, ipv4({ src: '203.0.113.2', dst: '203.0.113.1', proto: 17 }, udp(4789, 52011, vxlan(10100, web))));
		expect(match('vxlan', back)).toBe(null);
		expect(match('vxlan', tunnel)).toBe(true);
		// An empty UDP payload carries nothing for either to read.
		expect(match('dns', ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.1', dst: '192.0.2.2', proto: 17 }, udp(0, 53, []))))).toBe(false);
	});

	it('for DNS over TCP, which this decoder does not read', () => {
		const zone = ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '192.0.2.53', proto: 6 }, tcp(51000, 53, { flags: 0x18 }, [...u16(12), ...Array(12).fill(0)])));
		expect(match('dns', zone)).toBe(null);
		expect(match('tcp.dstport == 53', zone)).toBe(true);
		expect(match('dns', ethernet(B, A, 0x0800, ipv4({ src: '192.0.2.10', dst: '192.0.2.53', proto: 6 }, tcp(51000, 53, { flags: 0x02 }))))).toBe(false);
	});

	it('for an ICMP error’s quoted header, cut at 8 bytes of TCP: the ports, no flags', () => {
		// Checked in Wireshark on 2026-12-10: tcp.flags.syn left out such an error.
		const [error] = exampleById('mtu')!.packets;
		expect(match('tcp.dstport == 443', error)).toBe(true);
		expect(match('tcp.srcport == 51514', error)).toBe(true);
		expect(match('tcp.flags.syn', error)).toBe(false);
		expect(match('tcp', error)).toBe(true);
	});
});

describe('the plain-words reading', () => {
	const read = (text: string) => describeFilter(parse(text));

	it('says each test with its header, and the grouping in words', () => {
		expect(read('ip.addr == 10.0.0.0/8 and tcp.dstport == 443').text).toBe(
			'Shows each packet that has an IPv4 header with a source or destination address in 10.0.0.0/8, and has a TCP header with a destination port of 443.',
		);
		expect(read('arp or (udp and not dns)').text).toBe('Shows each packet that either has an ARP message, or (has a UDP header, and has no DNS message).');
		expect(read('not (tcp.port == 22 or tcp.port == 23)').text).toBe(
			'Shows each packet that has no TCP header with a source or destination port of 22, and has no TCP header with a source or destination port of 23.',
		);
		expect(read('ip.src#2 == 192.0.2.10').text).toBe('Shows each packet that has a second IPv4 header with a source address of 192.0.2.10.');
		expect(read('tcp.dstport in {80, 443, 8000..8080}').text).toBe('Shows each packet that has a TCP header with a destination port of 80, 443 or 8000 to 8080.');
		expect(read('tcp.flags.syn == 1 and tcp.flags.ack == 0').text).toBe('Shows each packet that has a TCP header with the SYN flag set, and has a TCP header with the ACK flag clear.');
		expect(read('tcp.srcport >= 1024').text).toBe('Shows each packet that has a TCP header with a source port of 1024 or more.');
		expect(read('ip.src ~= 10.0.0.0/8').text).toBe('Shows each packet that has an IPv4 header with a source address outside 10.0.0.0/8.');
		expect(read('eth.type == 0x86dd').text).toBe('Shows each packet that has an Ethernet header with an EtherType of 0x86dd.');
		expect(read('dns.qry.name == "example.com"').text).toBe('Shows each packet that has a DNS message with a query name of “example.com”.');
		expect(read('ip.src === 192.0.2.1').text).toBe('Shows each packet that has an IPv4 header, and every source address in its IPv4 headers is 192.0.2.1.');
		expect(read('frame.number <= 10').text).toBe('Shows each packet that is packet number 10 or less.');
	});

	it('reads != as the field there and no header with that value, and says what Wireshark does with it', () => {
		const reading = read('ip.addr != 192.0.2.1');
		expect(reading.text).toBe('Shows each packet that has an IPv4 header, and has no IPv4 header with a source or destination address of 192.0.2.1.');
		expect(reading.notes).toContain(
			'“!=” shows a packet that has the field and no header with that value; a packet without the field is not shown, as in Wireshark. To show those too, write “not” and “==”, as in not ip.addr == ….',
		);
		expect(read('udp or tcp.port != 443').text).toBe('Shows each packet that either has a UDP header, or (has a TCP header, and has no TCP header with a source or destination port of 443).');
		expect(read('not tcp.port != 443').text).toBe('Shows each packet that either has no TCP header, or has a TCP header with a source or destination port of 443.');
		expect(read('frame.number != 3').text).toBe('Shows each packet that is not packet number 3.');
	});

	it('warns that a bare flag is every TCP packet', () => {
		const reading = read('tcp.flags.syn');
		expect(reading.text).toBe('Shows each packet that has a TCP header.');
		expect(reading.notes).toContain('“tcp.flags.syn” on its own asks only whether the field is there, and every TCP header not cut short has it, set or not. To show packets with the flag set, write tcp.flags.syn == 1.');
	});

	it('explains the layers only when a test has no #', () => {
		expect(read('ip.src#1 == 192.0.2.1').notes).toEqual([]);
		expect(read('ip.src == 192.0.2.1').notes[0]).toContain('Add #1, #2 and so on to pick one');
	});

	it('uses curly quotes and apostrophes only', () => {
		const filters = ['ip.addr != 192.0.2.1', 'tcp.flags.syn', 'dns.qry.name == "a"', 'eth.addr == 00:00:5e:00:53:01 or vlan.id in {1, 2..5}'];
		for (const f of filters) {
			const { text, notes } = read(f);
			for (const line of [text, ...notes]) expect(line).not.toMatch(/['"]/);
		}
	});
});

describe('the decoder gives every field', () => {
	it('so no field can silently never match', () => {
		const { PACKET_EXAMPLES } = examples;
		const seen = new Set<string>();
		const packets = [...PACKET_EXAMPLES.flatMap((e) => e.packets), bytes(tagged), bytes(web), bytes(tunnel)];
		for (const packet of packets) {
			for (const entry of packetFacts(decodePacket(packet)).entries) {
				if (!('proto' in entry)) continue;
				seen.add(entry.proto);
				for (const [name, values] of entry.values ?? []) if (values?.length) seen.add(name);
			}
		}
		const missing = [...Object.keys(FIELDS).filter((f) => f !== 'frame.number'), ...SUPPORTED_PROTOCOLS].filter((name) => !seen.has(name));
		expect(missing).toEqual([]);
	});
});

describe('the decoder field of each match', () => {
	it('exists in the layer, for every field in every packet', () => {
		const packets = [...examples.PACKET_EXAMPLES.flatMap((e) => e.packets), bytes(tagged), bytes(web), bytes(tunnel)];
		const missing = new Set<string>();
		for (const name of Object.keys(FIELDS)) if (name !== 'frame.number' && !DECODER_FIELDS[name]) missing.add(name);
		for (const packet of packets) {
			const decoded = decodePacket(packet);
			for (const entry of packetFacts(decoded).entries) {
				// A cut header's fields are read from its bytes; the decoder lists none of them.
				if (!('proto' in entry) || !entry.values || entry.cut) continue;
				const fields = decoded.layers[entry.layer].fields.map((f) => f.name);
				for (const [name, values] of entry.values) {
					const names = DECODER_FIELDS[name];
					// dns.qry.name: the decoder shows the first question, when it reads one.
					const shown = name === 'dns.qry.name' ? values?.slice(0, 1) : values;
					shown?.forEach((_, i) => {
						const field = names.length > 1 ? names[i] : names[0];
						if (!fields.includes(field)) missing.add(`${name} as ${field} in ${decoded.layers[entry.layer].name}`);
					});
				}
			}
		}
		expect([...missing]).toEqual([]);
	});

	it('is named on each hit', () => {
		const result = testPacket(parse('ip.addr == 198.51.100.20 or tcp.port == 51000 or tcp'), decodePacket(bytes(web)));
		expect(result.hits.map((h) => [h.field, h.decoderField])).toEqual([
			['ip.addr', 'Destination'],
			['tcp.port', 'Source port'],
			['tcp', undefined],
		]);
	});
});

describe('the example captures', () => {
	// Which packets of each example a filter shows, numbered from 1.
	const shown = (id: string, text: string) =>
		exampleById(id)!
			.packets.map((p, i) => [i + 1, testPacket(parse(text), decodePacket(p), i + 1).match] as const)
			.filter(([, m]) => m)
			.map(([n]) => n);

	it('pick out a direction, a header and a reply', () => {
		expect(shown('ping', 'icmp.type == 0')).toEqual([2]);
		expect(shown('tcp', 'tcp.flags.syn == 1 and tcp.flags.ack == 1')).toEqual([2]);
		expect(shown('dns', 'dns.flags.response == 1')).toEqual([2]);
		expect(shown('vxlan', 'vxlan.vni == 10100 and icmp.type == 8')).toEqual([1]);
		expect(shown('arp', 'arp and eth.dst == ff:ff:ff:ff:ff:ff')).toEqual([1]);
		expect(shown('ping6', 'icmpv6.type == 129 and ipv6.hlim < 64')).toEqual([2]);
	});
});
