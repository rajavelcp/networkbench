import { describe, expect, it } from 'vitest';
import { testPacket } from '../src/lib/acl/analyze';
import { type Acl, parseConfig } from '../src/lib/acl/cisco';
import { SAMPLES } from '../src/lib/acl/examples';
import { MAX_FLOWS, flowLines, flowsSummary, flowsText, parseFlow, testFlow, testFlows } from '../src/lib/acl/flows';
import { handle } from '../src/lib/acl/report';
import { boxContains } from '../src/lib/acl/space';
import { trafficWords } from '../src/lib/acl/compare';
import { parseAddress } from '../src/lib/ip';

const acl = (...lines: string[]) => parseConfig(['ip access-list extended A', ...lines.map((l) => ` ${l}`)].join('\n'), 'ios').lists[0] as Acl;
const acl6 = (...lines: string[]) => parseConfig(['ipv6 access-list A6', ...lines.map((l) => ` ${l}`)].join('\n'), 'ios').lists[0] as Acl;
const read = (text: string) => {
	const flow = parseFlow(text);
	return typeof flow === 'string' ? flow : flow.boxes.map((b) => trafficWords(b, flow.family ?? 4).replace(' without ACK or RST', '')).join('; ');
};
const test = (list: Acl, text: string) => testFlows(list, flowLines(text))[0];
const short = (list: Acl, text: string) => {
	const { verdict, parts, pending } = test(list, text);
	return [verdict, parts.map((p) => `${p.action} ${list.entries[p.index].seq}`), pending.map((p) => list.entries[p.index].seq)];
};

describe('reading a flow', () => {
	it('reads the usual ways to write one', () => {
		const web = 'tcp from 10.1.1.5 to 192.0.2.10 port 443';
		for (const text of [
			'10.1.1.5 192.0.2.10 tcp 443',
			'tcp 10.1.1.5 -> 192.0.2.10:443',
			'10.1.1.5, 192.0.2.10, tcp/443',
			'10.1.1.5\t192.0.2.10\tTCP\t443',
			'10.1.1.5;192.0.2.10;443/tcp',
			'from 10.1.1.5 to 192.0.2.10 tcp https',
			'to 192.0.2.10 from 10.1.1.5 tcp 443',
			'permit tcp host 10.1.1.5 host 192.0.2.10 eq 443',
			'443 tcp 10.1.1.5/32 192.0.2.10/32',
			'"10.1.1.5","192.0.2.10","tcp","443"',
		])
			expect(read(text), text).toBe(web);
	});

	it('reads networks, lists and ranges of ports, and source ports', () => {
		expect(read('10.1.0.0/16 any udp 53, 123')).toBe('udp from 10.1.0.0/16 to any port 53; udp from 10.1.0.0/16 to any port 123');
		expect(read('10.1.0.0 255.255.0.0 192.0.2.0 0.0.0.255 tcp range 20 21')).toBe('tcp from 10.1.0.0/16 to 192.0.2.0/24 ports 20 to 21');
		expect(read('10.1.1.5 192.0.2.10 tcp 8000-8010')).toBe('tcp from 10.1.1.5 to 192.0.2.10 ports 8000 to 8010');
		expect(read('10.1.1.5 192.0.2.10 tcp 8000 - 8010, 8005, 8011')).toBe('tcp from 10.1.1.5 to 192.0.2.10 ports 8000 to 8011');
		expect(read('10.1.1.5 192.0.2.10 tcp/80, tcp/443')).toBe('tcp from 10.1.1.5 to 192.0.2.10 port 80; tcp from 10.1.1.5 to 192.0.2.10 port 443');
		expect(read('10.1.1.5 192.0.2.10 udp sport 500 dport 500')).toBe('udp from 10.1.1.5 port 500 to 192.0.2.10 port 500');
	});

	it('reads other protocols, ICMP types and a DSCP', () => {
		expect(read('10.1.1.5 192.0.2.10 icmp')).toBe('icmp from 10.1.1.5 to 192.0.2.10');
		expect(read('10.1.1.5 192.0.2.10 icmp ping')).toBe('icmp from 10.1.1.5 to 192.0.2.10 type 8');
		expect(read('10.1.1.5 192.0.2.10 icmp 3 4')).toBe('icmp from 10.1.1.5 to 192.0.2.10 type 3 code 4');
		expect(read('2001:db8::1 2001:db8:1::/64 icmp ping')).toBe('icmpv6 from 2001:db8::1 to 2001:db8:1::/64 type 128');
		expect(read('10.1.1.5 192.0.2.10 gre')).toBe('gre from 10.1.1.5 to 192.0.2.10');
		expect(read('10.1.1.5 192.0.2.10 protocol 112')).toBe('IP protocol 112 from 10.1.1.5 to 192.0.2.10');
		expect(read('10.1.1.5 192.0.2.10 udp 5060 dscp ef')).toBe('udp from 10.1.1.5 to 192.0.2.10 port 5060 DSCP 46');
	});

	it('says why it cannot read a line, and never guesses', () => {
		const wrong: [string, RegExp][] = [
			['10.1.1.5 192.0.2.10 443', /no protocol/],
			['10.1.1.5 192.0.2.10', /no protocol/],
			['10.1.1.5 tcp 443', /no destination/],
			['tcp 443', /no source/],
			['web01 192.0.2.10 tcp 443', /“web01” is not an address.*Host names are not looked up/],
			['10.1.1.5 10.1.1.6 192.0.2.10 tcp 443', /one address too many/],
			['10.1.1.5-10.1.1.9 192.0.2.10 tcp 443', /as one or more prefixes/],
			['10.1.1.5 192.0.2.10 tcp/80 udp/53', /two protocols/],
			['10.1.1.5 192.0.2.10 tcp/udp 53', /two protocols/],
			['10.1.1.5 2001:db8::1 tcp 443', /different IP versions/],
			['10.1.1.5 192.0.2.10 tcp 70000', /not a TCP port/],
			['10.1.1.5 192.0.2.10 tcp 443-80', /runs backwards/],
			['10.1.1.5 192.0.2.10 tcp 443 web traffic', /“web” is not a TCP port/],
			['10.1.1.5 192.0.2.10 gre 443', /Only tcp and udp have ports/],
			['10.1.1.5 192.0.2.10 udp 53 established', /only applies to TCP/],
			['10.1.1.5/33 192.0.2.10 tcp 443', /no prefix length/],
			['10.1.1.5 0.0.0.0 tcp 443', /Write “any”/],
			['deny tcp any any', /traffic to test/],
			['10.1.1.5 192.0.2.10 udp 53 dscp 99', /DSCP must be/],
			['Source Destination Port', /no source|not an address/],
		];
		for (const [text, reason] of wrong) expect(parseFlow(text), text).toMatch(reason);
	});

	it('passes over empty lines and comments, and keeps the line numbers', () => {
		expect(flowLines('# request 1\n\n10.1.1.5 any tcp 443 # web\r\n! end\nany any ip')).toEqual([{ line: 3, text: '10.1.1.5 any tcp 443' }, { line: 5, text: 'any any ip' }]);
	});

	it('says when a network had host bits', () => {
		expect(test(acl('permit ip any any'), '10.1.1.5/24 any tcp 443').notes).toEqual(['10.1.1.5/24 has host bits set, so its whole network is tested.']);
	});
});

describe('what a list does with a flow', () => {
	const list = acl('10 permit tcp 10.1.0.0 0.0.255.255 host 192.0.2.10 eq 443', '20 deny tcp any any eq 23', '30 permit udp any any eq 53', '40 permit tcp any any established');

	it('names the line that decides all of it', () => {
		expect(short(list, '10.1.0.0/16 192.0.2.10 tcp 443')).toEqual(['permit', ['permit 10'], []]);
		expect(short(list, '10.1.1.5 any tcp 23')).toEqual(['deny', ['deny 20'], []]);
		const end = test(list, '10.9.0.1 192.0.2.10 tcp 443');
		expect([end.verdict, list.entries[end.parts[0].index].implicit]).toEqual(['deny', true]);
	});

	it('says which part of a flow is permitted', () => {
		const { verdict, parts } = test(list, '10.0.0.0/15 192.0.2.10 tcp 443');
		expect(verdict).toBe('partly');
		expect(parts.map((p) => [p.action, p.traffic])).toEqual([['permit', ['tcp from 10.1.0.0/16 to 192.0.2.10 port 443']], ['deny', ['tcp from 10.0.0.0/16 to 192.0.2.10 port 443']]]);
		expect(short(list, '10.1.1.5 192.0.2.10 tcp 80, 443')[0]).toBe('partly');
	});

	it('takes a TCP flow for a new connection unless it says established', () => {
		expect(short(list, '192.0.2.10 10.9.0.1 tcp 50000')[0]).toBe('deny');
		expect(short(list, '192.0.2.10 10.9.0.1 tcp 50000 established')).toEqual(['permit', ['permit 40'], []]);
	});

	it('does not assume a source port', () => {
		expect(short(acl('10 permit udp any eq 53 any'), '192.0.2.53 10.1.1.5 udp')[0]).toBe('partly');
		expect(short(acl('10 permit udp any eq 53 any'), '192.0.2.53 10.1.1.5 udp sport 53')[0]).toBe('permit');
	});

	it('cannot tell where a line with a condition would decide the other way, and only there', () => {
		const timed = acl('10 permit tcp any any eq 22 time-range NIGHT', '20 deny tcp any any eq 22', '30 permit tcp any any');
		expect(short(timed, 'any any tcp 22')).toEqual(['cannot tell', ['deny 20'], [10]]);
		expect(short(timed, 'any any tcp 443')).toEqual(['permit', ['permit 30'], []]);
		expect(short(acl('10 permit tcp any any eq 22 time-range NIGHT', '20 permit tcp any any'), 'any any tcp 22')).toEqual(['permit', ['permit 20'], []]);
	});

	it('cannot tell where a line that was not analyzed could match', () => {
		const grouped = acl('10 permit tcp object-group GONE any eq 443', '20 permit udp any any');
		expect(short(grouped, 'any any tcp 443')).toEqual(['cannot tell', expect.any(Array), [10]]);
		expect(short(grouped, 'any any udp 53')).toEqual(['permit', ['permit 20'], []]);
	});

	it('needs the DSCP for a line that matches by it', () => {
		const voice = acl('10 permit udp any any dscp ef');
		expect(short(voice, 'any any udp 5060')[0]).toBe('cannot tell');
		expect(short(voice, 'any any udp 5060 dscp ef')[0]).toBe('permit');
		expect(short(voice, 'any any udp 5060 dscp 0')[0]).toBe('deny');
	});

	it('permits everything by an empty list, and tells the families apart', () => {
		const empty = parseConfig('ip access-list extended E\n remark nothing', 'ios').lists[0] as Acl;
		expect(test(empty, 'any any tcp 443').verdict).toBe('permit');
		expect(test(list, '2001:db8::1 any tcp 443')).toMatchObject({ verdict: 'not read', notes: ['This is an IPv6 flow and A is an IPv4 list.'] });
		expect(test(acl6('permit tcp any any eq 443'), '2001:db8::/32 any tcp 443').verdict).toBe('permit');
	});

	it('gives text for the change ticket', () => {
		const results = testFlows(list, flowLines('10.1.1.5 192.0.2.10 tcp 443\n10.1.1.5 192.0.2.10 tcp 22\nweb01 any tcp 1'));
		expect(flowsSummary(results)).toBe('1 permitted, 1 denied, 1 not read.');
		expect(flowsText(list, results)).toBe(
			'A: 1 permitted, 1 denied, 1 not read.\n\npermit: 10.1.1.5 192.0.2.10 tcp 443\n  seq 10: permit tcp 10.1.0.0 0.0.255.255 host 192.0.2.10 eq 443\ndeny: 10.1.1.5 192.0.2.10 tcp 22\n  The line the router adds at the end: deny ip any any\nnot read: web01 any tcp 1\n  “web01” is not an address, a protocol or a port this tool knows. Host names are not looked up.',
		);
	});

	it('goes through the worker’s handler, with a limit', () => {
		const ask = (flows: string, index = 0) => handle({ kind: 'flows', text: SAMPLES[0].config, platform: 'auto', list: index, flows });
		expect(ask('any 192.0.2.10 tcp 443')).toMatchObject({ kind: 'flows', results: [{ verdict: 'permit' }] });
		expect(ask('any any ip', 1).kind).toBe('error');
		expect(ask('any any ip\n'.repeat(MAX_FLOWS + 1)).kind).toBe('error');
	});
});

// The answer for a whole flow against first match, packet by packet.
describe('random flows', () => {
	it('agree with the packet test', () => {
		let seed = 20270101;
		const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
		const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
		const ENDS = ['any', 'host 10.0.0.1', '10.0.0.0 0.0.0.3', '10.0.0.0 0.0.0.1', '10.0.0.1 0.0.0.2'];
		const FLOW_ENDS = ['any', '10.0.0.1', '10.0.0.0/30', '10.0.0.2/31', '10.0.0.3'];
		const SRC = ['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3', '192.0.2.1'].map((a) => parseAddress(a)!.value);
		const line = () => {
			const proto = pick(['ip', 'tcp', 'tcp', 'udp', 'icmp']);
			const ported = proto === 'tcp' || proto === 'udp';
			return [pick(['permit', 'deny']), proto, pick(ENDS), ported && next() < 0.2 ? 'eq 22' : '', pick(ENDS), ported ? pick(['', 'eq 22', 'range 22 80', 'neq 22', 'gt 79']) : '', proto === 'tcp' && next() < 0.2 ? 'established' : '', next() < 0.15 ? 'dscp ef' : '', next() < 0.1 ? 'time-range T' : ''].filter(Boolean).join(' ');
		};
		const seen: Record<string, number> = {};
		for (let n = 0; n < 1500; n++) {
			const lines = Array.from({ length: 1 + Math.floor(next() * 6) }, line);
			const list = acl(...lines);
			const proto = pick(['ip', 'tcp', 'tcp', 'udp', 'icmp']);
			const text = [pick(FLOW_ENDS), pick(FLOW_ENDS), proto, proto === 'tcp' || proto === 'udp' ? pick(['', '22', '22, 80', '20-79']) : '', proto === 'tcp' && next() < 0.2 ? 'established' : '', next() < 0.4 ? `dscp ${pick(['ef', '0'])}` : ''].join(' ');
			const flow = parseFlow(text);
			if (typeof flow === 'string') throw new Error(`${text}: ${flow}`);
			const { verdict, parts } = testFlow(list, flow);
			seen[verdict] = (seen[verdict] ?? 0) + 1;
			const sure = new Set<string>();
			const possible = new Set<string>();
			for (const src of SRC)
				for (const dst of SRC)
					for (const [protocol, sport, dport] of [...[6, 17].flatMap((p) => [22, 50000].flatMap((s) => [20, 22, 23, 79, 80, 81].map((d) => [p, s, d]))), [1, 0, 0], [47, 0, 0]])
						for (const est of protocol === 6 ? [0, 1] : [0])
							for (const dscp of [0, 46]) {
								if (!flow.boxes.some((b) => boxContains(b, { proto: protocol, src, dst, sport, dport, icmp: 0, est, dscp, cos: 0 }))) continue;
								const r = testPacket(list, { family: 4, protocol, src, dst, sport, dport, icmpType: 0, icmpCode: 0, established: est === 1, ...(flow.dscp ? { dscp } : {}) });
								const action = list.entries[r.decided].action;
								sure.add(action);
								possible.add(action);
								for (const i of r.conditional) possible.add(list.entries[i].action);
								expect(parts.some((p) => p.index === r.decided), `${lines.join(' | ')} <= ${text}`).toBe(true);
							}
			const context = `${lines.join(' | ')} <= ${text}: ${verdict}`;
			if (verdict === 'permit' || verdict === 'deny') expect([...possible], context).toEqual([verdict]);
			else if (verdict === 'partly') expect(sure.size, context).toBe(2);
			else expect(possible.size, context).toBe(2);
		}
		for (const verdict of ['permit', 'deny', 'partly', 'cannot tell']) expect(seen[verdict], verdict).toBeGreaterThan(50);
	}, 60_000);
});
