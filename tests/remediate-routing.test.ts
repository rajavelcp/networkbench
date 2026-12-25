import { describe, expect, it } from 'vitest';
import { remediate } from '../src/lib/config/remediate';

// The second bug search of 2026-12-25: NX-OS, and BGP and OSPF on both platforms. Random configurations
// are put on a model of the device that refuses what a device refuses. Its rules come from Cisco's
// command references and guides, Cisco's node utils for NX-OS and Ansible's modules, not from the tool.

type Rand = { n: (n: number) => number; pick: <T>(xs: readonly T[]) => T; some: <T>(xs: readonly T[]) => T[]; shuffle: <T>(xs: readonly T[]) => T[] };
function random(seed: number): Rand {
	const n = (max: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return (seed >> 8) % max;
	};
	return {
		n,
		pick: (xs) => xs[n(xs.length)],
		some: (xs) => xs.filter(() => n(2)),
		shuffle: (xs) => {
			const pool = [...xs];
			return xs.map(() => pool.splice(n(pool.length), 1)[0]);
		},
	};
}

// Lines of a section: a header, then lines or sections under it.
type Section = [string, ...(string | Section)[]];
const write = (s: string | Section, step: string, depth = 0): string[] => (typeof s === 'string' ? [step.repeat(depth) + s] : [step.repeat(depth) + s[0], ...s.slice(1).flatMap((c) => write(c, step, depth + 1))]);
const text = (sections: Section[], step: string) => sections.flatMap((s) => write(s, step)).join('\n');

abstract class Device {
	trace = '';
	refuse(why: string): never {
		throw new Error(`refused: ${why}\n${this.trace}`);
	}
	type(script: string, step: number) {
		this.trace = script;
		let where: string[] = [];
		for (const raw of script.split('\n').filter(Boolean)) {
			where = where.slice(0, (raw.length - raw.trimStart().length) / step);
			this.line(raw.trim(), where);
			where.push(raw.trim());
		}
		return this;
	}
	abstract line(line: string, where: string[]): void;
}

// --- NX-OS

class Nexus extends Device {
	// Every setting by the section it is in, then by what it sets.
	sections = new Map<string, Map<string, string>>();

	get(where: string, make = false) {
		if (make && !this.sections.has(where)) this.sections.set(where, new Map());
		return this.sections.get(where);
	}
	drop(where: string) {
		for (const k of [...this.sections.keys()]) if (k === where || k.startsWith(`${where} > `)) this.sections.delete(k);
	}
	all(re: RegExp) {
		return [...this.sections].filter(([k]) => re.test(k));
	}

	line(line: string, where: string[]) {
		const path = where.map((w) => this.name(w)).join(' > ');
		if (where.length && !this.get(path)) this.refuse(`${line} (no ${path})`);
		const word = /^(no|default) /.exec(line)?.[1];
		const body = word ? line.slice(word.length + 1) : line;
		const here = path ? `${path} > ${this.name(body)}` : this.name(body);
		if (this.opens(body, where)) return this.section(line, body, here, !!word);
		this.setting(line, body, word, path, this.get(path)!);
	}

	name(header: string) {
		return header.replace(/^(route-map \S+) (permit|deny)/, '$1').replace(/^(member vni \d+) associate-vrf$/, '$1');
	}

	opens(body: string, where: string[]) {
		if (!where.length) return true;
		if (where[0].startsWith('interface nve')) return body.startsWith('member vni');
		return /^router /.test(where[0]) && /^(vrf \S+|neighbor \S+|template peer \S+|address-family .+)$/.test(body);
	}

	section(line: string, body: string, here: string, off: boolean) {
		if (/^vlan \S*[,-]/.test(body)) {
			for (const part of body.slice(5).split(',')) {
				const [lo, hi] = part.split('-').map(Number);
				for (let v = lo; v <= (hi || lo); v++) this.section(line, `vlan ${v}`, `vlan ${v}`, off);
			}
			return;
		}
		const used = (re: RegExp) => this.all(/./).some(([, s]) => [...s.values()].some((v) => re.test(v)));
		if (off) {
			if (!this.get(here)) this.refuse(line);
			if (/^interface loopback/.test(body) && used(new RegExp(`(update-source|source-interface) ${body.slice(10)}$`))) this.refuse(`${line} (in use)`);
			if (/template peer/.test(body) && used(new RegExp(`inherit peer ${body.split(' ')[2]}$`))) this.refuse(`${line} (in use)`);
			return this.drop(here);
		}
		const known = this.get(here);
		const kind = / associate-vrf$/.test(body) ? 'vrf' : (/^route-map \S+ (permit|deny)/.exec(body)?.[1] ?? '');
		if (known && (/^(member vni|route-map)/.test(body)) && known.get('kind') !== kind) this.refuse(`${line} (another kind is there)`);
		this.get(here, true)!.set('kind', kind);
	}

	setting(line: string, body: string, word: string | undefined, path: string, s: Map<string, string>) {
		const off = word === 'no';
		const w = body.split(' ');
		const one = (key: string) => {
			if (!word) return void s.set(key, body);
			if (!s.has(key)) this.refuse(`${line} (not set)`);
			s.delete(key);
		};
		const [first] = w;
		if (first === 'shutdown') return void s.set('shutdown', word ? 'no' : 'yes');
		if (/passive-interface$/.test(body) && path.startsWith('interface')) return void (word === 'default' ? s.delete('passive') : s.set('passive', off ? 'no' : 'yes'));
		if (word === 'default') this.refuse(line);
		if (first === 'vn-segment' || first === 'vni') {
			const others = this.all(first === 'vni' ? /^vrf context/ : /^vlan /).filter(([k]) => k !== path);
			if (!word && (s.has(first) || others.some(([, o]) => o.get(first) === body))) this.refuse(`${line} (in use)`);
			return one(first);
		}
		if (first === 'source-interface') {
			if (s.get('shutdown') !== 'yes' && s.has(first)) this.refuse(`${line} (NVE is up)`);
			return one(first);
		}
		if (first === 'mcast-group' || first === 'ingress-replication') {
			if (!word && s.has(first === 'mcast-group' ? 'ingress-replication' : 'mcast-group')) this.refuse(line);
			return one(first);
		}
		if (/^vrf member/.test(body)) {
			for (const k of [...s.keys()]) if (/^(ip|passive|ospf)/.test(k)) s.delete(k);
			return one('vrf');
		}
		if (/^ip address/.test(body)) {
			const clash = this.all(/^interface/).some(([k, o]) => k !== path && o.get('vrf') === s.get('vrf') && o.get('ip address') === body);
			if (!word && clash) this.refuse(`${line} (overlaps)`);
			return one('ip address');
		}
		if (/^ip router ospf/.test(body)) {
			if (!word && s.has('ospf area') && s.get('ospf area')!.split(' ')[3] !== w[3]) this.refuse(line);
			return one('ospf area');
		}
		if (/^match /.test(body)) {
			const at = w[1] === 'tag' ? 2 : 4;
			const key = w.slice(0, at).join(' ');
			const values = new Set(s.get(key)?.split(' ') ?? []);
			for (const v of w.slice(at)) if (off ? !values.delete(v) : !values.add(v)) this.refuse(line);
			return void (values.size ? s.set(key, [...values].sort().join(' ')) : s.delete(key));
		}
		if (first === 'network' || first === 'redistribute') {
			const key = body.replace(/ route-map .*/, '');
			// Whether the line without its route-map takes the old one off is not stated, so it does not.
			if (!word && !/ route-map /.test(body) && / route-map /.test(s.get(key) ?? '')) return;
			return one(key);
		}
		if (/^route-map \S+ (in|out)$/.test(body)) return one(`route-map ${w[2]}`);
		if (first === 'inherit' && !word && !this.get(`${path.split(' > ')[0]} > template peer ${w[2]}`)) this.refuse(line);
		if (/^send-community/.test(body)) return one(body);
		if (first === 'area') return one(/ (stub|nssa)/.test(body) ? `${w[1]} type` : `${w[1]} ${w[2]}`);
		return one(w.length > 2 && !/^(timers|update|remote|inherit)/.test(first) ? w.slice(0, 2).join(' ') : first);
	}

	state() {
		return [...this.sections].map(([k, s]) => `${k}: ${[...s].filter(([key, v]) => !(key === 'shutdown' && /neighbor/.test(k) && v === 'no')).map((e) => e.join('=')).sort().join('; ')}`).sort();
	}
}

function nexus(r: Rand): { shown: string; typed: string } {
	const { n, pick, some, shuffle } = r;
	const areas = ['0.0.0.0', '0.0.0.1'];
	const vnis = shuffle([100, 200, 300]);
	const l3 = shuffle([5000, 6000]);
	const vlans = some([10, 20, 30]).map((v): Section => [`vlan ${v}`, `name V${pick(['A', 'B'])}`, ...(n(3) ? [`vn-segment ${vnis.pop()}`] : [])]);
	const vrfs = some(['RED', 'BLUE']);
	const contexts = vrfs.map((v): Section => [`vrf context ${v}`, 'rd auto', ...(n(2) ? [`vni ${l3.pop()}`] : [])]);
	const map = (name: string): Section[] => [10, ...some([20])].map((seq): Section => [`route-map ${name} ${pick(['permit', 'permit', 'deny'])} ${seq}`, `match ip address prefix-list ${shuffle(['P', 'Q', 'S']).slice(0, 1 + n(2)).sort().join(' ')}`, ...some([`set metric ${pick([5, 6])}`])]);
	const maps = some(['M1', 'M2', 'M3']).concat('M4');
	const loops = [pick(['loopback0', 'loopback1']), 'loopback2'];
	const nets = shuffle(['10.0.1.1/24', '10.0.2.1/24', '10.0.3.1/24', '10.0.4.1/24', '10.0.5.1/24']);
	const tag = pick(['UNDERLAY', 'UNDERLAY', '1']);
	const port = (name: string): Section => [
		`interface ${name}`,
		...(n(3) ? ['no shutdown'] : ['shutdown']),
		...(vrfs.length && !n(3) ? [`vrf member ${pick(vrfs)}`] : []),
		`ip address ${nets.pop()}`,
		...(n(3) ? [`ip router ospf ${tag} area ${pick(areas)}`, ...some([`ip ospf cost ${pick([10, 20])}`, `${pick(['', 'no '])}ip ospf passive-interface`])] : []),
	];
	const members = some([100, 200]).map((v): Section => [`member vni ${v}`, n(2) ? `mcast-group 239.1.1.${pick([1, 2])}` : 'ingress-replication protocol bgp']);
	if (n(2)) members.push([`member vni 5000${n(2) ? ' associate-vrf' : ''}`]);
	const family = (more: string[]): Section => ['address-family ipv4 unicast', ...more];
	const processFamily = () => family([...some(['10.0.0.0/8', '2.0.0.0/8']).map((p) => `network ${p}${n(2) ? ` route-map ${pick(maps)}` : ''}`), ...some(['direct', 'ospf A', 'ospf B']).map((p) => `redistribute ${p} route-map ${pick(maps)}`), ...(n(2) ? [`maximum-paths ${pick([4, 8])}`] : [])]);
	const templates = some(['T1', 'T2']);
	const neighbor = (ip: string): Section => [
		`neighbor ${ip}`,
		...(templates.length && n(2) ? [`inherit peer ${pick(templates)}`] : [`remote-as ${pick([65001, 65002])}`]),
		...some([`description d${n(2)}`, `update-source ${pick(loops)}`, `timers ${pick(['3 9', '10 30'])}`]),
		...(n(4) ? [] : ['shutdown']),
		...(n(3) ? [family(some([`route-map ${pick(maps)} in`, `route-map ${pick(maps)} out`, 'send-community', 'send-community extended', 'next-hop-self']))] : []),
	];
	const peers = () => some(['192.0.2.1', '2001:db8::1']).map(neighbor);
	const sections: Section[] = [
		...vlans,
		...maps.flatMap(map),
		...contexts,
		...['Ethernet1/1', 'Ethernet1/2'].map(port),
		...loops.map((l): Section => [`interface ${l}`, `ip address 10.255.0.${l.slice(8)}/32`]),
		['interface nve1', pick(['no shutdown', 'no shutdown', 'shutdown']), `source-interface ${pick(loops)}`, ...members],
		[`router ospf ${tag}`, `router-id 1.1.1.${pick([1, 2])}`, ...some([`area 0.0.0.1 ${pick(['nssa', 'stub'])}`, 'passive-interface default', `redistribute direct route-map ${pick(maps)}`, `auto-cost reference-bandwidth ${pick([100, 400])} Gbps`])],
		['router bgp 65000', `router-id 1.1.1.${pick([1, 2])}`, processFamily(), ...templates.map((t): Section => [`template peer ${t}`, `remote-as ${pick([65001, 65002])}`]), ...peers(), ...some(vrfs).map((v): Section => [`vrf ${v}`, processFamily(), ...peers()])],
	];
	const shown = text(sections, '  ');
	// The same, as a person may write it: other spellings, and the sections of BGP in another order.
	const loose = sections.map((s): Section => (s[0].startsWith('router bgp') ? [s[0], ...shuffle(s.slice(1))] : s));
	const typed = text(shuffle(loose), '  ')
		.replace(/area 0\.0\.0\.(\d)/g, 'area $1')
		.replace(/(ip address \S+)\/24/g, '$1 255.255.255.0')
		.replace(/network (\S+)\/8/g, 'network $1 mask 255.0.0.0')
		.replace(/2001:db8::1/g, '2001:DB8:0:0::1')
		.replace(/send-community\n(\s+)send-community extended/g, 'send-community both');
	return { shown, typed };
}

describe('random NX-OS configurations on a strict device', () => {
	it('end as intended, and back again with the undo commands, with nothing refused', () => {
		const r = random(11);
		for (let round = 0; round < 500; round++) {
			const [run, want] = [nexus(r), nexus(r)];
			const load = (t: string) => new Nexus().type(t, 2).state();
			expect(remediate(run.shown, run.typed, 'nxos').text).toBe('');
			const device = new Nexus().type(run.shown, 2);
			const script = remediate(run.shown, want.typed, 'nxos').text;
			device.type(script, 2);
			expect({ run: run.shown, want: want.typed, script, state: device.state() }).toEqual({ run: run.shown, want: want.typed, script, state: load(want.shown) });
			const undo = remediate(want.typed, run.shown, 'nxos').text;
			device.type(undo, 2);
			expect({ run: run.shown, want: want.typed, undo, state: device.state() }).toEqual({ run: run.shown, want: want.typed, undo, state: load(run.shown) });
		}
	});
});

// --- BGP and OSPF on IOS

class Router extends Device {
	bgp = new Map<string, string>(); // global lines, and templates as "template T > line"
	peers = new Map<string, Map<string, string>>(); // neighbor: what is set outside address families
	families = new Map<string, Map<string, string>>([['ipv4', new Map()]]); // family: "neighbor X word" or a line
	ospf = new Map<string, string>();
	ports = new Map<string, Map<string, string>>();

	line(line: string, where: string[]) {
		const off = line.startsWith('no ');
		const body = off ? line.slice(3) : line;
		const w = body.split(' ');
		const [top, sub] = where;
		if (!top) {
			if (off) this.refuse(line);
			if (w[0] === 'interface' && !this.ports.has(w[1])) this.ports.set(w[1], new Map());
			return;
		}
		if (top.startsWith('interface')) return this.port(line, body, off, this.ports.get(top.split(' ')[1])!);
		if (top.startsWith('router ospf')) return this.process(line, body, off);
		if (sub?.startsWith('template')) return void (off ? this.bgp.delete(`${sub} > ${w[0]}`) || this.refuse(line) : this.bgp.set(`${sub} > ${w[0]}`, body));
		if (sub) return this.family(line, body, off, sub.split(' ')[1]);
		if (w[0] === 'address-family') {
			if (off) this.families.set(w[1], new Map());
			else if (!this.families.has(w[1])) this.families.set(w[1], new Map());
			return;
		}
		if (w[0] === 'template') {
			if (!off) return void this.bgp.set(body, '');
			if ([...this.peers.values()].some((p) => p.get('inherit') === `inherit peer-session ${w[2]}`)) this.refuse(`${line} (in use)`);
			for (const k of [...this.bgp.keys()]) if (k === body || k.startsWith(`${body} >`)) this.bgp.delete(k);
			return;
		}
		if (/^bgp (router-id|default)/.test(body)) return void (w[1] === 'default' ? (off ? this.bgp.set('default', 'no') : this.bgp.delete('default')) : off ? this.bgp.delete(w[1]) : this.bgp.set(w[1], body));
		if (w[0] !== 'neighbor') return this.family(line, body, off, 'ipv4');
		const known = this.peers.get(w[1]);
		if (w[2] === 'remote-as' || w[2] === 'inherit' || (w[2] === 'peer-group' && !w[3])) {
			if (off && !known) this.refuse(line);
			// Whether a neighbor stays without an AS is not stated, so it goes.
			if (off && (w[2] !== 'inherit' || !known!.has('remote-as'))) {
				this.peers.delete(w[1]);
				for (const f of this.families.values()) for (const k of [...f.keys()]) if (k.startsWith(`neighbor ${w[1]} `)) f.delete(k);
				return;
			}
			if (off) return void known!.delete('inherit');
			if (w[2] === 'inherit' && !this.bgp.has(`template peer-session ${w[4]}`)) this.refuse(line);
			if (!known) {
				this.peers.set(w[1], new Map());
				if (w[2] !== 'peer-group' && this.bgp.get('default') !== 'no') this.families.get('ipv4')!.set(`neighbor ${w[1]} activate`, '');
			}
			return void this.peers.get(w[1])!.set(w[2], w.slice(2).join(' '));
		}
		if (!known) this.refuse(`${line} (no neighbor)`);
		if (!/^(description|shutdown|update-source|timers)$/.test(w[2])) return this.family(line, body, off, 'ipv4');
		if (off) return void (known!.delete(w[2]) || this.refuse(line));
		known!.set(w[2], w.slice(2).join(' '));
	}

	family(line: string, body: string, off: boolean, name: string) {
		const f = this.families.get(name) ?? this.refuse(line);
		const w = body.split(' ');
		if (w[0] === 'neighbor') {
			if (!this.peers.has(w[1])) this.refuse(`${line} (no neighbor)`);
			const active = `neighbor ${w[1]} activate`;
			if (body === active) {
				if (!off) return void f.set(active, '');
				for (const k of [...f.keys()]) if (k.startsWith(`neighbor ${w[1]} `)) f.delete(k);
				return;
			}
			if (name !== 'ipv4' && !f.has(active)) this.refuse(`${line} (activate the neighbor first)`);
			const key = `neighbor ${w[1]} ${w[2]}${/^(in|out)$/.test(w[4] ?? '') ? ` ${w[4]}` : ''}`;
			if (off) return void (f.delete(key) || this.refuse(`${line} (not set)`));
			if (w[2] === 'default-originate' && !w[3] && / route-map/.test(f.get(key) ?? '')) return;
			return void f.set(key, body);
		}
		if (w[0] === 'redistribute') return this.redistribute(line, body, off, f);
		const key = w[0] === 'network' ? body.replace(/ route-map .*/, '') : w[0] === 'maximum-paths' ? w.slice(0, -1).join(' ') : body;
		if (off) return void (f.delete(key) || this.refuse(`${line} (not set)`));
		if (w[0] === 'network' && !/ route-map/.test(body) && / route-map/.test(f.get(key) ?? '')) return;
		f.set(key, body);
	}

	// "Using the no Form of the redistribute Command": with options it takes off the options only.
	redistribute(line: string, body: string, off: boolean, s: Map<string, string>) {
		const m = /^(redistribute (?:static|connected|ospf \d+))(.*)$/.exec(body)!;
		const parse = (t: string) => new Map([...t.matchAll(/ (subnets|(?:metric|route-map|tag) \S+)/g)].map((x) => [x[1].split(' ')[0], x[1]]));
		const now = parse(s.get(m[1]) ?? '');
		if (off && !s.has(m[1])) this.refuse(line);
		if (off && !m[2]) return void s.delete(m[1]);
		for (const [k, v] of parse(m[2])) off ? now.delete(k) : now.set(k, v);
		s.set(m[1], [...now.values()].sort().map((v) => ` ${v}`).join(''));
	}

	process(line: string, body: string, off: boolean) {
		const s = this.ospf;
		const w = body.split(' ');
		if (w[0] === 'redistribute') return this.redistribute(line, body, off, s);
		if (w[0] === 'passive-interface') {
			const passive = s.get('passive default') === 'yes';
			if (w[1] === 'default') {
				for (const k of [...s.keys()]) if (k.startsWith('port ')) s.delete(k);
				return void (off ? s.delete('passive default') : s.set('passive default', 'yes'));
			}
			return void (off === passive ? s.set(`port ${w[1]}`, off ? 'active' : 'passive') : s.delete(`port ${w[1]}`));
		}
		if (w[0] === 'area') {
			const key = `area ${w[1]} type`;
			if (!off && s.has(key)) this.refuse(`${line} (has a type)`);
			return void (off ? s.delete(key) || this.refuse(line) : s.set(key, body));
		}
		if (w[0] === 'network') {
			const key = w.slice(0, 3).join(' ');
			if (!off && s.has(key)) this.refuse(line);
			return void (off ? s.delete(key) || this.refuse(line) : s.set(key, body));
		}
		const key = w[0];
		if (off) return void (s.delete(key) || this.refuse(line));
		s.set(key, body);
	}

	port(line: string, body: string, off: boolean, s: Map<string, string>) {
		const w = body.split(' ');
		const key = w.slice(0, w[2] === 'message-digest-key' ? 4 : 3).join(' ');
		if (off) return void (s.delete(key) || this.refuse(line));
		if (w[2] === 'message-digest-key' && s.has(key)) this.refuse(`${line} (the key exists)`);
		s.set(key, body);
	}

	state() {
		const flat = (m: Map<string, unknown>): string[] => [...m].map(([k, v]) => `${k}: ${v instanceof Map ? flat(v).join('; ') : v}`).sort();
		return { bgp: flat(this.bgp), peers: flat(this.peers), families: flat(this.families).filter((f) => !/^\S+: $/.test(f)), ospf: flat(this.ospf), ports: flat(this.ports) };
	}
}

function ios(r: Rand): { shown: string; typed: string } {
	const { n, pick, some, shuffle } = r;
	const maps = ['M1', 'M2'];
	const none = n(2) === 0;
	const templates = some(['S1', 'S2']);
	const peers = some(['192.0.2.1', '192.0.2.2', '2001:DB8::1']);
	const settings = (p: string, always: string[] = []) => [...always, ...some([`neighbor ${p} route-map ${pick(maps)} in`, `neighbor ${p} route-map ${pick(maps)} out`, `neighbor ${p} next-hop-self`, `neighbor ${p} default-originate${n(2) ? ` route-map ${pick(maps)}` : ''}`])];
	const network = () => some(['10.0.0.0', '172.20.0.0 mask 255.255.255.0']).map((p) => `network ${p}${n(2) ? ` route-map ${pick(maps)}` : ''}`);
	const options = (more: string[]) => [`metric ${pick([5, 6])}`, `route-map ${pick(maps)}`, ...more].filter(() => n(2)).map((o) => ` ${o}`).join('');
	const globals = [`bgp router-id 1.1.1.${pick([1, 2])}`, ...(none ? ['no bgp default ipv4-unicast'] : [])];
	const own = peers.flatMap((p) => [templates.length && n(2) ? `neighbor ${p} inherit peer-session ${pick(templates)}` : `neighbor ${p} remote-as ${pick([65001, 65002])}`, ...some([`neighbor ${p} description d${n(2)}`, `neighbor ${p} update-source Loopback${n(2)}`, `neighbor ${p} shutdown`])]);
	const off = peers.filter(() => n(3) === 0);
	const lines = [...network(), ...some(['static', 'connected']).map((p) => `redistribute ${p}${options([])}`), ...peers.filter((p) => !off.includes(p)).flatMap((p) => settings(p)), ...some([`maximum-paths ${pick([2, 4])}`, `maximum-paths ibgp ${pick([2, 4])}`])];
	const states = peers.map((p) => `${off.includes(p) ? 'no ' : ''}neighbor ${p} activate`);
	const vpn: Section = ['address-family vpnv4', ...some(peers).flatMap((p) => settings(p, [`neighbor ${p} activate`]))];
	const head = [...globals, ...templates.map((t): Section => [`template peer-session ${t}`, `remote-as ${pick([65001, 65002])}`])];
	const shownBgp: Section = ['router bgp 65000', ...head, ...own, ['address-family ipv4', ...states, ...lines], ...(vpn.length > 1 ? [vpn] : [])];
	// Written without the family where that means the same: every neighbor active, or every one off.
	const flat = none ? off.length === peers.length : off.length === 0;
	const vpnTyped: Section = [vpn[0], ...shuffle(vpn.slice(1))];
	const typedBgp: Section = ['router bgp 65000', ...shuffle(templates.length ? head.slice(globals.length) : []), ...globals, ...own, ...(flat && n(2) ? lines : [['address-family ipv4', ...shuffle([...states, ...lines])] as Section]), ...(vpn.length > 1 ? [vpnTyped] : [])];
	const hello = pick([5, 10]);
	const ports = ['Gi1', 'Gi2'].map((p): Section => [`interface ${p}`, ...some([`ip ospf 1 area ${n(2)}`, `ip ospf cost ${pick([10, 20])}`, `ip ospf message-digest-key 1 md5 7 0${pick(['A', 'B'])}`, `ip ospf hello-interval ${hello}`])]);
	const passive = n(2) ? ['passive-interface default', ...some(['Gi1', 'Gi2']).map((p) => `no passive-interface ${p}`)] : some(['Gi1', 'Gi2']).map((p) => `passive-interface ${p}`);
	const ospf: Section = ['router ospf 1', `router-id 1.1.1.${pick([1, 2])}`, ...some([`area 1 ${pick(['stub', 'stub no-summary', 'nssa'])}`, `redistribute static${options(['subnets'])}`, `network 10.0.0.0 0.255.255.255 area ${n(2)}`, `auto-cost reference-bandwidth ${pick([1000, 100000])}`]), ...passive];
	const typed = text(shuffle([...ports, ospf, typedBgp]), ' ')
		.replace(/area (\d)/g, 'area 0.0.0.$1')
		.replace(/2001:DB8::1/g, '2001:db8:0::1')
		.replace(/network 10\.0\.0\.0(?= route|\n|$)/g, 'network 10.0.0.0 mask 255.0.0.0');
	return { shown: text([...ports, ospf, shownBgp], ' '), typed };
}

describe('random BGP and OSPF on a strict IOS router', () => {
	it('end as intended, and back again with the undo commands, with nothing refused', () => {
		const r = random(5);
		for (let round = 0; round < 800; round++) {
			const [run, want] = [ios(r), ios(r)];
			const load = (t: string) => new Router().type(t, 1).state();
			expect({ ...run, text: remediate(run.shown, run.typed, 'ios').text }).toEqual({ ...run, text: '' });
			const device = new Router().type(run.shown, 1);
			const script = remediate(run.shown, want.typed, 'ios').text;
			device.type(script, 1);
			expect({ run: run.shown, want: want.typed, script, state: device.state() }).toEqual({ run: run.shown, want: want.typed, script, state: load(want.shown) });
			const undo = remediate(want.shown, run.shown, 'ios').text;
			device.type(undo, 1);
			expect({ run: run.shown, want: want.shown, undo, state: device.state() }).toEqual({ run: run.shown, want: want.shown, undo, state: load(run.shown) });
		}
	});
});

// --- Each fault the search found, one by one

type Platform = 'ios' | 'nxos';
const fix = (run: string, want: string, platform: Platform) => remediate(run, want, platform).text;

describe('two ways of writing one thing', () => {
	const bgp = (...lines: string[]) => ['router bgp 65000', ' neighbor 192.0.2.1 remote-as 65001', ...lines].join('\n');
	const same: [string, string, string, Platform][] = [
		['an area by number or in dotted decimal', 'router ospf 1\n  area 0.0.0.1 nssa', 'router ospf 1\n  area 1 nssa', 'nxos'],
		['the same on IOS', 'router ospf 1\n network 10.0.0.0 0.255.255.255 area 0', 'router ospf 1\n network 10.0.0.0 0.255.255.255 area 0.0.0.0', 'ios'],
		['a route with a mask or a length', 'ip route 10.0.0.0/8 192.0.2.1', 'ip route 10.0.0.0 255.0.0.0 192.0.2.1', 'nxos'],
		['an IPv6 neighbor in capitals', 'router bgp 65000\n  neighbor 2001:db8::1\n    remote-as 65001', 'router bgp 65000\n  neighbor 2001:DB8:0::1\n    remote-as 65001', 'nxos'],
		['an IPv6 address on IOS', 'interface Gi1\n ipv6 address 2001:DB8::1/64', 'interface Gi1\n ipv6 address 2001:db8::1/64', 'ios'],
		['a class-map with its default type', 'class-map type qos match-all C\n  match dscp 46\npolicy-map type qos P\n  class type qos C\n    set qos-group 1', 'class-map C\n  match dscp 46\npolicy-map P\n  class C\n    set qos-group 1', 'nxos'],
		['both kinds of community', 'router bgp 65000\n  neighbor 192.0.2.1\n    address-family ipv4 unicast\n      send-community\n      send-community extended', 'router bgp 65000\n  neighbor 192.0.2.1\n    address-family ipv4 unicast\n      send-community both', 'nxos'],
		['the mask of a whole class A network', bgp(' network 10.0.0.0'), bgp(' network 10.0.0.0 mask 255.0.0.0'), 'ios'],
		['a forced channel-group', 'interface Ethernet1/1\n  channel-group 10 mode active', 'interface Ethernet1/1\n  channel-group 10 force mode active', 'nxos'],
		// Set at one place and then removed with "no address-family ipv4".
		['IPv4 lines with and without their address family', bgp(' address-family ipv4', '  neighbor 192.0.2.1 activate', '  neighbor 192.0.2.1 route-map A in'), bgp(' neighbor 192.0.2.1 route-map A in'), 'ios'],
	];
	it.each(same)('%s is no difference', (_, a, b, platform) => {
		expect(fix(a, b, platform)).toBe('');
		expect(fix(b, a, platform)).toBe('');
	});

	it('leaves words that look like an address alone', () => {
		expect(fix('interface Gi1\n description a', 'interface Gi1\n description to 2001:db8:0::1', 'ios')).toBe('interface Gi1\n description to 2001:db8:0::1');
	});
});

describe('BGP', () => {
	const bgp = (...lines: string[]) => ['router bgp 65000', ' neighbor 192.0.2.1 remote-as 65001', ' neighbor 192.0.2.2 remote-as 65001', ...lines].join('\n');

	it('leaves a neighbor on or off for IPv4 where the intended side does not say', () => {
		const r = remediate(bgp(' address-family ipv4', '  neighbor 192.0.2.1 activate', '  no neighbor 192.0.2.2 activate'), bgp(' address-family ipv4', '  neighbor 192.0.2.1 route-map A in'), 'ios');
		expect(r.text).toBe('router bgp 65000\n address-family ipv4\n  neighbor 192.0.2.1 route-map A in');
		expect(r.warnings).toEqual([expect.stringContaining('leave the neighbor off for IPv4')]);
		const off = ' no bgp default ipv4-unicast';
		expect(fix(bgp(off, ' address-family ipv4', '  no neighbor 192.0.2.2 activate'), bgp(off, ' address-family ipv4', '  maximum-paths 2'), 'ios')).toBe('router bgp 65000\n address-family ipv4\n  maximum-paths 2');
	});

	it('does not activate a peer group nobody asked for', () => {
		const group = 'router bgp 65000\n neighbor G peer-group\n neighbor G remote-as 65000\n neighbor 192.0.2.1 peer-group G';
		expect(fix(`${group}\n address-family ipv4\n  neighbor 192.0.2.1 activate`, group, 'ios')).toBe('');
	});

	it('reads process tags that are words', () => {
		const af = (a: string) => `router bgp 65000\n  address-family ipv4 unicast\n    redistribute ospf A route-map ${a}\n    redistribute ospf B route-map R2`;
		expect(fix(af('R1'), af('R3'), 'nxos')).toBe('router bgp 65000\n  address-family ipv4 unicast\n    redistribute ospf A route-map R3');
	});

	it('brings a neighbor up only after its route-map is set', () => {
		expect(fix('router bgp 65000\n neighbor 192.0.2.1 remote-as 65001\n neighbor 192.0.2.1 shutdown', 'router bgp 65000\n neighbor 192.0.2.1 remote-as 65001\n neighbor 192.0.2.1 route-map A out', 'ios')).toBe(
			'router bgp 65000\n neighbor 192.0.2.1 route-map A out\n no neighbor 192.0.2.1 shutdown',
		);
	});

	it('sets one value over another, without a reset in between', () => {
		expect(fix('router bgp 65000\n bgp router-id 1.1.1.1\n network 10.0.0.0 route-map A', 'router bgp 65000\n bgp router-id 1.1.1.2\n network 10.0.0.0 route-map B', 'ios')).toBe('router bgp 65000\n bgp router-id 1.1.1.2\n network 10.0.0.0 route-map B');
	});
});

describe('OSPF on NX-OS', () => {
	// OSPFv2 guide: "The default option removes this interface mode command".
	it('takes a passive-interface line away with "default", as "no" is a setting of its own', () => {
		const port = (line: string) => `interface Ethernet1/1\n  ip router ospf 1 area 0.0.0.0${line}`;
		expect(fix(port('\n  no ip ospf passive-interface'), port(''), 'nxos')).toBe('interface Ethernet1/1\n  default ip ospf passive-interface');
		expect(fix(port('\n  ip ospf passive-interface'), port(''), 'nxos')).toBe('interface Ethernet1/1\n  default ip ospf passive-interface');
	});
});

describe('VXLAN and ports on NX-OS', () => {
	it('does not remove the VNI it has just set', () => {
		expect(fix('interface nve1\n  member vni 50000\n    mcast-group 239.1.1.1', 'interface nve1\n  member vni 50000 associate-vrf', 'nxos')).toBe('interface nve1\n  no member vni 50000\n  member vni 50000 associate-vrf');
	});

	it('takes a VNI off its old VLAN first', () => {
		expect(fix('vlan 1,10\nvlan 10\n  vn-segment 100', 'vlan 1,20\nvlan 20\n  vn-segment 100', 'nxos')).toBe('vlan 10\n  no vn-segment 100\nvlan 20\n  vn-segment 100\nno vlan 10');
	});

	it('shuts the NVE interface to change its source, and removes the old loopback last', () => {
		const nve = (l: number) => `interface loopback${l}\n  ip address 10.0.0.${l}/32\ninterface nve1\n  no shutdown\n  source-interface loopback${l}`;
		expect(fix(nve(1), nve(2), 'nxos')).toBe('interface loopback2\n  ip address 10.0.0.2/32\ninterface nve1\n  shutdown\n  source-interface loopback2\n  no shutdown\nno interface loopback1');
	});

	it('takes a port out of its port-channel before changing it', () => {
		expect(fix('interface Ethernet1/1\n  switchport mode trunk\n  channel-group 10 mode active', 'interface Ethernet1/1\n  switchport access vlan 5', 'nxos')).toBe('interface Ethernet1/1\n  no channel-group\n  no switchport mode\n  switchport access vlan 5');
	});

	it('leaves the vdc section alone, and sets the boot image over the old one', () => {
		const r = remediate('vdc a id 1\n  limit-resource vlan minimum 16 maximum 4094\nboot nxos bootflash:/a.bin', 'boot nxos bootflash:/b.bin', 'nxos');
		expect(r.text).toBe('boot nxos bootflash:/b.bin');
		expect(r.warnings).toEqual([expect.stringContaining('"vdc a id 1"')]);
	});
});

describe('route-maps and prefix-lists', () => {
	it('sets a new match before the old one goes on NX-OS too', () => {
		expect(fix('route-map R permit 10\n  match ip address prefix-list A', 'route-map R permit 10\n  match ip address prefix-list B', 'nxos')).toBe('route-map R permit 10\n  match ip address prefix-list B\n  no match ip address prefix-list A');
	});

	it('warns when a prefix-list is empty for a moment', () => {
		const list = (p: string, more = '') => `ip prefix-list P seq 5 permit ${p}${more}`;
		expect(remediate(list('10.0.0.0/8'), list('11.0.0.0/8'), 'nxos').warnings).toEqual([expect.stringContaining('permits every route')]);
		const kept = '\nip prefix-list P seq 10 permit 12.0.0.0/8';
		expect(remediate(list('10.0.0.0/8', kept), list('11.0.0.0/8', kept), 'nxos').warnings).toEqual([]);
	});
});
