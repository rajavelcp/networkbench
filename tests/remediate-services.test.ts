import { describe, expect, it } from 'vitest';
import { remediate } from '../src/lib/config/remediate';
import { Device, type Rand, type Section, random, text } from './remediate-device';

// The third bug search, of 2026-12-25: HSRP, vPC, OSPFv3, ACLs and QoS on NX-OS, EIGRP, IS-IS and
// multicast. As in remediate-routing.test.ts, random configurations are put on a model of the device. A
// value over another one is refused unless a Cisco document, Cisco's node utils or Ansible's modules set
// it that way. Where they do not say, the model takes the reading that is harder to get right.

type Settings = Map<string, string>;

abstract class Modes extends Device {
	sections = new Map<string, Settings>();
	// Set over the old value; the rest has to be removed first.
	abstract over: RegExp;
	abstract opens: RegExp;
	canon(line: string, _where: string[]) {
		return line;
	}

	line(raw: string, where: string[]) {
		const path = where.map((w, i) => this.canon(w, where.slice(0, i))).join(' > ');
		const line = this.canon(raw, where);
		const word = /^(no|default) /.exec(line)?.[1] ?? '';
		const body = word ? line.slice(word.length + 1) : line;
		if (path && !this.sections.has(path)) this.refuse(`${line} (no ${path})`);
		if (this.opens.test(path ? `${path} > ${body}` : body)) this.section(line, body, path ? `${path} > ${body}` : body, word);
		else this.setting(line, body, word, path, this.sections.get(path) ?? this.global());
	}
	global() {
		if (!this.sections.has('')) this.sections.set('', new Map());
		return this.sections.get('')!;
	}
	section(line: string, _body: string, here: string, word: string): void {
		if (!word) return void (this.sections.has(here) || this.sections.set(here, new Map()));
		if (!this.sections.has(here)) this.refuse(line);
		for (const k of [...this.sections.keys()]) if (k === here || k.startsWith(`${here} > `)) this.sections.delete(k);
	}
	set(line: string, s: Settings, key: string, value: string, word: string) {
		if (word) return void (s.delete(key) || this.refuse(`${line} (not set)`));
		if (s.has(key) && s.get(key) !== value && !this.over.test(value)) this.refuse(`${line} (is ${s.get(key)})`);
		s.set(key, value);
	}
	abstract setting(line: string, body: string, word: string, path: string, s: Settings): void;
	// Every use of a name, but for a section's own lines.
	uses(re: RegExp) {
		return [...this.sections.values()].some((s) => [...s.values()].some((v) => re.test(v)));
	}
	others(path: string, re: RegExp, value: string) {
		return [...this.sections].some(([k, s]) => k !== path && re.test(k) && [...s.values()].includes(value));
	}
	abstract hidden(section: string, key: string, value: string): boolean;
	state() {
		return [...this.sections].filter(([k, s]) => k || s.size).map(([k, s]) => `${k}: ${[...s].filter(([key, v]) => !this.hidden(k, key, v)).map((e) => e.join('=')).sort().join('; ')}`).sort();
	}
}

// --- NX-OS

// Written by hand on the left, shown by the switch on the right.
const SPELLINGS: [string, string][] = [
	['host 10.1.1.1', '10.1.1.1/32'],
	['10.0.0.0 0.255.255.255', '10.0.0.0/8'],
	['0.0.0.0 255.255.255.255', 'any'],
	['eq 80', 'eq www'],
	['eq 22', 'eq ssh'],
	['permit 89 ', 'permit ospf '],
	['match dscp ef', 'match dscp 46'],
	['area 1', 'area 0.0.0.1'],
	[' vrf management', ''],
];
const literal = (t: string) => t.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
const respell = (line: string) => SPELLINGS.reduce((t, [typed, shown]) => t.replace(new RegExp(`${literal(typed)}(?= |\\n|$)`, 'g'), shown).replace('permit 89 ', 'permit ospf '), line);

class Switch extends Modes {
	over = /^(role priority|system-priority|delay restore|system-mac|auto-recovery|peer-keepalive|priority|timers|service-policy type (queuing|network-qos)|action|router-id|autonomous-system|ip (hello-interval|hold-time|authentication (mode|key-chain)) eigrp|is-type|isis (metric|circuit-type|priority)|ip access-group|ip pim (dr-priority|hello-interval|ssm)|ip igmp|ospfv3|ipv6 router ospfv3|variance|mtu|set |bandwidth|hsrp version)/;
	opens = /^(interface \S+( > hsrp \d+)?|vpc domain \d+|ip access-list \S+|object-group ip address \S+|vlan access-map \S+ \d+|class-map [^>]+|policy-map type \S+ \S+( > class [^>]+)?|system qos|control-plane|router (eigrp|isis|ospfv3) \S+( > address-family [^>]+)?|evpn( > vni \d+ l2)?)$/;

	canon(line: string, where: string[]) {
		if (/^interface/.test(where[0] ?? '')) line = line.replace(/^(no )?(hsrp \d+) ipv4$/, '$1$2');
		return respell(line).replace(/^((?:no )?class-map) (?!type)/, '$1 type qos match-all ').replace(/^(no class-map type qos) (?!match-)/, '$1 match-all ').replace(/^((?:no )?policy-map) (?!type)/, '$1 type qos ');
	}

	section(line: string, body: string, here: string, word: string) {
		const name = body.split(' ').at(-1)!;
		if (/^(system qos|control-plane)$/.test(body) && word) this.refuse(line);
		if (!word) {
			if (/^vpc domain/.test(body) && [...this.sections.keys()].some((k) => k.startsWith('vpc domain') && k !== body)) this.refuse(`${line} (another domain)`);
			if (/ > hsrp \d{3}$/.test(here) && !this.sections.get(here.split(' > ')[0])!.has('hsrp version')) this.refuse(`${line} (needs version 2)`);
			// A new class goes to the end.
			if (/^policy-map type (qos|control-plane)/.test(here) && here.includes(' > ') && !this.sections.has(here)) {
				const s = this.sections.get(here.split(' > ')[0])!;
				if (body !== 'class class-default') s.set('order', `${s.get('order') ?? ''},${body}`);
			}
			return super.section(line, body, here, word);
		}
		if (/^object-group/.test(body) && this.uses(new RegExp(`addrgroup ${name}( |$)`))) this.refuse(`${line} (in use)`);
		if (/^ip access-list/.test(body) && this.uses(new RegExp(`^(match ip address|ip access-group|match access-group name) ${name}( |$)`))) this.refuse(`${line} (in use)`);
		if (/^policy-map/.test(body) && this.uses(new RegExp(`^service-policy .*${name}$`))) this.refuse(`${line} (in use)`);
		if (/^class-map/.test(body) && [...this.sections.keys()].some((k) => k.endsWith(`> class type qos ${name}`))) this.refuse(`${line} (in use)`);
		super.section(line, body, here, word);
		if (/^vpc domain/.test(body)) for (const [k, s] of this.sections) if (k.startsWith('interface')) for (const key of ['vpc', 'vpc peer-link']) s.delete(key);
		if (/^policy-map/.test(here) && here.includes(' > ')) {
			const s = this.sections.get(here.split(' > ')[0])!;
			s.set('order', (s.get('order') ?? '').replace(`,${body}`, ''));
		}
	}

	setting(line: string, body: string, word: string, path: string, s: Settings) {
		const w = body.split(' ');
		if (body === 'shutdown') return void s.set('shutdown', word ? 'no' : 'yes');
		const top = path.split(' > ')[0];
		if (/passive-interface( |$)/.test(body) && path.startsWith('interface')) {
			if (word === 'default' && /eigrp/.test(body)) this.refuse(`${line} (not a command)`);
			return void (word === 'default' ? s.delete(w[0] === 'ip' ? 'passive eigrp' : `passive ${w[0]}`) : s.set(w[0] === 'ip' ? 'passive eigrp' : `passive ${w[0]}`, word ? 'no' : 'yes'));
		}
		if (word === 'default') this.refuse(line);
		if (top.startsWith('vpc domain')) {
			if (word && /^(role priority|system-priority|delay restore|peer-keepalive|auto-recovery reload-delay)/.test(body)) this.refuse(line);
			if (w[0] === 'auto-recovery') {
				if (word) return void ['auto-recovery', 'reload-delay'].forEach((k) => s.delete(k));
				s.set('auto-recovery', 'yes');
				if (w[2]) s.set('reload-delay', w[2]);
				return;
			}
			if (w[0] === 'peer-gateway' && !word) return void s.set('peer-gateway', w[1] ? body : (s.get('peer-gateway') ?? body));
			return this.set(line, s, /^(peer-keepalive|system-|peer-)/.test(w[0]) ? w[0] : body.replace(/ [\d.]+$/, ''), body, word);
		}
		if (/> hsrp /.test(path)) {
			if (w[0] === 'ip') {
				const second = w[2] === 'secondary';
				if (second && !word && !s.has('ip')) this.refuse(`${line} (no primary)`);
				if (!second && word) for (const k of [...s.keys()]) if (/secondary/.test(k)) s.delete(k);
				return this.set(line, s, second ? body : 'ip', body, word);
			}
			if (w[0] === 'preempt' && !word) return void s.set('preempt', w[1] ? body : (s.get('preempt') ?? body));
			return this.set(line, s, w[0], body, word);
		}
		if (w[0] === 'vpc') {
			if (!word && ![...this.sections.keys()].some((k) => k.startsWith('vpc domain'))) this.refuse(`${line} (no domain)`);
			if (!word && this.others(path, /^interface/, body)) this.refuse(`${line} (on another port-channel)`);
			return this.set(line, s, w[1] === 'peer-link' ? body : 'vpc', body, word);
		}
		if (/^hsrp version/.test(body)) {
			if (word && [...this.sections.keys()].some((k) => k.startsWith(`${path} > hsrp `) && /\d{3}$/.test(k))) this.refuse(`${line} (a group needs it)`);
			return this.set(line, s, 'hsrp version', body, word);
		}
		if (top.startsWith('ip access-list')) {
			if (word) return void (s.delete(w[0]) || this.refuse(`${line} (not there)`));
			if (/addrgroup/.test(body) && !this.sections.has(`object-group ip address ${/addrgroup (\S+)/.exec(body)![1]}`)) this.refuse(`${line} (no group)`);
			return this.set(line, s, /^\d+$/.test(w[0]) ? w[0] : body, body, word);
		}
		if (top.startsWith('object-group')) {
			// Members by what they are: their numbers only say which one goes.
			const [number, member] = /^\d+$/.test(w[0]) ? [w[0], w.slice(1).join(' ')] : ['', body];
			if (word) {
				const key = member ? member : ([...s].find(([, v]) => v === number)?.[0] ?? '');
				return void (s.delete(key) || this.refuse(`${line} (not there)`));
			}
			if (number && [...s.values()].includes(number)) this.refuse(`${line} (number in use)`);
			if (!s.has(member)) s.set(member, number || String(1000 + s.size * 10 + this.trace.length));
			return;
		}
		if (top.startsWith('vlan access-map')) {
			if (w[0] === 'action') return this.set(line, s, 'action', body, word);
			this.set(line, s, body, body, word);
			if (word && ![...s.keys()].some((k) => /^match/.test(k))) this.refuse(`${line} (the entry matches everything now)`);
			return;
		}
		if (w[0] === 'service-policy') {
			if (path === 'control-plane' ? w[1] === 'type' : w[1] !== 'type') this.refuse(line);
			if (!word && ![...this.sections.keys()].some((k) => k.startsWith('policy-map') && k.endsWith(` ${w.at(-1)}`))) this.refuse(`${line} (no policy)`);
			return this.set(line, s, w.slice(0, -1).join(' '), body, word);
		}
		if (/^ip pim rp-address/.test(body)) {
			const range = w.slice(4).join(' ');
			if (!word && [...s].some(([k, v]) => k !== body && v.endsWith(range) && /rp-address/.test(k))) this.refuse(`${line} (another RP has the range)`);
			return this.set(line, s, body, body, word);
		}
		if (w[0] === 'net') {
			const id = (n: string) => n.split('.').slice(-4).join('.');
			if (!word && [...s.keys()].some((k) => /^net /.test(k) && id(k) !== id(body))) this.refuse(`${line} (another system ID)`);
			return this.set(line, s, body, body, word);
		}
		if (/^ip access-group/.test(body)) return this.set(line, s, `ip access-group ${w[3]}`, body, word);
		if (/^isis metric/.test(body)) return this.set(line, s, `isis metric ${w[3] ?? ''}`, body, word);
		if (/^(match|ip router|route-target|network|vlan filter)/.test(body)) return this.set(line, s, body, body, word);
		return this.set(line, s, w.length > 2 ? w.slice(0, /^ip |area/.test(body) ? 3 : 2).join(' ') : w[0], body, word);
	}

	// Modes that are always there.
	state() {
		return super.state().filter((s) => !/^(system qos|control-plane): $/.test(s)).map((s) => (s.startsWith('object-group') ? s.replace(/=\d+/g, '') : s));
	}
	hidden(section: string, key: string, value: string) {
		if (/^(role priority 32667|system-priority 32667|delay restore 30|delay restore interface-vlan 10)$/.test(value) || (key === 'reload-delay' && value === '240') || value === '') return true;
		// What counts is whether the interface is passive: the line itself has no known way out.
		if (key !== 'passive eigrp') return false;
		const byDefault = this.sections.get('router eigrp 1')?.has('passive-interface') ? 'yes' : 'no';
		return section.startsWith('interface') && value === byDefault;
	}
}

function nxos(r: Rand): { shown: string; typed: string } {
	const { n, pick, some, shuffle } = r;
	const maybe = (...lines: string[]) => (n(2) ? [pick(lines)] : []);
	const groups = some(['G1', 'G2']);
	const lists = some(['A1', 'A2']).concat('A3');
	const address = () => pick(['any', '10.1.1.1/32', '10.0.0.0/8', ...groups.map((g) => `addrgroup ${g}`)]);
	const entry = () => pick([`permit tcp ${address()} ${address()} eq ${pick(['www', 'ssh', '8443'])}`, `deny udp ${address()} any`, `permit ospf any ${address()}`]);
	const domain = n(5) ? [pick([1, 1, 2])] : [];
	const vpcs = shuffle(['10', '20', '30']);
	const channels = shuffle(['port-channel1', 'port-channel2', 'port-channel3']);
	const entries = (...seqs: number[]) => some(seqs).map((seq) => `${seq} ${entry()}`);
	const maps = some(['V1', 'V2']);
	const classes = some(['C1', 'C2', 'C3']);
	const policies = some(['P1', 'P2']).concat('P3');
	const queuing = ['Q1', ...some(['Q2'])];
	const network = ['N1', ...some(['N2'])];
	const copp = some(['K1', 'K2']).concat('K3');
	const eigrp = n(3) > 0;
	const isis = n(3) > 0;
	const ospf = n(3) > 0;
	const port = (name: string): Section => [
		`interface ${name}`,
		...(eigrp ? ['ip router eigrp 1', ...maybe('ip hello-interval eigrp 1 5', 'ip hello-interval eigrp 1 7'), ...maybe('ip passive-interface eigrp 1', 'no ip passive-interface eigrp 1'), ...maybe('ip authentication key-chain eigrp 1 KA', 'ip authentication key-chain eigrp 1 KB')] : []),
		...(isis ? ['ip router isis U', ...maybe('isis metric 10 level-1', 'isis metric 20 level-1'), ...maybe('isis metric 30 level-2', 'isis metric 40 level-2'), ...maybe('isis passive-interface level-1-2', 'no isis passive-interface level-1-2'), ...maybe('isis circuit-type level-1', 'isis circuit-type level-2')] : []),
		...(ospf ? [`ipv6 router ospfv3 1 area ${pick(['0.0.0.0', '0.0.0.1'])}`, ...maybe('ospfv3 cost 5', 'ospfv3 cost 6'), ...maybe('ospfv3 passive-interface', 'no ospfv3 passive-interface')] : []),
		...some(['ip pim sparse-mode']),
		...maybe('ip pim dr-priority 5', 'ip pim dr-priority 6'),
		...maybe('ip pim hello-interval 1000', 'ip pim hello-interval 2000'),
		...maybe('ip igmp version 3'),
		...maybe(...policies.map((p) => `service-policy type qos input ${p}`)),
		...maybe(...lists.map((l) => `ip access-group ${l} in`)),
	];
	const group = (id: number): Section => {
		const [a, b, c] = shuffle(['10.0.0.1', '10.0.0.2', '10.0.0.3']);
		return [`hsrp ${id}`, ...maybe('preempt', 'preempt delay minimum 60'), ...maybe('priority 110', 'priority 120'), ...maybe('timers 1 3', 'timers 2 6'), ...maybe('authentication text a', 'authentication text b'), ...(n(4) ? [`ip ${a}`, ...some([b, c]).map((x) => `ip ${x} secondary`)] : [])];
	};
	const vlan = (id: number): Section => {
		const big = n(2);
		const ids = big ? some([10, 20, 300]) : some([10, 20]);
		return [`interface Vlan${id}`, 'no shutdown', ...(big ? ['hsrp version 2'] : []), ...ids.map(group).filter((g) => g.length > 1)];
	};
	const classLines = (kind: string, names: string[], line: () => string) => shuffle(names).map((c): Section => [`class type ${kind} ${c}`, line()]);
	const nsap = `0000.0000.000${pick([1, 1, 2])}.00`;
	const sections: Section[] = [
		...groups.map((g): Section => [`object-group ip address ${g}`, ...['10.1.1.1/32', '10.0.0.0/8', '10.2.0.0/16', '10.3.0.0/16'].filter((_, i) => i === 2 || n(2)).map((m, i) => `${(i + 1) * 10} ${m}`)]),
		...lists.map((l): Section => [`ip access-list ${l}`, ...entries(10, 20, 30), `40 ${entry()}`]),
		...maps.flatMap((m) => [10, ...some([20])].map((seq): Section => [`vlan access-map ${m} ${seq}`, ...shuffle(lists).slice(0, 1 + n(2)).sort().map((l) => `match ip address ${l}`), `action ${pick(['drop', 'forward'])}`])),
		...classes.map((c): Section => [`class-map type qos match-all ${c}`, `match dscp ${pick(['46', '8'])}`]),
		...policies.map((p): Section => [`policy-map type qos ${p}`, ...classLines('qos', some(classes), () => `set qos-group ${pick([1, 2])}`), ['class class-default', 'set qos-group 0']]),
		...queuing.map((q): Section => [`policy-map type queuing ${q}`, ...['c-out-q1', 'c-out-q2'].map((c): Section => [`class type queuing ${c}`, `bandwidth remaining percent ${pick([10, 20])}`])]),
		...network.map((q): Section => [`policy-map type network-qos ${q}`, ['class type network-qos c-nq1', `mtu ${pick([1500, 9216])}`]]),
		...copp.map((k): Section => [`policy-map type control-plane ${k}`, ['class class-default', `set cos ${pick([1, 2])}`]]),
		...(n(4) ? [['control-plane', `service-policy input ${pick(copp)}`] as Section] : []),
		...(n(4) ? [['system qos', ...maybe(...queuing.map((q) => `service-policy type queuing output ${q}`)), ...maybe(...network.map((q) => `service-policy type network-qos ${q}`))] as Section].filter((s) => s.length > 1) : []),
		...domain.map((d): Section => [`vpc domain ${d}`, ...some(['peer-switch', 'ip arp synchronize']), ...maybe('peer-gateway', 'peer-gateway exclude-vlan 10'), ...maybe('role priority 100', 'role priority 200'), ...maybe('system-priority 100', 'system-priority 200'), `peer-keepalive destination 192.0.2.${pick([1, 2])} source 192.0.2.9`, ...maybe('delay restore 60', 'delay restore 90'), ...maybe('delay restore interface-vlan 30'), ...maybe('auto-recovery', 'auto-recovery reload-delay 300', 'auto-recovery reload-delay 400')]),
		...channels.sort().map((c): Section => [`interface ${c}`, 'switchport', ...(domain.length && n(4) ? [`vpc ${vpcs.pop()}`] : [])]),
		...['Ethernet1/1', 'Ethernet1/2'].map(port),
		vlan(10),
		...(eigrp ? [['router eigrp 1', ...some(['passive-interface default', 'autonomous-system 5']), `router-id 1.1.1.${pick([1, 2])}`, ...maybe('variance 2', 'variance 3')] as Section] : []),
		...(isis ? [['router isis U', ...some(['49.0001', '49.0002']).concat('49.0003').map((a) => `net ${a}.${nsap}`), ...maybe('is-type level-1', 'is-type level-2'), ...some(['metric-style transition'])] as Section] : []),
		...(ospf ? [['router ospfv3 1', `router-id 1.1.1.${pick([1, 2])}`, ...some(['passive-interface default', 'area 0.0.0.1 stub']), ['address-family ipv6 unicast', ...maybe('maximum-paths 4')]] as Section] : []),
		...(n(2) ? [['evpn', ...some([100, 200]).concat(300).map((v): Section => [`vni ${v} l2`, 'rd auto', ...some(['route-target import auto', 'route-target export auto'])])] as Section] : []),
		...some(['224.1.0.0/16', '224.2.0.0/16']).map((g): Section => [`ip pim rp-address 192.0.2.${pick([1, 2])} group-list ${g}`]),
		...maybe('ip pim ssm range 232.0.0.0/8', 'ip pim ssm range 233.0.0.0/8').map((l): Section => [l]),
	];
	const shown = text(sections, '  ');
	const loose = text(shuffle(sections).map((s): Section => (/^(interface|router|vpc)/.test(s[0]) ? [s[0], ...shuffle(s.slice(1))] : s)), '  ');
	const typed = SPELLINGS.slice(0, 8)
		.reduce((t, [hand, device]) => t.replace(new RegExp(`(?<!match dscp |[\\d.])${literal(device)}(?= |\\n|$)`, 'g'), () => (n(2) ? hand : device)), loose)
		.replace(/^( +hsrp \d+)$/gm, (all) => (n(2) ? `${all} ipv4` : all))
		.replace(/^(class-map) type qos match-all/gm, '$1')
		.replace(/^policy-map type qos/gm, 'policy-map')
		.replace(/(peer-keepalive .*)/g, '$1 vrf management')
		.replace(/^object-group.*(\n .*)*/gm, (all) => (n(2) ? all.replace(/^  \d+ /gm, '  ') : all));
	return { shown, typed };
}

// --- IOS

class Router extends Modes {
	over = /^(standby \d+ (priority|timers|ip|authentication)|eigrp router-id|variance|ip (hello-interval|hold-time) eigrp|hello-interval|hold-time|is-type|isis (metric|circuit-type|hello-interval)|ip pim (sparse|dense|sparse-dense)-mode|ip pim (dr-priority|query-interval)|ip igmp version|router-id|ospfv3 \d+ ipv6 cost|default-metric|maximum-paths)/;
	opens = /^(interface \S+|router [^>]+( > address-family [^>]+( > (af-interface \S+|topology base))?)?)$/;

	canon(line: string) {
		return line
			.replace(/^((?:no )?standby) (?=ip|priority|preempt)/, '$1 0 ')
			.replace(/af-interface Gi(?=\d)/, 'af-interface GigabitEthernet')
			.replace(/^((?:no )?address-family ipv4) unicast (?=autonomous)/, '$1 ')
			.replace(/^((?:no )?network 10\.0\.0\.0) 0\.255\.255\.255$/, '$1');
	}
	section(line: string, body: string, here: string, word: string) {
		if (body === 'topology base' && word) this.refuse(line);
		super.section(line, body, here, word);
	}
	setting(line: string, body: string, word: string, path: string, s: Settings) {
		const w = body.split(' ');
		if (word === 'default') this.refuse(line);
		if (w[0] === 'passive-interface') {
			if (/af-interface/.test(path)) return void s.set('passive', word ? 'no' : 'yes');
			if (w[1] === 'default') {
				for (const k of [...s.keys()]) if (k.startsWith('port ')) s.delete(k);
				return void (word ? s.delete('default passive') : s.set('default passive', 'yes'));
			}
			return void (!word === s.has('default passive') ? s.delete(`port ${w[1]}`) : s.set(`port ${w[1]}`, word ? 'active' : 'passive'));
		}
		if (w[0] === 'standby') {
			if (w[1] === 'version') {
				if (word && [...s.keys()].some((k) => /^standby \d{3}/.test(k))) this.refuse(`${line} (a group needs it)`);
				return this.set(line, s, 'standby version', body, word);
			}
			if (!word && w[1].length > 2 && !s.has('standby version')) this.refuse(`${line} (needs version 2)`);
			const key = w.slice(0, 3).join(' ');
			if (w[2] === 'preempt' && !word) return void s.set(key, w[3] ? body : (s.get(key) ?? body));
			return this.set(line, s, key, body, word);
		}
		if (/^ip pim \S+-mode$/.test(body)) {
			this.set(line, s, 'ip pim mode', body, word);
			return;
		}
		if (/^ip pim rp-address/.test(body)) {
			const range = w[4] ?? 'all';
			if (!word && [...s.keys()].some((k) => k !== body && /rp-address/.test(k) && (k.split(' ')[4] ?? 'all') === range)) this.refuse(`${line} (another RP has the groups)`);
			return this.set(line, s, body, body, word);
		}
		if (w[0] === 'net') {
			const id = (t: string) => t.split('.').slice(-4).join('.');
			if (!word && [...s.keys()].some((k) => /^net /.test(k) && id(k) !== id(body))) this.refuse(`${line} (another system ID)`);
			if (!word && [...s.keys()].filter((k) => /^net /.test(k)).length === 3) this.refuse(`${line} (three already)`);
			return this.set(line, s, body, body, word);
		}
		if (/^isis metric/.test(body)) return this.set(line, s, `isis metric ${w[3] ?? ''}`, body, word);
		if (/^(network|ip router|ip summary)/.test(body)) return this.set(line, s, body, body, word);
		if (/^ospfv3/.test(body)) return this.set(line, s, w.slice(0, 4).join(' '), body, word);
		return this.set(line, s, w.length > 2 ? w.slice(0, w[0] === 'ip' ? 3 : 2).join(' ') : w[0], body, word);
	}
	hidden(section: string, key: string, value: string) {
		if (key !== 'passive' || section.endsWith('af-interface default')) return false;
		return value === (this.sections.get(section.replace(/af-interface \S+$/, 'af-interface default'))?.get('passive') ?? 'no');
	}
	// An interface section that says nothing is no section.
	state() {
		return super.state().filter((s) => !/> (af-interface \S+|topology base): $/.test(s));
	}
}

function ios(r: Rand): { shown: string; typed: string } {
	const { n, pick, some, shuffle } = r;
	const maybe = (...lines: string[]) => (n(2) ? [pick(lines)] : []);
	const ports = ['GigabitEthernet1', 'GigabitEthernet2'];
	const passive = n(2) ? ['passive-interface default', ...some(ports).map((p) => `no passive-interface ${p}`)] : some(ports).map((p) => `passive-interface ${p}`);
	const standby = (id: number) => [`standby ${id} ip 10.0.0.${pick([1, 2])}`, ...maybe(`standby ${id} priority 110`, `standby ${id} priority 120`), ...maybe(`standby ${id} preempt`, `standby ${id} preempt delay minimum 60`), ...maybe(`standby ${id} timers 1 3`, `standby ${id} timers 2 6`)];
	const port = (name: string): Section => {
		const big = n(2);
		return [
			`interface ${name}`,
			...(big ? ['standby version 2'] : []),
			...(big ? some([0, 10, 300]) : some([0, 10])).flatMap(standby),
			...maybe('ip hello-interval eigrp 1 5', 'ip hello-interval eigrp 1 7'),
			...some(['ip router isis']),
			...maybe('isis metric 10 level-1', 'isis metric 20 level-1'),
			...maybe('isis circuit-type level-1', 'isis circuit-type level-2-only'),
			...maybe('ip pim sparse-mode', 'ip pim dense-mode', 'ip pim sparse-dense-mode'),
			...maybe('ip pim dr-priority 5', 'ip pim dr-priority 6'),
			...maybe('ip igmp version 3', 'ip igmp version 1'),
			...maybe('ospfv3 1 ipv6 area 0', 'ospfv3 1 ipv6 area 1'),
			...maybe('ospfv3 1 ipv6 cost 5', 'ospfv3 1 ipv6 cost 6'),
		];
	};
	const afPassive = n(2);
	const af = (name: string): Section => [`af-interface ${name}`, ...maybe('hello-interval 5', 'hello-interval 7'), ...maybe('hold-time 15', 'hold-time 20'), ...maybe('passive-interface', 'no passive-interface')];
	const named: Section = [
		'router eigrp CORP',
		[
			'address-family ipv4 autonomous-system 1',
			...(afPassive ? [['af-interface default', 'passive-interface'] as Section] : []),
			...some(ports).map(af).filter((s) => s.length > 1),
			...(n(2) ? [['topology base', pick(['variance 2', 'variance 3'])] as Section] : []),
			...some(['network 10.0.0.0', 'network 172.16.0.0 0.0.0.255']),
			`eigrp router-id 1.1.1.${pick([1, 2])}`,
		],
	];
	const id = `0000.0000.000${pick([1, 1, 2])}.00`;
	const sections: Section[] = [
		...ports.map(port),
		...(n(3) ? [['router eigrp 1', ...maybe('variance 2', 'variance 3'), ...some(['network 10.0.0.0', 'network 192.168.1.0']), ...passive, `eigrp router-id 1.1.1.${pick([1, 2])}`] as Section] : []),
		...(n(3) ? [named] : []),
		...(n(3) ? [['router isis', `net 49.000${pick([1, 2])}.${id}`, ...maybe('is-type level-1', 'is-type level-2-only'), ...some(['metric-style wide'])] as Section] : []),
		...(n(3) ? [['router ospfv3 1', `router-id 1.1.1.${pick([1, 2])}`, ...some(['ipv4', 'ipv6']).map((a): Section => [`address-family ${a} unicast`, ...maybe('maximum-paths 2', 'maximum-paths 4'), ...some(['passive-interface default'])]).filter((s) => s.length > 1)] as Section] : []),
		...maybe('ip multicast-routing').map((l): Section => [l]),
		...maybe('ip pim rp-address 192.0.2.1', 'ip pim rp-address 192.0.2.2').map((l): Section => [l]),
		...maybe('ip pim rp-address 192.0.2.1 10', 'ip pim rp-address 192.0.2.3 10').map((l): Section => [l]),
	];
	const typed = text(shuffle(sections), ' ')
		.replace(/standby 0 (?=ip|priority|preempt)/g, 'standby ')
		.replace(/network 10\.0\.0\.0(?=\n|$)/g, 'network 10.0.0.0 0.255.255.255')
		.replace(/af-interface GigabitEthernet/g, 'af-interface Gi')
		.replace(/address-family ipv4 autonomous/g, 'address-family ipv4 unicast autonomous');
	return { shown: text(sections, ' '), typed };
}

describe.each([
	['NX-OS', 'nxos', nxos, () => new Switch(), 2],
	['IOS', 'ios', ios, () => new Router(), 1],
] as const)('random gateways, routing and services on a strict %s device', (_, platform, make, device, step) => {
	it('end as intended, and back again with the undo commands, with nothing refused', { timeout: 60_000 }, () => {
		const r = random(7);
		for (let round = 0; round < 300; round++) {
			const [run, want] = [make(r), make(r)];
			const load = (t: string) => device().type(t, step).state();
			expect({ ...run, text: remediate(run.shown, run.typed, platform).text }).toEqual({ ...run, text: '' });
			const box = device().type(run.shown, step);
			const script = remediate(run.shown, want.typed, platform).text;
			box.type(script, step);
			expect({ run: run.shown, want: want.typed, script, state: box.state() }).toEqual({ run: run.shown, want: want.typed, script, state: load(want.shown) });
			const undo = remediate(want.typed, run.shown, platform).text;
			box.type(undo, step);
			expect({ run: run.shown, want: want.typed, undo, state: box.state() }).toEqual({ run: run.shown, want: want.typed, undo, state: load(run.shown) });
		}
	});
});

// --- Each fault the search found, one by one

type Platform = 'ios' | 'nxos';
const fix = (run: string, want: string, platform: Platform) => remediate(run, want, platform).text;

describe('vPC', () => {
	const channels = (a: string, b: string) => `interface port-channel1\n  ${a}\ninterface port-channel2\n  ${b}`;

	it('sets every vPC line again when the domain number changes', () => {
		const r = remediate(`vpc domain 1\n  peer-switch\n${channels('vpc peer-link', 'vpc 20')}`, `vpc domain 2\n  peer-switch\n${channels('vpc peer-link', 'vpc 20')}`, 'nxos');
		expect(r.text).toBe(`no vpc domain 1\nvpc domain 2\n  peer-switch\n${channels('vpc peer-link', 'vpc 20')}`);
		expect(r.warnings).toEqual([expect.stringContaining('stops vPC until all of it is set again')]);
	});

	it('frees a number before another port-channel takes it', () => {
		expect(fix(`vpc domain 1\n${channels('vpc 10', 'vpc 20')}`, `vpc domain 1\n${channels('vpc 20', 'vpc 10')}`, 'nxos')).toBe(`${channels('no vpc 10', 'no vpc 20')}\n${channels('vpc 20', 'vpc 10')}`);
	});

	// Ansible's nxos_vpc: NX-OS rejects "no" for some of the values, and every "no peer-keepalive".
	it('sets defaults, and leaves a keepalive that cannot be removed', () => {
		const r = remediate('vpc domain 1\n  role priority 100\n  peer-keepalive destination 192.0.2.1', 'vpc domain 1\n  peer-switch', 'nxos');
		expect(r.text).toBe('vpc domain 1\n  role priority 32667\n  peer-switch');
		expect(r.warnings).toEqual([expect.stringContaining('NX-OS takes no command that removes it')]);
	});
});

describe('HSRP', () => {
	it('sets a new address after the options of the group, and secondary addresses after it', () => {
		const group = (...lines: string[]) => ['interface Vlan10', '  hsrp 10', ...lines.map((l) => `    ${l}`)].join('\n');
		expect(fix('interface Vlan10', group('ip 10.0.0.1', 'priority 110'), 'nxos')).toBe(group('priority 110', 'ip 10.0.0.1'));
		expect(fix(group('ip 10.0.0.1', 'ip 10.0.0.2 secondary'), group('ip 10.0.0.3', 'ip 10.0.0.2 secondary'), 'nxos')).toBe(group('no ip 10.0.0.2 secondary', 'no ip 10.0.0.1', 'ip 10.0.0.3', 'ip 10.0.0.2 secondary'));
	});

	it('takes a line without a group for group 0', () => {
		expect(fix('interface Vlan10\n standby 0 ip 10.0.0.1', 'interface Vlan10\n standby ip 10.0.0.1', 'ios')).toBe('');
	});
});

describe('QoS on NX-OS', () => {
	it('keeps the control plane policy in its own form', () => {
		expect(fix('control-plane\n  service-policy input a', 'control-plane\n  service-policy input b', 'nxos')).toBe('control-plane\n  no service-policy input a\n  service-policy input b');
	});

	it('empties a section that cannot be removed', () => {
		expect(fix('system qos\n  service-policy type network-qos N', '', 'nxos')).toBe('system qos\n  no service-policy type network-qos N');
		expect(fix('hostname a\ncontrol-plane', 'hostname a', 'ios')).toBe('');
	});
});

describe('ACL entries', () => {
	it.each([
		['nxos', 'ip access-list A\n  10 permit tcp 10.0.0.0/8 10.1.1.1/32 eq www', 'ip access-list A\n  10 permit tcp 10.0.0.0 0.255.255.255 host 10.1.1.1 eq 80'],
		['nxos', 'object-group ip address G\n  10 10.1.1.1/32\n  20 10.0.0.0/8', 'object-group ip address G\n  10.0.0.0/8\n  host 10.1.1.1'],
		['ios', 'ip access-list extended A\n permit udp any any eq domain\n permit ospf any any', 'ip access-list extended A\n permit udp any any eq 53\n permit 89 any any'],
		['ios', 'access-list 10 permit 10.0.0.1', 'access-list 10 permit host 10.0.0.1'],
	] as const)('are the same however they are written (%s)', (platform, a, b) => {
		expect(fix(a, b, platform)).toBe('');
		expect(fix(b, a, platform)).toBe('');
	});

	it('leaves a remark alone, and sends what was written', () => {
		const list = (...lines: string[]) => ['ip access-list extended A', ...lines.map((l) => ` ${l}`)].join('\n');
		expect(fix(list('remark allow eq www', 'permit ip any any'), list('remark allow eq 80', 'permit ip any any'), 'ios')).toContain('remark allow eq 80');
		expect(fix(list('permit ip any any'), list('permit ip any any', 'permit tcp any any eq 80'), 'ios')).toBe(list('permit tcp any any eq 80'));
	});
});

describe('EIGRP and IS-IS', () => {
	it('keeps an interface in EIGRP when its network is only written another way', () => {
		expect(fix('router eigrp 1\n network 10.0.0.0', 'router eigrp 1\n network 10.0.0.0 0.255.255.255', 'ios')).toBe('');
		expect(fix('router eigrp 1\n network 10.0.0.0', 'router eigrp 1\n network 10.0.0.0 0.0.0.255', 'ios')).toBe('router eigrp 1\n no network 10.0.0.0\n network 10.0.0.0 0.0.0.255');
	});

	it('does not make an interface passive because its line is left out', () => {
		const port = (line: string) => `interface Ethernet1/1\n  ip router eigrp 1${line}`;
		expect(fix(port('\n  no ip passive-interface eigrp 1'), port(''), 'nxos')).toBe('');
		const passive = 'router eigrp 1\n  passive-interface default\n';
		expect(fix(passive + port('\n  no ip passive-interface eigrp 1'), passive + port(''), 'nxos')).toBe(port('').replace('ip router eigrp 1', 'ip passive-interface eigrp 1'));
	});

	it('changes the area of IS-IS without losing the system ID, and the system ID by removing the old NET', () => {
		const isis = (...nets: string[]) => ['router isis', ...nets.map((l) => ` ${l}`)].join('\n');
		const [a, b, c] = ['net 49.0001.0000.0000.0001.00', 'net 49.0002.0000.0000.0001.00', 'net 49.0001.0000.0000.0002.00'];
		expect(fix(isis(a), isis(b), 'ios')).toBe(isis(b, `no ${a}`));
		expect(fix(isis(a), isis(c), 'ios')).toBe(isis(`no ${a}`, c));
	});
});

describe('multicast', () => {
	it('keeps an interface in PIM while its mode changes', () => {
		expect(fix('interface Gi1\n ip pim sparse-mode', 'interface Gi1\n ip pim sparse-dense-mode', 'ios')).toBe('interface Gi1\n ip pim sparse-dense-mode');
	});

	it('sets the lines of an MSDP peer again when the peer changes', () => {
		const peer = (n: number) => `ip msdp peer 192.0.2.1 connect-source Loopback${n}`;
		const group = 'ip msdp mesh-group M 192.0.2.1';
		expect(fix(`${peer(0)}\n${group}`, `${peer(1)}\n${group}`, 'ios')).toBe(`no ${group}\nno ${peer(0)}\n${peer(1)}\n${group}`);
	});
});

describe('the warning about parts that are less tested', () => {
	const warning = (run: string, want: string, platform: Platform) => remediate(run, want, platform).warnings.filter((w) => w.startsWith('Less tested here'));

	it('names the parts either configuration uses, in the commands and in the undo commands', () => {
		const [a, b] = ['interface Vlan10\n  vrrp 10\n    priority 110', 'interface Vlan10\n  no shutdown\nip nat inside source list A pool P'];
		for (const w of [warning(a, b, 'nxos'), warning(b, a, 'nxos')]) expect(w).toEqual([expect.stringMatching(/^Less tested here: NAT, VRRP\. /)]);
	});

	it('is not there for the parts the models cover, for certificates, or without a difference', () => {
		expect(warning('interface Vlan10\n  hsrp 10\n    priority 110\nrouter eigrp 1\nrouter isis U', 'vpc domain 1\nrouter ospfv3 1', 'nxos')).toEqual([]);
		expect(warning('hostname a\ncrypto pki certificate chain T\n certificate 01', 'hostname b', 'ios')).toEqual([]);
		expect(warning('ip nat inside source list A pool P', 'ip nat inside source list A pool P', 'ios')).toEqual([]);
	});
});
