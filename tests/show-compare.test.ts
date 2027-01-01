import { describe, expect, it } from 'vitest';
import { EXAMPLE_AFTER, EXAMPLE_BEFORE } from '../src/lib/diff-example';
import { type Change, compareShow, showText, tableSummary } from '../src/lib/show/compare';
import { SHOW_AFTER, SHOW_BEFORE } from '../src/lib/show/examples';
import { SAMPLES } from './show-samples';
import * as remediate from '../src/lib/config/remediate-examples';
import * as references from '../src/lib/config/examples';

const brief = ({ type, name }: Change) => `${type} ${name}`;
const compared = (before: string, after: string) => {
	const result = compareShow(before, after);
	expect(result).not.toBeNull();
	return result!;
};

describe('the example', () => {
	const result = compared(SHOW_BEFORE, SHOW_AFTER);

	it('lists what the change did', () => {
		expect(result.tables.map((table) => [table.title, table.changes.map(brief), table.same])).toEqual([
			['IPv4 routes', ['lost 10.0.13.0/24', 'lost 10.0.13.1/32', 'lost 10.40.0.0/16', 'lost 10.255.0.3/32', 'changed 10.20.0.0/16', 'changed 10.30.0.0/16', 'added 10.0.14.0/24', 'added 10.0.14.1/32'], 4],
			['BGP neighbors, IPv4 Unicast', ['down 198.51.100.1'], 2],
			['OSPF neighbors', ['lost 10.255.0.3 on GigabitEthernet0/0/2'], 1],
			['IP interfaces', ['down GigabitEthernet0/0/2', 'up GigabitEthernet0/0/3'], 3],
		]);
		expect(result).toMatchObject({ lost: 5, changed: 5, added: 2, same: 10, notes: [] });
	});

	it('shows only what differs in a row', () => {
		expect(result.tables[0].changes.find((change) => change.name === '10.30.0.0/16')).toEqual({
			type: 'changed',
			name: '10.30.0.0/16',
			before: [['Distance/metric', '110/20'], ['Next hop', '10.0.13.3, GigabitEthernet0/0/2']],
			after: [['Distance/metric', '110/30'], ['Next hop', '10.0.12.2, GigabitEthernet0/0/1']],
		});
	});

	it('says that a session went down in between, without counting it', () => {
		expect(result.tables[1].notes).toEqual(['Up in both, but for a shorter time after than before, so it went down in between: 192.0.2.1 (up 5w2d before, 00:09:12 after). This is not counted as a change.']);
	});

	it('leaves only lines that are the same on both sides', () => {
		const rest = (text: string, read: Set<number>) => text.split('\n').filter((_, i) => !read.has(i + 1));
		expect(rest(SHOW_BEFORE, result.readBefore)).toEqual(rest(SHOW_AFTER, result.readAfter));
	});

	it('gives text to copy', () => {
		expect(showText(result)).toContain('OSPF neighbors\n1 lost, 1 the same\nLost: 10.255.0.3 on GigabitEthernet0/0/2: State FULL/DR, Priority 1, Address 10.0.13.3');
		expect(tableSummary(result.tables[3])).toBe('1 went down, 1 came up, 3 the same');
	});
});

const ospf = (...rows: string[]) => ['Neighbor ID     Pri   State           Dead Time   Address         Interface', ...rows].join('\n');
const NEIGHBOR = '10.0.0.2          1   FULL/DR         00:00:36    10.1.1.2        Vlan10';
const ROUTE = 'O        10.1.0.0/24 [110/2] via 10.0.0.1, 1d02h, Vlan10';

describe('compareShow', () => {
	it('leaves configurations and other text to the line by line comparison', () => {
		const texts = [EXAMPLE_BEFORE, EXAMPLE_AFTER, 'one\ntwo', '', ...[...Object.values(remediate), ...Object.values(references)].flatMap(strings)];
		expect(texts.length).toBeGreaterThan(10);
		for (const text of texts) expect(compareShow(text, text), text.slice(0, 80)).toBeNull();
	});

	it('does not count ages, timers and order', () => {
		const before = `${ROUTE}\nO        10.2.0.0/24 [110/2] via 10.0.0.1, 1d02h, Vlan10\n${ospf(NEIGHBOR)}`;
		const after = `O        10.2.0.0/24 [110/2] via 10.0.0.1, 00:00:09, Vlan10\n${ROUTE.replace('1d02h', '3w4d')}\n${ospf(NEIGHBOR.replace(':36', ':31'))}`;
		expect(compared(before, after)).toMatchObject({ lost: 0, changed: 0, added: 0, same: 3 });
	});

	it('counts a command that printed nothing as an empty table', () => {
		const before = `R1#show ip ospf neighbor\n${ospf(NEIGHBOR)}\nR1#`;
		expect(compared(before, 'R1#sh ip ospf nei\nR1#').tables[0].changes.map(brief)).toEqual(['lost 10.0.0.2 on Vlan10']);
		expect(compared('R1#sh ip ospf nei\nR1#', before).tables[0].changes.map(brief)).toEqual(['added 10.0.0.2 on Vlan10']);
	});

	it('does not take a missing table or an error for an empty one', () => {
		const before = `R1#show ip route\n${ROUTE}\nR1#show ip ospf neighbor\n${ospf(NEIGHBOR)}\nR1#`;
		for (const after of [`R1#show ip route\n${ROUTE}\nR1#`, `R1#show ip route\n${ROUTE}\nR1#show ip ospf neighbor\n% Invalid input detected\nR1#`]) {
			const result = compared(before, after);
			expect(result.lost).toBe(0);
			expect(result.notes).toHaveLength(1);
			expect(result.notes[0]).toMatch(/^OSPF neighbors: only in Before \(1 entry\), so not compared\./);
		}
	});

	it('warns when the two commands differ', () => {
		const result = compared(`R1#show ip route\n${ROUTE}`, `R1#show ip route ospf\n${ROUTE}`);
		expect(result.tables[0].notes[0]).toMatch(/^The commands differ: “show ip route” before, “show ip route ospf” after\./);
	});

	it('keeps several devices in one paste apart, and says when the device is another', () => {
		const two = `R1#show ip route\n${ROUTE}\nR2#show ip route\n${ROUTE}`;
		const result = compared(two, two.replace(/R2#show ip route\n.*/, 'R2#show ip route\nO        10.9.0.0/24 [110/2] via 10.0.0.1, 1d, Vlan10'));
		expect(result.tables.map((table) => [table.title, table.changes.map(brief)])).toEqual([
			['R1, IPv4 routes', []],
			['R2, IPv4 routes', ['lost 10.1.0.0/24', 'added 10.9.0.0/24']],
		]);
		expect(compared(`R1#show ip route\n${ROUTE}`, `R2#show ip route\n${ROUTE}`).notes).toEqual(['Before is from R1 and After from R2.']);
	});

	it('matches a BGP table whose address family is not written', () => {
		const table = 'Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd\n10.0.0.2 4 65002 1 1 1 0 0 1d02h 5';
		const result = compared(`R1#show ip bgp summary\n${table}`, table);
		expect(result.tables).toMatchObject([{ title: 'BGP neighbors, IPv4 Unicast', changes: [], same: 1 }]);
	});

	it('compares only which routes are there between IOS and NX-OS', () => {
		const result = compared(ROUTE, 'IP Route Table for VRF "default"\n10.1.0.0/24, ubest/mbest: 1/0\n    *via 10.0.0.1, Vlan10, [110/2], 1d02h, ospf-1, intra');
		expect(result).toMatchObject({ lost: 0, changed: 0, added: 0, same: 1 });
		expect(result.tables[0].notes[0]).toContain('Only whether each route is there is compared.');
	});

	// Random route tables, printed as IOS and as NX-OS with random ages and order: what comes out
	// must be the changes that were made and nothing else.
	it('finds exactly the changes made to random tables', () => {
		let seed = 7;
		const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
		const age = () => ['00:00:0' + random(10), `${random(6)}d0${random(10)}h`, `${1 + random(50)}w${random(7)}d`][random(3)];
		type Table = Map<string, { metric: number; hops: string[] }>;
		const shuffled = <T>(items: T[]) => items.map((item) => [random(1e6), item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
		const print = (table: Table, nxos: boolean) =>
			shuffled([...table]).map(([prefix, { metric, hops }]) => {
				const list = shuffled(hops);
				if (nxos) return [`${prefix}, ubest/mbest: ${hops.length}/0`, ...list.map((hop) => `    *via ${hop}, Eth1/1, [110/${metric}], ${age()}, ospf-1, intra`)].join('\n');
				return list.map((hop, i) => `${i ? '              ' : `O        ${prefix}`} [110/${metric}] via ${hop}, ${age()}, Vlan10`).join('\n');
			});
		const seen = { lost: 0, added: 0, changed: 0 };
		for (let round = 0; round < 200; round++) {
			const nxos = round % 2 === 1;
			const before: Table = new Map();
			for (let i = 0; i < 1 + random(12); i++) before.set(`10.${random(20)}.${random(20)}.0/24`, { metric: 2 + random(5), hops: ['10.0.0.1', '10.0.0.2', '10.0.0.3'].slice(0, 1 + random(3)) });
			const after: Table = new Map();
			const expected: string[] = [];
			for (const [prefix, route] of before) {
				const what = random(5);
				if (what === 0) expected.push(`lost ${prefix}`);
				else if (what === 1) {
					after.set(prefix, { ...route, metric: route.metric + 1 });
					expected.push(`changed ${prefix}`);
				} else if (what === 2) {
					after.set(prefix, { ...route, hops: [...route.hops, '10.0.0.9'] });
					expected.push(`changed ${prefix}`);
				} else after.set(prefix, route);
			}
			after.set(`10.99.${round}.0/24`, { metric: 1, hops: ['10.0.0.1'] });
			expected.push(`added 10.99.${round}.0/24`);
			const command = nxos ? 'show ip route\nIP Route Table for VRF "default"' : 'show ip route';
			const result = compared(`R1#${command}\n${print(before, nxos).join('\n')}`, `R1#${command}\n${print(after, nxos).join('\n')}`);
			expect(result.tables[0].changes.map(brief).sort(), `round ${round}`).toEqual(expected.sort());
			for (const line of expected) seen[line.split(' ')[0] as keyof typeof seen]++;
		}
		expect(Math.min(...Object.values(seen))).toBeGreaterThan(50);
	});
});

const BGP = 'Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd';
const peer = (address: string, last = '1d02h 5') => `${address} 4 65002 1 1 1 0 0 ${last}`;
const INTERFACES = 'Interface              IP-Address      OK? Method Status                Protocol';
const found = (before: string, after: string) => compared(before, after).tables.map((table) => [table.title, table.changes.map(brief)]);

// Each of these was missed, or reported when it had not happened, before 2026-12-25.
describe('what a loss can hide behind', () => {
	it('the same neighbor address in two VRFs of one summary', () => {
		const text = (first: string) => `R1#show bgp vpnv4 unicast all summary\n${BGP}\n${peer('10.0.0.2', first)}\n${peer('10.0.0.2')}`;
		expect(found(text('1d02h 5'), text('00:01:00 Idle'))).toEqual([['BGP neighbors, VPNv4 Unicast', ['down 10.0.0.2']]]);
		expect(found(text('1d02h 5'), text('1d02h 5').replace(/\n[^\n]*$/, ''))).toEqual([['BGP neighbors, VPNv4 Unicast', ['lost 10.0.0.2 (entry 2)']]]);
	});

	it('the same prefix in a VRF whose output was filtered', () => {
		const vrf = `R1#show ip route vrf A | i /24\n${ROUTE}`;
		expect(found(`R1#show ip route | i /24\n${ROUTE}\n${vrf}`, `R1#show ip route | i /24\n${vrf}`)).toEqual([
			['IPv4 routes, VRF A', []],
			['IPv4 routes', ['lost 10.1.0.0/24']],
		]);
	});

	it('the first output of a command that was run again and then printed nothing', () => {
		const before = `R1#show ip ospf neighbor\n${ospf(NEIGHBOR)}\nR1#`;
		expect(found(before, `${before}show ip ospf neighbor\nR1#`)).toEqual([['OSPF neighbors', ['lost 10.0.0.2 on Vlan10']]]);
		expect(found(before, `${before}show ip ospf neighbor\n% Error\nR1#`)).toEqual([['OSPF neighbors', []]]);
	});

	it('an address family or VRF the same command no longer prints', () => {
		const ipv4 = `R1#show ip bgp all summary\nFor address family: IPv4 Unicast\n${BGP}\n${peer('10.0.0.2')}`;
		const result = compared(`${ipv4}\nFor address family: VPNv4 Unicast\n${BGP}\n${peer('10.0.0.3')}`, ipv4);
		expect(result.tables[1]).toMatchObject({ title: 'BGP neighbors, VPNv4 Unicast', changes: [{ type: 'lost', name: '10.0.0.3' }] });
		expect(result.tables[1].notes[0]).toMatch(/^After has the output of the same command without this table/);
	});

	it('an NX-OS summary with its heading and no neighbors', () => {
		const head = 'BGP summary information for VRF A, address family IPv4 Unicast\nBGP router identifier 10.0.0.1, local AS number 65000';
		expect(found(`${head}\n${BGP}\n${peer('10.0.0.2')}`, head)).toEqual([['BGP neighbors, IPv4 Unicast, VRF A', ['lost 10.0.0.2']]]);
	});

	it('the same OSPFv3 neighbor in the other address family', () => {
		const { ospfv3 } = SAMPLES;
		expect(found(ospfv3, ospfv3.replace(/\n10\.0\.0\.2 .*BDR.*/, ''))).toEqual([
			['OSPFv3 neighbors, process 1, IPv4, VRF RED', ['lost 10.0.0.2 on GigabitEthernet0/0']],
			['OSPFv3 neighbors, process 1, IPv6', []],
		]);
	});

	it('a filter that starts like another', () => {
		const second = `R1#show ip route | i 10.10\n${ROUTE.replace('10.1.', '10.10.')}`;
		const result = compared(`R1#show ip route | i 10.1\n${ROUTE}\n${second}`, `R1#show ip route | i 10.1\n${second}`);
		expect(result.tables[0].changes.map(brief)).toEqual(['lost 10.1.0.0/24']);
		expect(result.tables[0].notes).toEqual([]);
	});

	it('a link-local neighbor, and an address IOS does not accept', () => {
		expect(found(`${BGP}\n${peer('FE80::1%Gi0/0')}\n${peer('FE80::2%Gi0/0')}`, `${BGP}\n${peer('FE80::1%Gi0/0')}`)).toEqual([['BGP neighbors', ['lost FE80::2%Gi0/0']]]);
		const row = 'Vlan10 10.0.0.1 YES manual up up';
		expect(found(`${INTERFACES}\n${row}`, `${INTERFACES}\n${row.replace('YES', 'NO')}`)).toEqual([['IP interfaces', ['changed Vlan10']]]);
	});
});

describe('what is not a change', () => {
	it('an empty output of another command', () => {
		for (const [ran, other] of [['show ip route static', 'show ipv6 route static'], ['show ip route vrf A ospf', 'show ip route vrf AB ospf']]) {
			expect(compareShow(`R1#${ran}\n${ROUTE}\nR1#`, `R1#${other}\nR1#`)).toBeNull();
		}
	});

	it('the next hops under a route that cannot be read', () => {
		const odd = 'R        10.2.0.0/16 is possibly down\n           [120/1] via 10.0.0.9, 1d, Vlan9';
		const result = compared(`${ROUTE}\n${odd}`, ROUTE);
		expect(result.changed).toBe(0);
		expect([...result.readBefore]).toEqual([1]);
	});

	it('a line of a configuration that looks like an IPv6 interface', () => {
		expect(compareShow('interface Gi1\n description [core/edge]', 'interface Gi1\n description [core/dist]')).toBeNull();
	});

	it('an interface that is up on IOS and on NX-OS', () => {
		const nxos = (status: string) => `IP Interface Status for VRF "default"(1)\nInterface            IP Address      Interface Status\nVlan10               10.0.0.1        ${status}`;
		const ios = `${INTERFACES}\nVlan10 10.0.0.1 YES NVRAM up up`;
		expect(found(ios, nxos('protocol-up/link-up/admin-up'))).toEqual([['IP interfaces', []]]);
		expect(found(ios, nxos('protocol-down/link-down/admin-up'))).toEqual([['IP interfaces', ['down Vlan10']]]);
	});

	it('a first command pasted without its prompt, or the escape codes of a pager', () => {
		const list = `${INTERFACES}\nVlan10 10.0.0.1 YES NVRAM up up`;
		const rest = `R1#show ip route\n${ROUTE}\nR2#show ip route\n${ROUTE}`;
		const result = compared(`${list}\n${rest}`, `R1#show ip interface brief\n${list}\n${rest}`);
		expect(result).toMatchObject({ lost: 0, changed: 0, added: 0, same: 3, notes: [] });
		expect(compared(ROUTE, `\x1b[7m--More--\x1b[m\r        \r${ROUTE}`).readAfter.size).toBe(3);
	});
});

// Every word of every sample is changed, one at a time. What goes unreported must be a timer, a
// counter or a heading, and never a row.
describe('every word counts', () => {
	const reported = (before: string, after: string) => {
		const result = compareShow(before, after);
		if (!result) return true;
		const rest = (text: string, read: Set<number>) => text.split('\n').filter((line, i) => line.trim() && !read.has(i + 1)).join('\n');
		return result.lost + result.changed + result.added > 0 || result.notes.length > 0 || result.tables.some((table) => table.notes.length > 0) || rest(before, result.readBefore) !== rest(after, result.readAfter);
	};
	// The words of a row that may differ, by position. Other rows have none.
	const FREE: [RegExp, number[]][] = [
		[/^\S+\s+4\s+[\d.]+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s/, [1, 3, 4, 5, 6, 7, 8]], // BGP
		[/^[\d.]+\s+\d+\s+FULL\/\S+\s+[\d:]+\s+\d+\s/, [3, 4]], // OSPFv3: timer and interface number
		[/^[\d.]+\s+\d+\s+FULL\/\s+-\s+[\d:]+\s+\d+\s/, [4, 5]],
		[/^[\d.]+\s+\d+\s+FULL\/\S+\s+[\d:]+\s/, [3]],
		[/^\S+\s+\S+\s+YES\s/, [3]], // how the address was set
		[/^Eth\S+\s+\d+\s+eth\s|^Po\S+\s+\d+\s+eth\s/, [2]],
		[/^\S+, ubest\/mbest:/, [2, 3]],
	];
	// The time a CDP or LLDP neighbor or a VRRP master has left.
	const TIME_LEFT = /(?:(?:Gig |Ten |Gi|Eth|mgmt)[\d/]+|^V\w+ +\d+ +\d+| IPv[46] +\d+)\s+(\d+)\s/di;
	const HEADING = /^(?:\(\*\)|\*:|P indicates|vPC (?:Peer-link )?status$|Flags:|Number of |Group |Channel$|Capability |\([RW]\) |Legend:|\|$|\S+#|Codes:|[A-Za-z]\w* - |'|-{5}|BGP |\d+ network|Total |Neighbor ID|Neighbor {2}|Interface\b|IP Interface|IPv6 Routing|Port\b|Port-channel|Ethernet |.* subnetted,)/;

	for (const [name, text] of Object.entries(SAMPLES)) {
		it(name, () => {
			expect(reported(text, text)).toBe(false);
			const all = text.split('\n');
			const missed: string[] = [];
			all.forEach((line, i) => {
				const plain = line.trim();
				if (!plain || HEADING.test(plain)) return;
				if (!reported(text, all.toSpliced(i, 1).join('\n'))) missed.push(`row: ${plain}`);
				const left = TIME_LEFT.exec(line)?.indices![1]![0];
				const free = FREE.find(([form]) => form.test(plain))?.[1] ?? [];
				[...line.matchAll(/\S+/g)].forEach((word, at) => {
					const other = word[0].replace(/[0-9A-Za-z](?=[^0-9A-Za-z]*$)/, (c) => (/\d/.test(c) ? String((Number(c) + 1) % 10) : c === 'x' ? 'y' : 'x'));
					if (other === word[0] || free.includes(at) || word.index === left) return;
					if (!reported(text, all.with(i, line.slice(0, word.index) + other + line.slice(word.index + word[0].length)).join('\n'))) missed.push(`${word[0]}: ${plain}`);
				});
			});
			expect(missed).toEqual([]);
		});
	}
});

// Every text of some length inside an examples module.
function strings(value: unknown): string[] {
	if (typeof value === 'string') return value.length > 100 ? [value] : [];
	return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}
