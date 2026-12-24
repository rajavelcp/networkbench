import { YAML11_SCHEMA, load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, toYaml } from '../src/lib/config/remediate-ansible';
import { type Remediation, remediate } from '../src/lib/config/remediate';
import { REMEDIATION_SAMPLES } from '../src/lib/config/remediate-examples';

type Task = Record<string, unknown> & { name: string };
const opts = (o: Partial<typeof DEFAULT_OPTIONS> = {}) => ({ ...DEFAULT_OPTIONS, ...o });
const tasksOf = (yaml: string): Task[] => {
	const doc = load(yaml, { schema: YAML11_SCHEMA }) as unknown;
	return (Array.isArray(doc) && doc[0] && 'tasks' in (doc[0] as object) ? (doc[0] as { tasks: Task[] }).tasks : (doc as Task[])) ?? [];
};

// Every command with the sections it sits under, and every section line, as paths.
function pathsOfRemediation(r: Remediation) {
	const all = new Set<string>();
	const leaves: string[] = [];
	for (const b of r.blocks) {
		b.context.forEach((_, i) => all.add(b.context.slice(0, i + 1).join(' > ')));
		for (const l of b.lines) {
			const path = [...b.context, l.text].join(' > ');
			all.add(path);
			leaves.push(path);
		}
	}
	return { all, leaves: leaves.filter((p) => ![...all].some((q) => q.startsWith(`${p} > `))) };
}

function pathsOfTasks(tasks: Task[]) {
	const all = new Set<string>();
	const leaves: string[] = [];
	for (const t of tasks) {
		const body = Object.entries(t).find(([k]) => k.startsWith('cisco.'))![1] as { parents?: string[]; lines?: string[]; banner?: string; text?: string; state?: string };
		if (body.banner) {
			const path = body.state === 'absent' ? `no banner ${body.banner}` : `banner ${body.banner}`;
			all.add(path);
			leaves.push(path);
			continue;
		}
		const parents = body.parents ?? [];
		parents.forEach((_, i) => all.add(parents.slice(0, i + 1).join(' > ')));
		for (const l of body.lines ?? []) {
			const path = [...parents, l].join(' > ');
			all.add(path);
			leaves.push(path);
		}
	}
	return { all, leaves: leaves.filter((p) => ![...all].some((q) => q.startsWith(`${p} > `))) };
}

const sameCommands = (r: Remediation, yaml: string) => {
	const a = pathsOfRemediation(r);
	const b = pathsOfTasks(tasksOf(yaml));
	// Banners are compared by kind; the rest line by line, in order.
	const strip = (p: string) => p.replace(/^(no )?(banner \S+).*$/s, '$1$2');
	expect([...b.all].map(strip).sort()).toEqual([...a.all].map(strip).sort());
	expect(b.leaves.map(strip)).toEqual(a.leaves.map(strip));
};

describe('playbook', () => {
	it('is valid YAML with one task per section, match: none, and the backup and save around them', () => {
		const s = REMEDIATION_SAMPLES[0];
		const r = remediate(s.running, s.intended);
		const yaml = toYaml(r, opts({ hosts: 'branch1', save: true }), 'Remediation');
		const doc = load(yaml, { schema: YAML11_SCHEMA }) as { name: string; hosts: string; gather_facts: boolean; tasks: Task[] }[];
		expect([doc[0].name, doc[0].hosts, doc[0].gather_facts]).toEqual(['Remediation', 'branch1', false]);
		const tasks = doc[0].tasks;
		expect(tasks[0]).toEqual({ name: 'Back up the running configuration', 'cisco.ios.ios_config': { backup: true } });
		expect(tasks.at(-1)).toEqual({ name: 'Save the configuration', 'cisco.ios.ios_config': { save_when: 'modified' } });
		expect(tasks.slice(1, -1).every((t) => (t['cisco.ios.ios_config'] as { match: string }).match === 'none')).toBe(true);
		expect(tasks.find((t) => t.name.startsWith('interface GigabitEthernet0/0/1.30'))).toEqual({
			name: 'interface GigabitEthernet0/0/1.30: 3 lines',
			'cisco.ios.ios_config': { parents: ['interface GigabitEthernet0/0/1.30'], lines: ['no ip helper-address 10.20.1.10', 'ip helper-address 10.20.1.20', 'no shutdown'], match: 'none' },
		});
		sameCommands(r, yaml);
	});

	it('keeps notes as comments above their lines, and warnings at the top', () => {
		const s = REMEDIATION_SAMPLES[0];
		const yaml = toYaml(remediate(s.running, s.intended), opts({ tasksOnly: true }), 'x');
		expect(yaml).toContain('\n      # Check: No rule is known for removing this command, so the tool put "no" before the whole line, the usual form. Check it.\n      - no ip verify unicast source reachable-via rx\n');
		expect(yaml).toContain('# 1 line is marked "Check": no rule covers it. Read it before running this.');
		const c = REMEDIATION_SAMPLES[1];
		expect(toYaml(remediate(c.running, c.intended), opts({ tasksOnly: true }), 'x').split('\n')[0]).toBe('# Warning: Changing the VRF of interface Vlan20 removes its layer-3 configuration; the commands set it again after the VRF.');
	});

	it('names each section in parents, leaving out a section line the parents create', () => {
		const c = REMEDIATION_SAMPLES[1];
		const r = remediate(c.running, c.intended);
		const yaml = toYaml(r, opts({ tasksOnly: true, backup: false }), 'x');
		const tasks = tasksOf(yaml);
		expect(tasks.map((t) => t.name)).toEqual([
			'vlan 30: 2 lines',
			'ip access-list MGMT-ONLY: 2 lines',
			'interface Vlan20: 3 lines',
			'interface Vlan30: 4 lines',
			'interface nve1 > member vni 30030: 1 line',
			'interface Ethernet1/49: 1 line',
			'evpn > vni 30030 l2: 3 lines',
			'Global configuration: 1 line',
		]);
		expect(tasks[4]['cisco.nxos.nxos_config']).toEqual({ parents: ['interface nve1', 'member vni 30030'], lines: ['mcast-group 239.1.1.30'], match: 'none' });
		sameCommands(r, yaml);
	});

	it('quotes what YAML 1.1 would misread', () => {
		const r = remediate('hostname a', 'hostname a\nsnmp-server location on\nsnmp-server contact Ops: noc@example.com\nalias exec no # test', 'ios');
		const yaml = toYaml(r, opts({ tasksOnly: true, backup: false }), 'x');
		expect(tasksOf(yaml)[0]['cisco.ios.ios_config']).toEqual({ lines: ['snmp-server location on', 'snmp-server contact Ops: noc@example.com', 'alias exec no # test'], match: 'none' });
		const v = remediate('hostname a', 'hostname on', 'ios');
		expect(tasksOf(toYaml(v, opts({ tasksOnly: true, backup: false }), 'x'))[0]['cisco.ios.ios_config']).toEqual({ lines: ['hostname on'], match: 'none' });
		expect(load(toYaml(v, opts({ hosts: 'yes' }), 'no'), { schema: YAML11_SCHEMA })).toMatchObject([{ name: 'no', hosts: 'yes' }]);
	});
});

describe('banners', () => {
	it('go to the banner module, with a delimiter the text does not use', () => {
		const r = remediate('banner motd ^C\nOld\n^C\nhostname a', 'banner motd ^C\nAuthorized use only @ ACME\nsecond line\n^C\nhostname a', 'ios');
		expect(tasksOf(toYaml(r, opts({ tasksOnly: true, backup: false }), 'x'))).toEqual([
			{ name: 'Banner motd', 'cisco.ios.ios_banner': { banner: 'motd', text: 'Authorized use only @ ACME\nsecond line', multiline_delimiter: '^', state: 'present' } },
		]);
		const gone = remediate('banner exec #Hi#\nhostname a', 'hostname a', 'nxos');
		expect(tasksOf(toYaml(gone, opts({ tasksOnly: true, backup: false }), 'x'))).toEqual([{ name: 'Banner exec', 'cisco.nxos.nxos_banner': { banner: 'exec', state: 'absent' } }]);
	});

	it('warn where the module cannot do it', () => {
		const empty = toYaml(remediate('hostname a', 'hostname a\nbanner login ^C\nline one\n\nline three\n^C', 'ios'), opts({ tasksOnly: true, backup: false }), 'x');
		expect(empty).toContain('# Warning: cisco.ios.ios_banner does not accept a banner with empty lines; configure it by hand.');
		const login = toYaml(remediate('feature bgp', 'feature bgp\nbanner login #Hi#', 'nxos'), opts({ tasksOnly: true, backup: false }), 'x');
		expect(login).toContain('# Warning: cisco.nxos.nxos_banner does not take the "login" banner; configure it by hand.');
	});
});

describe('random check', () => {
	let seed = 99;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed % n;
	};
	const pick = <T,>(xs: T[]) => xs[rand(xs.length)];
	function config(): string {
		const out = [`hostname r${rand(3)}`];
		for (const p of ['PA', 'PB']) if (rand(2)) out.push(`ip prefix-list ${p} seq 5 permit 10.${rand(3)}.0.0/16`);
		if (rand(2)) out.push('route-map RA permit 10', ...(rand(2) ? [` match ip address prefix-list ${pick(['PA', 'PB'])}`] : []));
		if (rand(2)) out.push('ip access-list extended E', ...['permit tcp any any eq 22', 'permit tcp any any eq 443', 'deny ip any any'].filter(() => rand(3)).map((l) => ` ${l}`));
		for (const i of ['GigabitEthernet0/0/1', 'Loopback1', 'Loopback2']) {
			if (!rand(3)) continue;
			out.push(`interface ${i}`);
			if (rand(2)) out.push(` description ${pick(['a: b', 'on', 'x'])}`);
			if (rand(2)) out.push(pick([' shutdown', ' no shutdown']));
			if (rand(2)) out.push(` ip helper-address 192.0.2.${pick([50, 51])}`);
		}
		if (rand(2)) out.push('router bgp 65000', ...['192.0.2.10', '192.0.2.11'].filter(() => rand(2)).map((n) => ` neighbor ${n} remote-as ${pick([65001, 65002])}`));
		return out.join('\n');
	}

	it('the tasks carry exactly the commands, in their sections and order', () => {
		for (let round = 0; round < 300; round++) {
			const r = remediate(config(), config(), 'ios');
			sameCommands(r, toYaml(r, opts({ tasksOnly: rand(2) === 0, backup: rand(2) === 0, save: rand(2) === 0 }), 'x'));
		}
	});
});
