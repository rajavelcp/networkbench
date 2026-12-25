import { describe, expect, it } from 'vitest';
import { type Packet, testPacket } from '../src/lib/acl/analyze';
import { type Acl, parseConfig } from '../src/lib/acl/cisco';
import { changeWords, compareAcls, comparisonText, pairLists, trafficWords, verdict } from '../src/lib/acl/compare';
import { SAMPLES } from '../src/lib/acl/examples';
import { handle } from '../src/lib/acl/report';
import { type Box, boxContains } from '../src/lib/acl/space';
import { parseAddress } from '../src/lib/ip';

const ip = (s: string) => parseAddress(s)!.value;
const acl = (...lines: string[]) => parseConfig(['ip access-list extended A', ...lines.map((l) => ` ${l}`)].join('\n'), 'ios').lists[0] as Acl;
const words = (before: string[], after: string[]) => compareAcls(acl(...before), acl(...after)).changes.map((c) => `${c.now}: ${c.traffic.map((b) => trafficWords(b, 4)).join('; ')}`);

describe('comparing two versions of an access list', () => {
	it('names the traffic a new line permits, and the line that denied it', () => {
		const c = compareAcls(acl('10 permit tcp any host 192.0.2.10 eq 443'), acl('10 permit tcp any host 192.0.2.10 eq 443', '20 permit udp 10.0.0.0 0.255.255.255 any eq 53'));
		expect(c.changes).toHaveLength(1);
		expect(comparisonText(c)).toBe(
			'A: Some traffic is newly permitted; none is newly denied.\n\nNow permitted:\n- udp from 10.0.0.0/8 to any port 53\nBefore, by the hidden “deny ip any any”\nNow, by “20 permit udp 10.0.0.0 0.255.255.255 any eq 53”',
		);
	});

	it('leaves out traffic an earlier line already decides', () => {
		expect(words(['permit tcp any any eq 443'], ['permit tcp any any range 440 445'])).toEqual(['permit: tcp from any to any ports 440 to 442; tcp from any to any ports 444 to 445']);
		expect(words(['deny ip host 10.0.0.1 any', 'permit ip any any'], ['permit ip any any'])).toEqual(['permit: ip from 10.0.0.1 to any']);
	});

	it('says traffic with a hole in it as one line with an exception', () => {
		const c = compareAcls(acl('permit tcp 10.0.0.0 0.255.255.255 any'), acl('permit tcp 10.0.0.0 0.255.255.255 any', 'permit tcp any any eq 8443'));
		expect(changeWords(c.changes[0], 4)).toEqual({ traffic: ['tcp from any to any port 8443'], except: ['tcp from 10.0.0.0/8 to any port 8443'] });
	});

	it('finds what a changed order does', () => {
		expect(words(['deny tcp any any eq 23', 'permit tcp any any'], ['permit tcp any any', 'deny tcp any any eq 23'])).toEqual(['permit: tcp from any to any port 23']);
	});

	it('finds no change in a list written another way', () => {
		const c = compareAcls(acl('permit ip 10.0.0.0 0.0.0.255 any', 'permit ip 10.0.1.0 0.0.0.255 any'), acl('permit tcp 10.0.0.0 0.0.1.255 any', 'permit ip 10.0.0.0 0.0.1.255 any', 'deny ip any any'));
		expect(c.changes).toEqual([]);
		expect(verdict(c)).toBe('Both versions permit and deny the same traffic.');
	});

	it('finds no change between a sample and itself', () => {
		for (const s of SAMPLES) {
			const r = handle({ kind: 'compare', before: s.config, after: s.config, platform: 'auto' });
			expect(r.kind === 'compared' && r.comparisons.length > 0 && r.comparisons.every((c) => !c.changes.length)).toBe(true);
		}
	});

	it('names lines it cannot decide by, and whether the other version has them', () => {
		const c = compareAcls(acl('10 deny ip any any fragments', '20 permit ip any any'), acl('5 deny ip any any fragments', '10 permit tcp any any time-range W', '20 permit ip any any'));
		expect(c.changes).toEqual([]);
		expect(c.leftOut.map((l) => [l.version, l.index, l.changed])).toEqual([['before', 0, false], ['after', 1, true]]);
		expect(verdict(c)).toBe('Both versions permit and deny the same traffic. This leaves out the lines named below, so check them by hand.');
	});

	it('pairs lists by name, or one list on each side whatever its name', () => {
		const lists = (text: string) => parseConfig(text, 'ios').lists;
		const named = (name: string) => `ip access-list extended ${name}\n permit ip any any\n`;
		expect(pairLists(lists(named('OLD')), lists(named('NEW'))).pairs).toHaveLength(1);
		const p = pairLists(lists(named('A') + named('B')), lists(`${named('B')}${named('C')}ip prefix-list P permit 10.0.0.0/8`));
		expect([p.pairs.map(([x]) => x.name), p.removed, p.added, p.prefixLists]).toEqual([['B'], ['A'], ['C'], true]);
	});

	it('refuses another platform and says which version', () => {
		const r = handle({ kind: 'compare', before: 'ip access-list extended A\n permit ip any any', after: 'set firewall family inet filter A term 1 then accept', platform: 'auto' });
		expect(r.kind === 'refused' && r.message).toMatch(/^The new version looks like Juniper Junos/);
	});

	it('describes IPv6, ICMP, wildcards, DSCP and established', () => {
		const say = (line: string) => trafficWords(acl(line).entries[0].boxes![0], 4);
		expect(say('permit icmp any any echo')).toMatch(/^icmp from any to any type 8/);
		expect(say('permit ip 10.0.0.0 0.0.255.0 any dscp ef')).toBe('ip from 10.0.0.0 0.0.255.0 to any DSCP 46');
		expect(say('permit tcp any eq 179 any established')).toBe('tcp from any port 179 to any with ACK or RST set');
		const six = parseConfig('ipv6 access-list S\n permit tcp 2001:db8::/32 any eq 22', 'ios').lists[0] as Acl;
		expect(trafficWords(six.entries[0].boxes![0], 6)).toBe('tcp from 2001:db8::/32 to any port 22');
	});
});

describe('lines that never reach the list', () => {
	it('names a new line the router refuses, as it changes nothing', () => {
		const list = 'ip access-list extended X\n 10 permit ip any any';
		const result = handle({ kind: 'compare', before: list, after: `${list}\n 10 deny tcp any any eq 23`, platform: 'auto' });
		if (result.kind !== 'compared') throw new Error(result.kind);
		expect(result.comparisons[0].changes).toEqual([]);
		expect(comparisonText(result.comparisons[0])).toMatch(/has no effect\. Sequence number 10 is already used/);
	});

	it('compares a list without lines as one that permits everything', () => {
		const result = handle({ kind: 'compare', before: 'ip access-list extended X', after: 'ip access-list extended X\n permit tcp any any', platform: 'auto' });
		if (result.kind !== 'compared') throw new Error(result.kind);
		expect(result.comparisons[0].changes.map((c) => c.now)).toEqual(['deny']);
		expect(comparisonText(result.comparisons[0])).toMatch(/Before, by having no lines/);
	});
});

describe('the comparison agrees with brute force', () => {
	const ADDRESSES = ['any', 'host 10.0.0.1', '10.0.0.0 0.0.0.1', '10.0.0.0 0.0.0.3', '10.0.0.1 0.0.0.2'];
	const PORTS = ['', 'eq 22', 'eq 22 80', 'range 20 23', 'gt 79', 'neq 22'];
	const packets: Packet[] = [];
	for (const src of ['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3', '192.0.2.1'].map(ip))
		for (const dst of ['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3', '192.0.2.1'].map(ip))
			for (const dscp of [0, 46]) {
				for (const dport of [0, 20, 22, 23, 24, 79, 80, 81]) {
					packets.push({ family: 4, protocol: 6, src, dst, dport, established: false, dscp }, { family: 4, protocol: 6, src, dst, dport, established: true, dscp }, { family: 4, protocol: 17, src, dst, dport, dscp });
				}
				packets.push({ family: 4, protocol: 1, src, dst, icmpType: 8, icmpCode: 0, dscp }, { family: 4, protocol: 47, src, dst, dscp });
			}
	const holds = (b: Box, p: Packet) =>
		boxContains(b, { proto: p.protocol, src: p.src, dst: p.dst, sport: 0, dport: p.dport ?? 0, icmp: (p.icmpType ?? 0) * 256, est: p.established ? 1 : 0, dscp: p.dscp!, cos: 0 });

	it('on 300 pairs of random lists', () => {
		let seed = 20261224;
		const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
		const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
		const line = () => {
			const proto = pick(['ip', 'tcp', 'udp', 'icmp']);
			return [pick(['permit', 'deny']), proto, pick(ADDRESSES), pick(ADDRESSES), proto === 'tcp' || proto === 'udp' ? pick(PORTS) : '', proto === 'tcp' && next() < 0.2 ? 'established' : '', next() < 0.2 ? 'dscp ef' : ''].filter(Boolean).join(' ');
		};
		let changed = 0;
		for (let n = 0; n < 300; n++) {
			const before = Array.from({ length: 2 + Math.floor(next() * 5) }, line);
			// An edit of the first list half of the time, or an unrelated one.
			const after = next() < 0.5 ? before.map((l) => (next() < 0.3 ? line() : l)) : Array.from({ length: 4 }, line);
			const [a, b] = [acl(...before), acl(...after)];
			const { changes, leftOut } = compareAcls(a, b);
			expect(leftOut).toEqual([]);
			for (const { traffic, except } of changes)
				if (except) for (const p of packets) expect(holds(except.all, p) && !except.not.some((b) => holds(b, p))).toBe(traffic.some((b) => holds(b, p)));
			for (const p of packets) {
				const [was, is] = [testPacket(a, p).decided, testPacket(b, p).decided];
				const found = changes.filter((c) => c.traffic.some((t) => holds(t, p)));
				const context = `${before.join(' | ')} => ${after.join(' | ')}`;
				if (a.entries[was].action === b.entries[is].action) expect(found, context).toEqual([]);
				else {
					expect(found.map((c) => [c.before, c.after, c.now]), context).toEqual([[was, is, b.entries[is].action]]);
					changed++;
				}
			}
		}
		expect(changed).toBeGreaterThan(10000);
	}, 60_000);
});
