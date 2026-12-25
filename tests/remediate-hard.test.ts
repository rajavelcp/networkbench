import { describe, expect, it } from 'vitest';
import { remediate } from '../src/lib/config/remediate';
import { DEFAULT_OPTIONS, ansibleTasks, toYaml } from '../src/lib/config/remediate-ansible';
import { handle } from '../src/lib/config/remediate-job';

// The bug search of 2026-12-25: configurations that made config remediation remove or change
// something neither side asked for, give commands in an order that causes an outage, or miss a change.

type Platform = 'ios' | 'nxos';
const fix = (run: string, want: string, platform: Platform = 'ios') => remediate(run, want, platform).text;
const notes = (run: string, want: string, platform: Platform = 'ios') => remediate(run, want, platform).blocks.flatMap((b) => b.lines.flatMap((l) => (l.note ? [`${l.text}: ${l.note.level}`] : [])));

describe('an object whose header changes', () => {
	it('is not removed after its new form is set', () => {
		expect(fix('route-map R permit 10\n match tag 5', 'route-map R deny 10\n match tag 5')).toBe('no route-map R permit 10\nroute-map R deny 10\n match tag 5');
		expect(fix('track 1 ip sla 1 reachability', 'track 1 ip sla 2 reachability')).toBe('no track 1\ntrack 1 ip sla 2 reachability');
		expect(fix('object-group network N\n host 192.0.2.1', 'object-group service N\n tcp eq 80')).toBe('no object-group network N\nobject-group service N\n tcp eq 80');
		expect(fix('vlan filter X vlan-list 10', 'vlan filter X vlan-list 10,20')).toBe('no vlan filter X vlan-list 10\nvlan filter X vlan-list 10,20');
		expect(notes('track 1 ip sla 1 reachability', 'track 1 ip sla 2 reachability')).toEqual(['no track 1: warning']);
	});

	it('stays when it may be in use, with a warning', () => {
		const run = 'class-map match-any C\n match dscp ef';
		const want = 'class-map match-all C\n match dscp cs5';
		expect(fix(run, want)).toBe('class-map match-all C\n no match dscp ef\n match dscp cs5');
		expect(notes(run, want)).toEqual(['class-map match-all C: warning']);
	});

	it('takes the addresses with it when an "ip vrf" becomes a "vrf definition", so they are set again', () => {
		const old = 'ip vrf A\n rd 1:1\ninterface Gi1\n ip vrf forwarding A\n ip address 192.0.2.1 255.255.255.0';
		const now = 'vrf definition A\n rd 1:1\ninterface Gi1\n vrf forwarding A\n ip address 192.0.2.1 255.255.255.0';
		expect(fix(old, now)).toBe('no ip vrf A\nvrf definition A\n rd 1:1\ninterface Gi1\n no ip vrf forwarding A\n vrf forwarding A\n ip address 192.0.2.1 255.255.255.0');
	});
});

describe('two ways of writing one thing', () => {
	const same: [string, string, string, Platform?][] = [
		['an ACL by number', 'access-list 100 permit ip any any', 'ip access-list extended 100\n permit ip any any'],
		['vty lines in other ranges', 'line vty 0 15\n login local\n transport input ssh', 'line vty 0 4\n login local\n transport input ssh\nline vty 5 15\n login local\n transport input ssh'],
		['a section written twice', 'interface Gi1\n description a\n mtu 1500', 'interface Gi1\n description a\ninterface Gi1\n mtu 1500'],
		['an interface range', 'interface Gi1/0/1\n description a\ninterface Gi1/0/2\n description a', 'interface range Gi1/0/1 - 2\n description a'],
		['an address family with "unicast" and exit lines', 'router bgp 65000\n address-family ipv4\n  network 192.0.2.0\n exit-address-family', 'router bgp 65000\n address-family ipv4 unicast\n  network 192.0.2.0'],
		['a neighbor’s AS on its own line', 'router bgp 65000\n  neighbor 192.0.2.1 remote-as 65001\n    description x', 'router bgp 65000\n  neighbor 192.0.2.1\n    remote-as 65001\n    description x', 'nxos'],
		['command words in another case', 'Router BGP 65000\n bgp log-neighbor-changes', 'router bgp 65000\n bgp log-neighbor-changes'],
		['an interface named in a line', 'router bgp 65000\n neighbor 192.0.2.1 update-source Loopback0', 'router bgp 65000\n neighbor 192.0.2.1 update-source lo0'],
		['an AS-path list without numbers', 'ip as-path access-list A seq 5 permit "^65001$"', 'ip as-path access-list A permit "^65001$"', 'nxos'],
		['an NX-OS ACL without numbers', 'ip access-list A\n  10 permit tcp any any\n  20 deny ip any any', 'ip access-list A\n  permit tcp any any\n  deny ip any any', 'nxos'],
	];
	it.each(same)('%s is no difference', (_, a, b, platform = 'ios') => {
		expect(fix(a, b, platform)).toBe('');
		expect(fix(b, a, platform)).toBe('');
	});

	it('keeps names that differ in case apart', () => {
		expect(fix('snmp-server community Lab RO', 'snmp-server community lab RO')).toBe('no snmp-server community Lab RO\nsnmp-server community lab RO');
	});

	it('refuses a paste that lost its indentation or was cut', () => {
		const good = 'interface GigabitEthernet1\n ip address 192.0.2.1 255.255.255.0';
		expect(handle({ running: good, intended: good.replace('\n ', '\n'), platform: 'ios' })).toMatchObject({ kind: 'error', message: expect.stringContaining('The intended configuration has “ip address 192.0.2.1 255.255.255.0” on line 2') });
		const trunk = (vlans: string) => `interface GigabitEthernet1\n switchport trunk allowed vlan ${vlans}`;
		for (const cut of [trunk('10,20,\n30'), `${good}\n --More-- `, 'interface GigabitEthernet1\n switchport acc vlan 10']) {
			expect(handle({ running: cut, intended: good, platform: 'ios' }).kind).toBe('error');
		}
	});
});

describe('lines with "no"', () => {
	it('does not turn on what a running configuration shows as off anyway', () => {
		expect(fix('no aaa new-model\ninterface Gi1\n no ip address', 'interface Gi1\n ip address 192.0.2.1 255.255.255.0')).toBe('interface Gi1\n ip address 192.0.2.1 255.255.255.0');
		const r = remediate('no ip http server', 'hostname a', 'ios');
		expect(r.text).toBe('hostname a');
		expect(r.warnings[0]).toContain('The commands leave it off.');
	});

	it('marks a setting it turns back on', () => {
		expect(notes('interface Gi1\n no ip redirects', 'interface Gi1')).toEqual(['ip redirects: check']);
	});

	it('clears an address with one line', () => {
		expect(fix('interface Gi1\n ip address 192.0.2.1 255.255.255.0', 'interface Gi1\n no ip address')).toBe('interface Gi1\n no ip address');
	});

	it('does not make an interface passive when the default goes', () => {
		expect(fix('router ospf 1\n passive-interface default\n no passive-interface Gi0/0', 'router ospf 1\n passive-interface Gi0/5')).toBe('router ospf 1\n no passive-interface default\n passive-interface Gi0/5');
	});
});

describe('changes that were missed or went too far', () => {
	it('keeps a VLAN that only loses its name', () => {
		expect(fix('vlan 10\n name A', 'vlan 10')).toBe('vlan 10\n no name');
	});

	it('never removes the default VLANs', () => {
		expect(fix('vlan 1,10', 'vlan 20', 'nxos')).toBe('vlan 20\nno vlan 10');
	});

	it('keeps one ACL used in both directions apart', () => {
		expect(fix('interface Gi1\n ip access-group A in\n ip access-group A out', 'interface Gi1\n ip access-group A in')).toBe('interface Gi1\n no ip access-group A out');
	});

	// Cisco's reference, "Using the no Form of the redistribute Command".
	it('removes a redistribution, not only its route-map', () => {
		expect(fix('router ospf 1\n redistribute static subnets route-map A', 'router ospf 1\n router-id 192.0.2.1')).toBe('router ospf 1\n no redistribute static\n router-id 192.0.2.1');
		expect(fix('router bgp 65000\n redistribute static route-map A', 'router bgp 65000\n redistribute static route-map B')).toBe('router bgp 65000\n redistribute static route-map B');
		expect(fix('router ospf 1\n redistribute static metric 5 subnets', 'router ospf 1\n redistribute static subnets')).toBe('router ospf 1\n no redistribute static metric 5\n redistribute static subnets');
		// EIGRP takes the whole line with any "no redistribute".
		expect(fix('router eigrp 1\n redistribute static metric 1 1 1 1 1 route-map A', 'router eigrp 1\n redistribute static metric 1 1 1 1 1')).toBe('router eigrp 1\n no redistribute static\n redistribute static metric 1 1 1 1 1');
	});

	it('keeps the order of the classes in a policy', () => {
		const policy = (...classes: string[]) => ['policy-map P', ...classes.flatMap((c) => [` class ${c}`, `  police ${c.charCodeAt(0)}000`]), ' class class-default'].join('\n');
		expect(fix(policy('A'), policy('B', 'A'))).toBe('policy-map P\n no class A\n class B\n  police 66000\n class A\n  police 65000');
		expect(fix(policy('A'), policy('A', 'B'))).toBe('policy-map P\n class B\n  police 66000');
		expect(remediate(policy('A', 'B'), policy('B', 'A'), 'ios').warnings[0]).toContain('classes in another order');
	});

	it('keeps the order of an IPv6 ACL without numbers', () => {
		const list = (...lines: string[]) => ['ipv6 access-list X', ...lines.map((l) => ` ${l}`)].join('\n');
		const want = list('permit tcp any any', 'permit udp any any', 'deny ipv6 any any');
		expect(fix(list('permit tcp any any', 'deny ipv6 any any'), want)).toBe(`no ipv6 access-list X\n${want}`);
	});

	it('adds to an ACL with a repeated remark in place', () => {
		const list = 'ip access-list extended A\n remark web\n permit tcp any any\n remark web\n permit udp any any';
		expect(fix(list, `${list}\n permit icmp any any`)).toBe('ip access-list extended A\n permit icmp any any');
	});

	it('keeps the spaces of a banner', () => {
		expect(fix('banner motd ^C\nA    B\n^C', 'banner motd ^C\nA     C\n^C')).toBe('banner motd ^C\nA     C\n^C');
	});

	// IP SLAs command reference, "ip sla": a scheduled operation has to be removed first.
	it('rebuilds a scheduled IP SLA operation', () => {
		const sla = (target: string) => `ip sla 1\n icmp-echo ${target}\nip sla schedule 1 life forever start-time now`;
		expect(fix(sla('192.0.2.1'), sla('192.0.2.2'))).toBe(`no ip sla 1\n${sla('192.0.2.2')}`);
	});

	it('leaves certificates and fixed lines alone, and says so', () => {
		const chain = (hex: string) => `crypto pki certificate chain T\n certificate self-signed 01\n  ${hex}\n  quit`;
		expect(remediate(chain('30820330'), chain('30820331'), 'ios')).toMatchObject({ text: '', warnings: [expect.stringContaining('certificates')] });
		expect(remediate('line con 0\n stopbits 1\nhostname a', 'hostname a', 'ios')).toMatchObject({ text: '', warnings: [expect.stringContaining('"line con 0"')] });
	});
});

describe('an order that keeps the way in', () => {
	it('sets a new route or gateway before the old one goes', () => {
		expect(fix('ip route 0.0.0.0 0.0.0.0 192.0.2.1', 'ip route 0.0.0.0 0.0.0.0 192.0.2.2')).toBe('ip route 0.0.0.0 0.0.0.0 192.0.2.2\nno ip route 0.0.0.0 0.0.0.0 192.0.2.1');
		expect(fix('vrf context management\n  ip route 0.0.0.0/0 192.0.2.1', 'vrf context management\n  ip route 0.0.0.0/0 192.0.2.2', 'nxos')).toBe('vrf context management\n  ip route 0.0.0.0/0 192.0.2.2\n  no ip route 0.0.0.0/0 192.0.2.1');
		expect(fix('ip default-gateway 192.0.2.1', 'ip default-gateway 192.0.2.2')).toBe('ip default-gateway 192.0.2.2');
		// Another distance for the same next hop is the same route.
		expect(fix('ip route 10.0.0.0 255.0.0.0 192.0.2.1 10', 'ip route 10.0.0.0 255.0.0.0 192.0.2.1 20')).toBe('no ip route 10.0.0.0 255.0.0.0 192.0.2.1 10\nip route 10.0.0.0 255.0.0.0 192.0.2.1 20');
	});

	it('never leaves a neighbor without its route-map, or a route-map entry without a match', () => {
		expect(fix('router bgp 65000\n neighbor 192.0.2.1 route-map A out', 'router bgp 65000\n neighbor 192.0.2.1 route-map B out')).toBe('router bgp 65000\n neighbor 192.0.2.1 route-map B out');
		expect(fix('route-map R permit 10\n match ip address prefix-list A B', 'route-map R permit 10\n match ip address prefix-list B C')).toBe('route-map R permit 10\n match ip address prefix-list C\n no match ip address prefix-list A');
		expect(fix('route-map R permit 10\n match tag 5', 'route-map R permit 10\n match ip address X')).toBe('route-map R permit 10\n match ip address X\n no match tag 5');
	});

	it('takes an address off one interface before another gets it', () => {
		const ports = (a: string, b: string) => `interface Gi1\n ip address ${a} 255.255.255.0\ninterface Gi2\n ip address ${b} 255.255.255.0`;
		expect(fix(ports('192.0.2.1', '198.51.100.1'), ports('198.51.100.1', '203.0.113.1'))).toBe('interface Gi2\n no ip address\ninterface Gi1\n ip address 198.51.100.1 255.255.255.0\ninterface Gi2\n ip address 203.0.113.1 255.255.255.0');
	});

	it('sets the VRF before the addresses it would remove, and HSRP groups again after it', () => {
		expect(fix('interface Vlan1\n ip address 192.0.2.1 255.255.255.0', 'interface Vlan1\n ip address 192.0.2.2 255.255.255.0\n vrf forwarding A')).toBe('interface Vlan1\n vrf forwarding A\n ip address 192.0.2.2 255.255.255.0');
		const svi = (vrf: string) => `interface Vlan1\n  vrf member ${vrf}\n  ip address 192.0.2.2/24\n  hsrp 1\n    ip 192.0.2.1`;
		expect(fix(svi('A'), svi('B'), 'nxos')).toBe(svi('B'));
	});

	it('sets a primary address before a secondary one', () => {
		const port = (primary: string, secondary: string) => `interface Gi1\n ip address ${secondary} 255.255.255.0 secondary\n ip address ${primary} 255.255.255.0`;
		expect(fix(port('192.0.2.1', '192.0.2.2'), port('192.0.2.2', '192.0.2.1'))).toBe('interface Gi1\n no ip address 192.0.2.2 255.255.255.0 secondary\n ip address 192.0.2.2 255.255.255.0\n ip address 192.0.2.1 255.255.255.0 secondary');
	});

	it('creates a child policy before its parent, and removes users before what they use', () => {
		const child = 'policy-map CHILD\n class class-default\n  fair-queue';
		const parent = (more: string) => `policy-map PARENT\n class class-default\n  shape average 1000${more}`;
		expect(fix(parent(''), `${parent('\n  service-policy CHILD')}\n${child}`)).toBe(`${child}\npolicy-map PARENT\n class class-default\n  service-policy CHILD`);
		expect(fix('flow record R\n match ipv4 tos\nflow monitor M\n record R\ninterface Gi1\n ip flow monitor M input', 'interface Gi1\n description x')).toBe('interface Gi1\n no ip flow monitor M input\n description x\nno flow monitor M\nno flow record R');
	});

	it('warns before it opens a line, or removes the management address or a user', () => {
		expect(notes('line vty 0 4\n login local', 'line vty 0 4\n transport input ssh')).toEqual(['no login local: warning']);
		expect(notes('username old secret 9 x', 'hostname a')).toEqual(['no username old: warning']);
		expect(remediate('interface mgmt0\n  ip address 192.0.2.1/24', 'hostname a', 'nxos').warnings[0]).toContain('management access');
	});
});

describe('the section the device is in', () => {
	const run = 'router bgp 65000\n  neighbor 192.0.2.1\n    remote-as 65001';
	const want = `${run}\n    address-family l2vpn evpn\n    description leaf\n  address-family ipv4 unicast\n    network 10.0.0.0/8`;

	// "address-family" under an NX-OS neighbor is the neighbor's own.
	it('is entered again where a line could be taken by the one before', () => {
		expect(fix(run, want, 'nxos')).toBe(
			'router bgp 65000\n  neighbor 192.0.2.1\n    address-family l2vpn evpn\nrouter bgp 65000\n  neighbor 192.0.2.1\n    description leaf\nrouter bgp 65000\n  address-family ipv4 unicast\n    network 10.0.0.0/8',
		);
	});

	it('is entered by a task of its own in the playbook', () => {
		const r = remediate(run, want, 'nxos');
		expect(ansibleTasks(r).map((t) => [t.parents.length, t.lines.map((l) => l.text)])).toEqual([
			[2, ['address-family l2vpn evpn']],
			[2, ['description leaf']],
			[2, ['network 10.0.0.0/8']],
		]);
		expect(toYaml(r, DEFAULT_OPTIONS, 'x')).toContain('match: none');
	});
});

// A stricter device than the one in config-remediate.test.ts, and not built from the tool's rules: it
// refuses what a router refuses, and adds a class at the end of a policy.
describe('random configurations on a strict device', () => {
	let seed = 31;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return (seed >> 8) % n;
	};
	const pick = <T,>(xs: readonly T[]) => xs[rand(xs.length)];
	const some = <T,>(xs: readonly T[]) => xs.filter(() => rand(2));
	const shuffle = <T,>(xs: readonly T[]) => {
		const pool = [...xs];
		return xs.map(() => pool.splice(rand(pool.length), 1)[0]);
	};

	function config(): string {
		const out: string[] = [];
		const vrfs = some(['RED', 'BLUE']);
		for (const v of vrfs) out.push(`vrf definition ${v}`, ' address-family ipv4', ' exit-address-family');
		for (const c of ['A', 'B', 'C']) out.push(`class-map match-any ${c}`, ` match dscp ${pick(['ef', 'cs5'])}`);
		const child = rand(2) === 0;
		const parent = [`policy-map P`, ...shuffle(some(['A', 'B', 'C'])).flatMap((c) => [` class ${c}`, `  set dscp ${pick(['af11', 'af21'])}`]), ' class class-default', '  shape average 1000', ...(child ? ['  service-policy CHILD'] : [])];
		const kid = child ? ['policy-map CHILD', ' class A', '  priority'] : [];
		out.push(...(rand(2) ? [...parent, ...kid] : [...kid, ...parent]));
		for (const seq of some([10, 20])) out.push(`route-map R ${pick(['permit', 'deny'])} ${seq}`, ...some([` match tag ${shuffle(['1', '2', '3']).slice(0, 2).sort().join(' ')}`, ` set metric ${pick([5, 6])}`]));
		for (const t of some([1, 2])) out.push(`track ${t} interface ${pick(['Gi1', 'Gi2'])} line-protocol`);
		const nets = shuffle(['10.0.1.1', '10.0.2.1', '10.0.3.1', '10.0.4.1']);
		for (const i of ['GigabitEthernet1', 'GigabitEthernet2', 'GigabitEthernet3']) {
			const lines = [rand(3) && vrfs.length ? ` vrf forwarding ${pick(vrfs)}` : '', rand(4) ? ` ip address ${nets.pop()} 255.255.255.0` : ' no ip address', rand(2) ? ` service-policy output P` : ''];
			out.push(`interface ${i}`, ...shuffle(lines.filter(Boolean)));
		}
		for (const hop of some(['10.9.9.1', '10.9.9.2'])) out.push(`ip route 0.0.0.0 0.0.0.0 ${hop}${pick(['', ' 200'])}`);
		return out.join('\n');
	}

	class Device {
		vrfs = new Set<string>();
		classes = new Map<string, Set<string>>();
		policies = new Map<string, { name: string; lines: Set<string> }[]>();
		maps = new Map<string, { action: string; tags: Set<string>; metric: string }>();
		tracks = new Map<string, string>();
		ports = new Map<string, { vrf: string; address: string; policy: string }>();
		routes = new Map<string, string>();
		trace = '';

		no(line: string): never {
			throw new Error(`refused: ${line}\n${this.trace}`);
		}

		type(script: string) {
			this.trace = script;
			let where: string[] = [];
			for (const raw of script.split('\n').filter(Boolean)) {
				const depth = raw.length - raw.trimStart().length;
				where = where.slice(0, depth);
				this.line(raw.trim(), where);
				where.push(raw.trim());
			}
		}

		line(text: string, where: string[]) {
			const off = text.startsWith('no ');
			const w = (off ? text.slice(3) : text).split(' ');
			const [top, sub] = where;
			if (!top) return this.global(text, off, w);
			if (top.startsWith('policy-map')) {
				const list = this.policies.get(top.split(' ')[1])!;
				if (!sub) {
					const at = list.findIndex((c) => c.name === w[1]);
					if (off) return at < 0 ? this.no(text) : list.splice(at, 1);
					if (!this.classes.has(w[1]) && w[1] !== 'class-default') this.no(text);
					if (at < 0) list.push({ name: w[1], lines: new Set() });
					return;
				}
				const lines = list.find((c) => c.name === sub.split(' ')[1])!.lines;
				if (off) return lines.delete(w.join(' ')) || this.no(text);
				if (w[0] === 'service-policy' && !this.policies.has(w[1])) this.no(text);
				return lines.add(text);
			}
			if (top.startsWith('class-map')) return off ? this.classes.get(top.split(' ').at(-1)!)!.delete(w.join(' ')) : this.classes.get(top.split(' ').at(-1)!)!.add(text);
			if (top.startsWith('route-map')) {
				const entry = this.maps.get(top.split(' ')[3])!;
				if (w[0] === 'match') for (const t of w.slice(2)) off ? entry.tags.delete(t) : entry.tags.add(t);
				else entry.metric = off ? '' : w[2];
				return;
			}
			if (!top.startsWith('interface')) return;
			const name = top.replace(/^interface (Gi|GigabitEthernet)/, '');
			const port = this.ports.get(name)!;
			if (w[0] === 'vrf') {
				if (!off && !this.vrfs.has(w[2])) this.no(text);
				Object.assign(port, { vrf: off ? '' : w[2], address: '' });
			} else if (w[0] === 'ip') {
				if (!off && [...this.ports].some(([n, p]) => n !== name && p.vrf === port.vrf && p.address === w[2])) this.no(text);
				port.address = off ? '' : w[2];
			} else if (off) port.policy = '';
			else {
				if (port.policy || !this.policies.has(w[2])) this.no(text);
				port.policy = w[2];
			}
		}

		global(text: string, off: boolean, w: string[]) {
			const used = (name: string, word: string) => [...this.policies.values()].some((l) => l.some((c) => (word === 'class' ? c.name === name : c.lines.has(`service-policy ${name}`))));
			const name = w.at(-1)!;
			switch (w[0]) {
				case 'vrf':
					if (!off) return this.vrfs.add(name);
					this.vrfs.delete(name);
					for (const p of this.ports.values()) if (p.vrf === name) Object.assign(p, { vrf: '', address: '' });
					return;
				case 'class-map':
					if (off) return used(name, 'class') ? this.no(text) : this.classes.delete(name);
					return this.classes.has(name) || this.classes.set(name, new Set());
				case 'policy-map':
					if (off) return used(name, 'policy') || [...this.ports.values()].some((p) => p.policy === name) ? this.no(text) : this.policies.delete(name);
					return this.policies.has(name) || this.policies.set(name, []);
				case 'route-map': {
					const known = this.maps.get(w[3]);
					if (off) return this.maps.delete(w[3]) || this.no(text);
					if (known && known.action !== w[2]) this.no(text);
					return known || this.maps.set(w[3], { action: w[2], tags: new Set(), metric: '' });
				}
				case 'track':
					if (off) return this.tracks.delete(w[1]) || this.no(text);
					return this.tracks.has(w[1]) ? this.no(text) : this.tracks.set(w[1], w[3]);
				case 'interface':
					return this.ports.set(name.replace(/^(Gi|GigabitEthernet)/, ''), this.ports.get(name.replace(/^(Gi|GigabitEthernet)/, '')) ?? { vrf: '', address: '', policy: '' });
				case 'ip': {
					const hop = w[4];
					if (off) return this.routes.delete(hop) || this.no(text);
					return this.routes.set(hop, w[5] ?? '');
				}
			}
		}

		state() {
			const { vrfs, classes, policies, maps, tracks, ports, routes } = this;
			const sorted = (x: Iterable<unknown>): unknown[] => [...x].map((v) => JSON.stringify(v, (_, y) => (y instanceof Set ? [...y].sort() : y))).sort();
			// class-default is always last, wherever it is written.
			const policy = [...policies].map(([n, l]) => [n, l.filter((c) => c.name !== 'class-default'), l.filter((c) => c.name === 'class-default' && c.lines.size)]);
			return { vrfs: sorted(vrfs), classes: sorted(classes), policies: sorted(policy), maps: sorted(maps), tracks: sorted(tracks), ports: sorted(ports), routes: sorted(routes) };
		}
	}

	// A configuration as it is loaded at boot: in an order where each line is taken.
	const load = (text: string) => {
		const d = new Device();
		d.type(remediate('hostname empty', `hostname empty\n${text}`, 'ios').text);
		return d;
	};
	// The state read straight from the text, with no help from the tool, to check `load`.
	const count = (text: string, re: RegExp) => [...text.matchAll(re)].length;

	it('end as intended, and back again with the undo commands, with nothing refused', () => {
		for (let round = 0; round < 400; round++) {
			const [run, want] = [config(), config()];
			const device = load(run);
			const [before, after] = [device.state(), load(want).state()];
			expect(after.ports.filter((p) => /"address":"1/.test(String(p))).length).toBe(count(want, /^ ip address /gm));
			expect(after.ports.filter((p) => /"vrf":"[RB]/.test(String(p))).length).toBe(count(want, /^ vrf forwarding /gm));
			const script = remediate(run, want, 'ios').text;
			device.type(script);
			expect({ run, want, script, state: device.state() }).toEqual({ run, want, script, state: after });
			const undo = remediate(want, run, 'ios').text;
			device.type(undo);
			expect({ run, want, undo, state: device.state() }).toEqual({ run, want, undo, state: before });
		}
	});
});
