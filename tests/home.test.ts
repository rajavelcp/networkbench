import { describe, expect, it } from 'vitest';
import { analyzeAcl } from '../src/lib/acl/analyze';
import { type Acl, parseConfig } from '../src/lib/acl/cisco';
import { HOME_ACL } from '../src/lib/acl/examples';
import { handle } from '../src/lib/acl/report';
import { REMARK, SOURCE_REMARK, boxState, explain, nowMatch, nowMatching, oneAtATime, seqWritten, startsList } from '../src/lib/acl/words';

// The home page runs the ACL analyzer on HOME_ACL and draws what it finds.
const findingsOf = (text: string) => {
	const acl = parseConfig(text).lists[0] as Acl;
	return analyzeAcl(acl)
		.map((finding, i) => ({ finding, entry: acl.entries[i], acl }))
		.filter(({ finding, entry }) => !entry.implicit && finding.status !== 'ok');
};

describe('the home page access list', () => {
	it('is one IOS-XE access list', () => {
		const parsed = parseConfig(HOME_ACL);
		expect(parsed.lists).toHaveLength(1);
		expect(parsed.lists[0].name).toBe('OFFICE-IN');
	});

	it('has exactly the three findings the page shows', () => {
		const found = findingsOf(HOME_ACL).map(({ finding, entry, acl }) => ({
			seq: entry.seq,
			status: finding.status,
			by: finding.by.map((i) => acl.entries[i].seq),
			text: explain(acl, entry, finding),
		}));
		expect(found).toEqual([
			{
				seq: 25,
				status: 'unknown',
				by: [],
				text: 'Object group “VENDORS” is not in the pasted configuration. Paste the group too.',
			},
			{
				seq: 30,
				status: 'shadowed',
				by: [10],
				text: 'Never matches: seq 10 takes all of its traffic first, some with the opposite action, so this deny never applies.',
			},
			{ seq: 40, status: 'redundant', by: [10], text: 'Never matches: seq 10 already permits all of its traffic.' },
		]);
	});

	it('keeps only the line it cannot analyze once seq 10 permits port 80 instead', () => {
		const edited = HOME_ACL.replace(' 10 permit tcp any host 192.0.2.10 eq 443', ' 10 permit tcp any host 192.0.2.10 eq 80');
		expect(edited).not.toBe(HOME_ACL);
		expect(findingsOf(edited).map(({ entry, finding }) => [entry.seq, finding.status])).toEqual([[25, 'unknown']]);
	});

	it('knows when a line was written with its sequence number', () => {
		const written = (text: string) => {
			const list = parseConfig(text).lists[0];
			return list.entries.filter((e) => !('implicit' in e && e.implicit)).map((e) => seqWritten(list, e.text, e.seq));
		};
		expect(written(HOME_ACL)).toEqual([true, true, true, true, true, true, true]);
		expect(written('ipv6 access-list V6\n sequence 10 permit tcp any host 2001:db8::1 eq 443\n permit udp any any')).toEqual([true, false]);
		expect(written('access-list 101 permit ip any any')).toEqual([false]);
		expect(written('ip prefix-list P seq 5 permit 192.0.2.0/24\nip prefix-list P permit 198.51.100.0/24')).toEqual([true, false]);
	});

	it('asks for one removal at a time only when an unneeded line has company', () => {
		// The sample's findings: one not analyzed, one shadowed, one redundant, nothing that depends on a later line.
		expect(oneAtATime(findingsOf(HOME_ACL).map(({ finding }) => finding.status))).toBe(false);
		// seq 10 is unneeded because seq 40 decides the same way, and seq 40 is redundant because of
		// seq 10: removing both would change the list.
		const both = 'ip access-list extended T\n 10 permit tcp any host 192.0.2.10 eq 443\n 20 deny tcp any host 192.0.2.10 eq 22\n 30 permit udp any any eq 53\n 40 permit tcp any host 192.0.2.10 eq 443';
		const statuses = findingsOf(both).map(({ finding }) => finding.status);
		expect(statuses).toContain('unneeded');
		expect(statuses).toContain('redundant');
		expect(oneAtATime(statuses)).toBe(true);
		expect(oneAtATime(['redundant', 'redundant'])).toBe(false);
		expect(oneAtATime(['unneeded'])).toBe(false);
		expect(oneAtATime(['unneeded', 'unneeded'])).toBe(true);
	});

	it('lets a pasted list of its own replace the sample, and a pasted line join it', () => {
		expect(startsList('ip access-list extended MINE\n 10 permit ip any any')).toBe(true);
		expect(startsList('ipv6 access-list V6\n permit ipv6 any any')).toBe(true);
		expect(startsList('ip prefix-list P seq 5 permit 192.0.2.0/24')).toBe(true);
		expect(startsList('access-list 101 permit ip any any')).toBe(true);
		// A whole configuration with a list in it counts too.
		expect(startsList('hostname edge1\n!\nip access-list extended MINE\n permit ip any any')).toBe(true);
		// A line to add to the sample does not.
		expect(startsList(' 70 permit tcp any host 192.0.2.10 eq 22')).toBe(false);
		expect(startsList('permit ip any any')).toBe(false);
	});

	it('names the analyzer’s sources in the first comment above the code', () => {
		expect(SOURCE_REMARK).toBe('! ACL analyzer, from Cisco’s IOS-XE and NX-OS docs');
		const longest = Math.max(...HOME_ACL.split('\n').map((line) => line.length));
		expect(SOURCE_REMARK.length).toBeLessThanOrEqual(longest);
	});

	it('says in the comment above the code what state the box is in', () => {
		expect(boxState(HOME_ACL, HOME_ACL, false)).toBe('sample');
		expect(REMARK.sample).toBe('! Try: change eq 443 on seq 10 to eq 80');
		expect(boxState(HOME_ACL.replace('eq 443', 'eq 80'), HOME_ACL, false)).toBe('edited');
		expect(boxState('ip access-list extended MINE\n permit ip any any', HOME_ACL, false)).toBe('own');
		expect(boxState('', HOME_ACL, true)).toBe('cleared');
		expect(boxState('  \n', HOME_ACL, false)).toBe('empty');
		// No state is longer than the first, so the line never wraps onto one more row and the code stays put.
		for (const text of Object.values(REMARK)) expect(text.length, text).toBeLessThanOrEqual(REMARK.sample.length);
	});

	it('says which lines an edit made match, in no more room than the suggestion', () => {
		expect(nowMatch([30, 40])).toBe('! Edited: seq 30 and 40 now match');
		expect(nowMatch([30])).toBe('! Edited: seq 30 now matches');
		expect(nowMatch([30, 40, 50])).toBe('! Edited: 3 lines now match');
		expect(nowMatch([4294967290, 4294967295])).toBe('! Edited: 2 lines now match');
		for (const seqs of [[30], [30, 40], [99999, 99998], [1, 2, 3, 4]]) expect(nowMatch(seqs).length).toBeLessThanOrEqual(REMARK.sample.length);
	});

	// The suggested edit ends both of the sample's findings that never match: the page says so.
	it('makes seq 30 and 40 match after the suggested edit', () => {
		const analyze = (text: string) => {
			const result = handle({ kind: 'analyze', text, platform: 'auto' });
			if (result.kind !== 'analyzed') throw new Error(result.kind);
			return result;
		};
		const before = analyze(HOME_ACL);
		const after = analyze(HOME_ACL.replace('10 permit tcp any host 192.0.2.10 eq 443', '10 permit tcp any host 192.0.2.10 eq 80'));
		expect(nowMatching(before, after)).toEqual([30, 40]);
	});
});
