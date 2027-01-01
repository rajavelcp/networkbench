import { describe, expect, it } from 'vitest';
import { audit } from '../src/lib/config/references';
import { planRemoval } from '../src/lib/config/removal';

const plan = (text: string) => planRemoval(text, audit(text));
const steps = (text: string) => plan(text).steps.map((s) => s.map((i) => `${i.name}: ${i.commands?.join(' / ') ?? `by hand`}`));

describe('removal commands', () => {
	it('uses the documented form for each kind on IOS-XE', () => {
		expect(
			steps(`ip access-list extended A1
 permit ip any any
ip access-list standard A2
 permit any
access-list 15 permit any
ipv6 access-list A6
 permit ipv6 any any
ip prefix-list P1 seq 5 permit 10.0.0.0/8
ipv6 prefix-list P6 seq 5 permit 2001:db8::/32
route-map RM1 permit 10
route-map RM1 deny 20
ip as-path access-list 7 permit ^$
ip community-list standard C1 permit 65000:1
ip community-list 5 permit 65000:2
object-group network OG1
 host 192.0.2.1
class-map match-any CM1
 match dscp ef
policy-map PM1
 class class-default
vrf definition V1
 address-family ipv4
ip vrf V2
key chain K1
 key 1
interface Gi1
track 3 interface Gi1 line-protocol
ip sla 9
 icmp-echo 192.0.2.1
router bgp 65000
 neighbor PG1 peer-group`),
		).toEqual([
			[
				'A1: no ip access-list extended A1',
				'A2: no ip access-list standard A2',
				'15: no access-list 15',
				'A6: no ipv6 access-list A6',
				'P1: no ip prefix-list P1',
				'P6: no ipv6 prefix-list P6',
				'RM1: no route-map RM1',
				'7: no ip as-path access-list 7',
				'C1: no ip community-list standard C1',
				'5: no ip community-list 5',
				'OG1: no object-group network OG1',
				'CM1: no class-map CM1',
				'PM1: no policy-map PM1',
				'V1: no vrf definition V1',
				'V2: no ip vrf V2',
				'K1: no key chain K1',
				'3: no track 3',
				'9: no ip sla 9',
				'PG1: by hand',
			],
		]);
	});

	it('uses the documented form for each kind on NX-OS, and leaves the built-in VRFs', () => {
		expect(
			steps(`feature bgp
ip access-list NA1
  10 permit ip any any
ipv6 access-list NA6
  10 permit ipv6 any any
object-group ip address OGA
  10 host 192.0.2.1
class-map type qos match-any NCM
  match dscp 46
class-map type control-plane match-any COPP-X
  match access-group name NA1
policy-map type qos NPM
  class class-default
vrf context management
vrf context NV
router bgp 65000
  template peer NT
    remote-as 65000
  template peer-session NS
    password 3 0123456789abcdef`),
		).toEqual([
			[
				'OGA: no object-group ip address OGA',
				'NCM: no class-map type qos NCM',
				'COPP-X: by hand',
				'NPM: no policy-map type qos NPM',
				'NV: no vrf context NV',
				'NT: router bgp 65000 /   no template peer NT',
				'NS: router bgp 65000 /   no template peer-session NS',
			],
			// NA1 is used only by the class-map that step 1 lists; NA6 is unused but... (see below)
			['NA1: no ip access-list NA1'],
		].map((s, i) => (i === 0 ? ['NA6: no ipv6 access-list NA6', ...s].sort((a, b) => order(a) - order(b)) : s)));
	});
});

// The line each name above is defined on, to sort the expected step as the planner does.
const ORDER = ['NA6', 'OGA', 'NCM', 'COPP-X', 'NPM', 'NV', 'NT', 'NS'];
const order = (s: string) => ORDER.indexOf(s.split(':')[0]);

describe('what is offered', () => {
	it('removes the users first, then what they leave unused', () => {
		const p = plan(`feature bgp
ip prefix-list DEFAULT seq 5 permit 0.0.0.0/0
ip prefix-list HOSTS seq 5 permit 0.0.0.0/0 eq 32
ip prefix-list KEEP seq 5 permit 10.0.0.0/8
route-map OLD-FILTER deny 10
  match ip address prefix-list DEFAULT
route-map OLD-FILTER deny 20
  match ip address prefix-list HOSTS
route-map OLD-FILTER permit 1000
route-map LIVE permit 10
  match ip address prefix-list KEEP
  match ip address prefix-list HOSTS
router bgp 65000
  neighbor 192.0.2.1
    address-family ipv4 unicast
      route-map LIVE in`);
		expect(p.steps.map((s) => s.map((i) => [i.name, i.after]))).toEqual([[['OLD-FILTER', []]], [['DEFAULT', ['OLD-FILTER']]]]);
	});

	it('goes as many steps deep as needed', () => {
		const p = plan(`ip access-list extended WEB
 permit tcp any any eq 443
class-map match-any CM-WEB
 match access-group name WEB
policy-map PM-OLD
 class CM-WEB
  police 1000000`);
		expect(p.steps.map((s) => s.map((i) => i.name))).toEqual([['PM-OLD'], ['CM-WEB'], ['WEB']]);
	});

	it('leaves objects whose name appears on a line it does not read', () => {
		const text = `ip access-list standard HTTP-MGMT
 permit 192.0.2.0 0.0.0.255
ip http access-class ipv4 HTTP-MGMT
access-list 20 permit any
ip prefix-list P seq 10 permit 10.0.0.0/8
ip prefix-list P seq 20 permit 172.16.0.0/12
route-map USES-P permit 10
 match ip address prefix-list P
interface Gi1
interface Gi2
track 10 interface Gi1 line-protocol
track 20 interface Gi2 line-protocol
event manager applet WATCH
 event track 20 state down`;
		const a = audit(text);
		expect(a.findings.map((f) => `${f.type} ${f.name}`)).toEqual(['possibly-used HTTP-MGMT', 'unused 20', 'unused USES-P', 'unused 10']);
		// "seq 10" and "seq 20" are not uses of track 10 or ACL 20, and "event track 20" uses the
		// track, not the ACL.
		expect(steps(text)).toEqual([['20: no access-list 20', 'USES-P: no route-map USES-P', '10: no track 10'], ['P: no ip prefix-list P']]);
	});

	it('never offers interfaces, VLANs, objects with a fault or anything in use', () => {
		const text = `feature bgp
vlan 10
interface Ethernet1/1
interface loopback9
route-map BROKEN permit 10
  match ip address prefix-list NOT-THERE
ip prefix-list USED seq 5 permit 10.0.0.0/8
router bgp 65000
  neighbor 192.0.2.1
    address-family ipv4 unicast
      prefix-list USED in`;
		expect(steps(text)).toEqual([]);
		expect(plan(text).held.map((h) => [h.name, h.reason.split(':')[0]])).toEqual([['BROKEN', 'Line 6 in it has a fault to fix first']]);
	});

	it('holds back an unused object while one of its kind is missing, as it may be a typo', () => {
		const p = plan(`route-map FROM-ISP permit 10
route-map TO-ISP permit 10
router bgp 65000
 neighbor 192.0.2.1 route-map FROM-ISP in
 neighbor 192.0.2.1 route-map TO-IPS out`);
		expect(p.steps).toEqual([]);
		expect(p.held.map((h) => h.reason)).toEqual(['Line 5 refers to route-map TO-IPS, which is missing; check whether TO-ISP is the one it means.']);
	});

	it('gives each object back as it was, under the lines it sits in', () => {
		const p = plan(`feature bgp
route-map OLD deny 10
  match tag 5
route-map OLD permit 20
router bgp 65000
  template peer UNUSED
    remote-as 65000
    address-family ipv4 unicast
      send-community`);
		expect(p.steps[0].map((i) => i.rollback)).toEqual([
			['route-map OLD deny 10', '  match tag 5', 'route-map OLD permit 20'],
			['router bgp 65000', '  template peer UNUSED', '    remote-as 65000', '    address-family ipv4 unicast', '      send-community'],
		]);
	});
});

// Random configurations: after removing every block the plan offers, the configuration must have
// exactly the same missing, case and wrong-kind findings as before, and every object that was in
// use by something kept must still be in use.
describe('random cross-check', () => {
	let seed = 77;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed % n;
	};

	it('removing what the plan offers never breaks a reference', () => {
		let removedCount = 0;
		for (let round = 0; round < 300; round++) {
			const lines: string[] = [];
			const prefixes = Array.from({ length: 1 + rand(4) }, (_, i) => `PL${i}`);
			const acls = Array.from({ length: 1 + rand(3) }, (_, i) => `ACL${i}`);
			for (const p of prefixes) lines.push(`ip prefix-list ${p} seq 5 permit 10.${rand(200)}.0.0/16`);
			for (const a of acls) lines.push(`ip access-list extended ${a}`, ' permit ip any any');
			const maps = Array.from({ length: 1 + rand(4) }, (_, i) => `RM${i}`);
			for (const m of maps) {
				lines.push(`route-map ${m} permit 10`);
				if (rand(2)) lines.push(` match ip address prefix-list ${prefixes[rand(prefixes.length)]}`);
				if (rand(3) === 0) lines.push(` match ip address ${acls[rand(acls.length)]}`);
				if (rand(4) === 0) lines.push(` match ip address prefix-list MISSING${rand(3)}`);
			}
			const classes = Array.from({ length: rand(3) }, (_, i) => `CM${i}`);
			for (const c of classes) lines.push(`class-map match-any ${c}`, rand(2) ? ` match access-group name ${acls[rand(acls.length)]}` : ' match dscp ef');
			if (classes.length && rand(2)) lines.push('policy-map PM', ...classes.filter(() => rand(2)).map((c) => ` class ${c}`));
			lines.push('router bgp 65000');
			for (const m of maps) if (rand(2)) lines.push(` neighbor 192.0.2.${rand(250) + 1} route-map ${m} in`);
			if (rand(2)) lines.push('interface Gi1', ` ip access-group ${acls[rand(acls.length)]} in`);
			if (rand(3) === 0) lines.push('interface Gi2', ' service-policy output PM');

			const text = lines.join('\n');
			const before = audit(text, 'ios');
			const p = planRemoval(text, before);
			const drop = new Set<number>();
			for (const item of p.steps.flat()) {
				if (!item.commands) continue;
				const o = before.objects.find((x) => x.kind === item.kind && x.name === item.name)!;
				for (const l of o.lines) {
					drop.add(l);
					// The lines indented under it.
					for (let n = l + 1; n <= lines.length && /^\s/.test(lines[n - 1]); n++) drop.add(n);
				}
				removedCount++;
			}
			const kept = lines.filter((_, i) => !drop.has(i + 1)).join('\n');
			const after = audit(kept, 'ios');
			const faults = (a: typeof before) => a.findings.filter((f) => ['missing', 'case', 'wrong-kind'].includes(f.type)).map((f) => `${f.type} ${f.name}`).sort();
			expect({ text, faults: faults(after) }).toEqual({ text, faults: faults(before) });
			for (const o of before.objects) {
				const usedByKept = o.uses.some((u) => !drop.has(u.line));
				if (usedByKept) expect(drop.has(o.lines[0])).toBe(false);
			}
		}
		expect(removedCount).toBeGreaterThan(200);
	});
});

describe('the samples', () => {
	it('show the removal plan the comments lead to', async () => {
		const { COMPLEX_AUDIT, SIMPLE_AUDIT } = await import('../src/lib/config/examples');
		const { handle } = await import('../src/lib/config/report');
		const removal = (text: string) => {
			const r = handle({ text, platform: 'auto' });
			if (r.kind !== 'audited') throw new Error(r.message);
			return [r.removal.steps.map((s) => s.map((i) => i.commands?.join(' / '))), r.removal.held.map((h) => `${h.name}: ${h.reason}`)];
		};
		// The simple sample has a missing ACL, so the unused ACL is held back as a possible typo.
		expect(removal(SIMPLE_AUDIT)).toEqual([[], ['OLD-VENDOR: Line 52 refers to IPv4 ACL SNMP-ACL, which is missing; check whether OLD-VENDOR is the one it means.']]);
		expect(removal(COMPLEX_AUDIT)).toEqual([[['no route-map RM-NO-HOSTS-V6'], ['no ipv6 prefix-list HOSTS6']], []]);
	});
});
