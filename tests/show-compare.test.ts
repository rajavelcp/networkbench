import { describe, expect, it } from 'vitest';
import { EXAMPLE_AFTER, EXAMPLE_BEFORE } from '../src/lib/diff-example';
import { type Change, compareShow, showText, tableSummary } from '../src/lib/show/compare';
import { SHOW_AFTER, SHOW_BEFORE } from '../src/lib/show/examples';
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

// Every text of some length inside an examples module.
function strings(value: unknown): string[] {
	if (typeof value === 'string') return value.length > 100 ? [value] : [];
	return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}
