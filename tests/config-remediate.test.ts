import { describe, expect, it } from 'vitest';
import { keyOf, remediate } from '../src/lib/config/remediate';
import { parseTree } from '../src/lib/config/tree';

const fix = (run: string, want: string, platform: 'ios' | 'nxos' | 'auto' = 'auto') => remediate(run, want, platform).text;

describe('lines', () => {
	it('sets a new value over an old one, and removes a value without repeating it', () => {
		expect(fix('interface Gi1\n description old\n mtu 1500', 'interface Gi1\n description new\n mtu 9000', 'ios')).toBe('interface Gi1\n description new\n mtu 9000');
		expect(fix('interface Gi1\n description old\n mtu 9000\n ip address 192.0.2.1 255.255.255.0', 'interface Gi1', 'ios')).toBe('interface Gi1\n no description\n no mtu\n no ip address');
		expect(fix('interface Gi1\n switchport access vlan 10', 'interface Gi1\n switchport access vlan 20', 'ios')).toBe('interface Gi1\n switchport access vlan 20');
	});

	it('treats "no X" and "X" as the two states of one setting', () => {
		expect(fix('interface Gi1\n shutdown\n no ip redirects', 'interface Gi1\n no shutdown\n ip redirects', 'ios')).toBe('interface Gi1\n ip redirects\n no shutdown');
		expect(fix('interface Ethernet1/1\n  no shutdown', 'interface Ethernet1/1', 'nxos')).toBe('interface Ethernet1/1\n  shutdown');
		// IOS does not show "no shutdown", so without the line the port is up as well.
		expect(fix('interface Gi1\n no shutdown', 'interface Gi1', 'ios')).toBe('');
		const r = remediate('interface Ethernet1/1\n  no shutdown', 'interface Ethernet1/1', 'nxos');
		expect(r.blocks[0].lines[0].note?.message).toBe('This shuts the interface down.');
	});

	it('negates other lines with "no", marking those no rule covers', () => {
		const r = remediate('interface Gi1\n ip helper-address 192.0.2.50\n ip verify unicast source reachable-via rx', 'interface Gi1', 'ios');
		expect(r.text).toBe('interface Gi1\n no ip helper-address 192.0.2.50\n no ip verify unicast source reachable-via rx');
		expect(r.blocks[0].lines.map((l) => l.note?.level)).toEqual([undefined, 'check']);
		expect(r.checks).toBe(1);
	});

	it('removes a channel-group before setting another one', () => {
		expect(fix('interface Ethernet1/1\n  channel-group 10 mode active', 'interface Ethernet1/1\n  channel-group 20 mode active', 'nxos')).toBe(
			'interface Ethernet1/1\n  no channel-group\n  channel-group 20 mode active',
		);
	});

	it('sets the IP configuration again after a VRF change', () => {
		const r = remediate('interface Vlan10\n  vrf member A\n  ip address 192.0.2.1/24', 'interface Vlan10\n  vrf member B\n  ip address 192.0.2.1/24', 'nxos');
		expect(r.text).toBe('interface Vlan10\n  vrf member B\n  ip address 192.0.2.1/24');
		expect(r.warnings[0]).toMatch(/^Changing the VRF of interface Vlan10 removes its layer-3 configuration/);
	});

	it('ignores what the device adds that is not configuration', () => {
		expect(fix('Building configuration...\nCurrent configuration : 99 bytes\nversion 17.9\nhostname a\nend', 'hostname a')).toBe('');
	});

	it('replaces a banner as one setting', () => {
		expect(fix('banner motd ^C\nOld text\n^C\nhostname a', 'banner motd ^C\nNew text\nsecond line\n^C\nhostname a')).toBe('banner motd ^C\nNew text\nsecond line\n^C');
		expect(fix('banner motd #Old#\nhostname a', 'hostname a')).toBe('no banner motd');
	});
});

describe('sections', () => {
	it('adds a section with everything in it, and removes one with the command for its kind', () => {
		expect(fix('hostname a', 'hostname a\ninterface Loopback5\n ip address 10.5.5.5 255.255.255.255', 'ios')).toBe('interface Loopback5\n ip address 10.5.5.5 255.255.255.255');
		expect(fix('interface Loopback5\n ip address 10.5.5.5 255.255.255.255\nhostname a', 'hostname a', 'ios')).toBe('no interface Loopback5');
		expect(fix('route-map RM permit 10\n match tag 5\nroute-map RM permit 20', 'route-map RM permit 10\n match tag 5', 'ios')).toBe('no route-map RM permit 20');
		expect(fix('router bgp 65000\n  neighbor 192.0.2.1\n    remote-as 65001\n  neighbor 192.0.2.2\n    remote-as 65002', 'router bgp 65000\n  neighbor 192.0.2.1\n    remote-as 65001', 'nxos')).toBe(
			'router bgp 65000\n  no neighbor 192.0.2.2',
		);
	});

	it('changes an IOS neighbor remote-as in place, and removes a neighbor with it', () => {
		const neighbor = (as: number) => `router bgp 65000\n neighbor 192.0.2.1 remote-as ${as}\n neighbor 192.0.2.1 description core\n neighbor 192.0.2.1 password secret`;
		const changed = remediate(neighbor(65001), neighbor(65002), 'ios');
		expect(changed.text).toBe('router bgp 65000\n neighbor 192.0.2.1 remote-as 65002');
		expect(changed.checks).toBe(0);
		expect(fix('router bgp 65000\n neighbor 192.0.2.1 remote-as 65001\n neighbor 192.0.2.2 remote-as 65002', 'router bgp 65000\n neighbor 192.0.2.1 remote-as 65001', 'ios')).toBe(
			'router bgp 65000\n no neighbor 192.0.2.2 remote-as 65002',
		);
	});

	// Cisco's BGP command reference: "no neighbor X remote-as" takes the entry out of the table, and
	// "no neighbor X peer-group G" removes "all of the BGP configuration for that neighbor".
	it('removes an IOS neighbor with one line, also what it has under address families', () => {
		const other = ' neighbor 192.0.2.2 remote-as 65002\n neighbor 192.0.2.2 description edge';
		const run = `router bgp 65000\n neighbor 192.0.2.1 remote-as 65001\n neighbor 192.0.2.1 description core\n${other}\n address-family ipv4\n  no neighbor 192.0.2.1 activate\n  neighbor 192.0.2.2 activate\n exit-address-family\n address-family vpnv4\n  neighbor 192.0.2.1 activate\n  neighbor 192.0.2.1 send-community extended\n  neighbor 192.0.2.2 activate\n exit-address-family`;
		const want = `router bgp 65000\n${other}\n address-family ipv4\n  neighbor 192.0.2.2 activate\n exit-address-family\n address-family vpnv4\n  neighbor 192.0.2.2 activate\n exit-address-family`;
		const r = remediate(run, want, 'ios');
		expect(r.text).toBe('router bgp 65000\n no neighbor 192.0.2.1 remote-as 65001');
		expect(r.warnings).toEqual([]);
		// The other way every line is set.
		expect(fix(want, run, 'ios')).toContain('  neighbor 192.0.2.1 send-community extended');
	});

	it('keeps a neighbor of a VRF apart from the global one with the same address', () => {
		const vrf = ' address-family ipv4 vrf A\n  neighbor 192.0.2.1 remote-as 65001\n  neighbor 192.0.2.1 activate';
		const global = ' neighbor 192.0.2.1 remote-as 65001\n neighbor 192.0.2.1 description core';
		expect(fix(`router bgp 65000\n${global}\n${vrf}`, `router bgp 65000\n${vrf}`, 'ios')).toBe('router bgp 65000\n no neighbor 192.0.2.1 remote-as 65001');
		expect(fix(`router bgp 65000\n${global}\n${vrf}`, `router bgp 65000\n${global}\n address-family ipv4 vrf A\n  redistribute connected`, 'ios')).toBe(
			'router bgp 65000\n address-family ipv4 vrf A\n  no neighbor 192.0.2.1 remote-as 65001\n  redistribute connected',
		);
	});

	it('removes a peer group and its members with one line, and a member with its membership', () => {
		const group = ' neighbor G peer-group\n neighbor G remote-as 65001\n neighbor G update-source Loopback0';
		const member = ' neighbor 192.0.2.1 peer-group G\n neighbor 192.0.2.1 description core';
		expect(fix(`router bgp 65000\n${group}\n${member}`, 'router bgp 65000', 'ios')).toBe('router bgp 65000\n no neighbor G peer-group');
		expect(fix(`router bgp 65000\n${group}\n${member}`, `router bgp 65000\n${group}`, 'ios')).toBe('router bgp 65000\n no neighbor 192.0.2.1 peer-group G');
	});

	it('sets a neighbor again when it leaves its peer group, with a warning', () => {
		const own = ' neighbor 192.0.2.1 remote-as 65001\n neighbor 192.0.2.1 description core';
		const af = ' address-family ipv4\n  neighbor 192.0.2.1 activate';
		const r = remediate(`router bgp 65000\n neighbor G peer-group\n${own}\n neighbor 192.0.2.1 peer-group G\n${af}`, `router bgp 65000\n neighbor G peer-group\n${own}\n${af}`, 'ios');
		expect(r.text).toBe(`router bgp 65000\n no neighbor 192.0.2.1 peer-group G\n${own}\n${af}`);
		expect(r.warnings).toEqual(['In router bgp 65000, "no neighbor 192.0.2.1 peer-group G" removes all the configuration of neighbor 192.0.2.1; the commands set it again after. Its BGP session goes down in between.', expect.stringMatching(/^Less tested here: BGP peer groups\./)]);
	});

	// Cisco's BGP command reference, "neighbor activate": the "no" form removes the neighbor's other lines too,
	// shown for a neighbor of a VRF; the global neighbor in the same example stays.
	it('warns that "no neighbor X activate" may remove the neighbor', () => {
		const vrf = (state: string) => `router bgp 64496\n address-family ipv4 vrf vrf1\n  redistribute connected\n  neighbor 192.168.1.4 remote-as 100${state}\n  neighbor 192.168.1.4 weight 200`;
		for (const off of ['', '\n  no neighbor 192.168.1.4 activate']) {
			const r = remediate(vrf('\n  neighbor 192.168.1.4 activate'), vrf(off), 'ios');
			expect(r.text).toBe('router bgp 64496\n address-family ipv4 vrf vrf1\n  no neighbor 192.168.1.4 activate');
			expect(r.blocks[0].lines[0].note).toEqual({ level: 'warning', message: 'This may remove other configuration of neighbor 192.168.1.4 too.' });
			expect(r.warnings).toHaveLength(1);
			expect(r.warnings[0]).toContain('did not bring back its weight and prefix-list');
		}

		const global = (...states: string[]) => `router bgp 64496\n neighbor 10.0.0.1 remote-as 64497\n neighbor 10.0.0.2 remote-as 64497\n address-family vpnv4\n  bgp nexthop trigger delay 5${states.map((s) => `\n  ${s}`).join('')}`;
		const r = remediate(global('neighbor 10.0.0.1 activate', 'neighbor 10.0.0.2 activate'), global(), 'ios');
		expect(r.blocks[0].lines.map((l) => l.note?.level)).toEqual(['warning', 'warning']);
		expect(r.warnings).toHaveLength(1);
		expect(r.warnings[0]).toContain('neighbors 10.0.0.1, 10.0.0.2, also outside');
		expect(r.warnings[0]).toContain('not clear what happens here');
		// A neighbor active under IPv4 by default, with no line that says so.
		expect(remediate(global(), `${global()}\n address-family ipv4\n  no neighbor 10.0.0.1 activate`, 'ios').warnings).toHaveLength(1);
	});

	it('does not warn about "no neighbor X activate" for a neighbor that is new or set again', () => {
		const added = ' neighbor 10.0.0.1 remote-as 64497\n address-family ipv4\n  no neighbor 10.0.0.1 activate';
		expect(remediate('router bgp 64496\n bgp log-neighbor-changes', `router bgp 64496\n bgp log-neighbor-changes\n${added}`, 'ios').warnings).toEqual([]);
		// The same address in a VRF is another neighbor.
		const vrf = ' address-family ipv4 vrf A\n  neighbor 10.0.0.1 remote-as 65001';
		expect(remediate(`router bgp 64496\n${vrf}`, `router bgp 64496\n${added}\n${vrf}`, 'ios').warnings).toEqual([]);
		const r = remediate(`router bgp 64496\n neighbor G peer-group\n neighbor 10.0.0.1 peer-group G`, `router bgp 64496\n neighbor G peer-group\n${added}`, 'ios');
		expect(r.text).toContain('  no neighbor 10.0.0.1 activate');
		expect(r.warnings).toEqual([expect.stringContaining('the commands set it again after'), expect.stringContaining('Less tested here')]);
		// Activating is never marked.
		expect(remediate(`router bgp 64496\n${added}`, `router bgp 64496\n${added.replace('no neighbor', 'neighbor')}`, 'ios').warnings).toEqual([]);
	});

	it('does not take a peer group for gone when only its remote-as goes', () => {
		const run = 'router bgp 65000\n neighbor G peer-group\n neighbor G remote-as 65001\n neighbor G description old';
		expect(fix(run, 'router bgp 65000\n neighbor G peer-group', 'ios')).toBe('router bgp 65000\n no neighbor G remote-as 65001\n no neighbor G description old');
	});

	it('resets a physical interface instead of removing it', () => {
		const r = remediate('interface GigabitEthernet0/0/2\n description spare\nhostname a', 'hostname a', 'ios');
		expect(r.text).toBe('default interface GigabitEthernet0/0/2');
		expect(r.blocks[0].lines[0].note?.level).toBe('warning');
	});

	it('matches interfaces whatever their abbreviation or case', () => {
		expect(fix('interface Gi0/0/1\n description x', 'interface GigabitEthernet0/0/1\n description x', 'ios')).toBe('');
	});
});

describe('ordered lists', () => {
	it('changes NX-OS ACL entries by sequence number', () => {
		expect(fix('ip access-list A\n  10 permit ip 192.0.2.0/24 any\n  20 permit ip 198.51.100.0/24 any', 'ip access-list A\n  10 permit ip 192.0.2.0/25 any\n  15 permit ip 203.0.113.0/24 any', 'nxos')).toBe(
			'ip access-list A\n  no 20\n  no 10\n  10 permit ip 192.0.2.0/25 any\n  15 permit ip 203.0.113.0/24 any',
		);
	});

	it('changes prefix-list entries by seq', () => {
		expect(fix('ip prefix-list P seq 5 permit 10.0.0.0/8\nip prefix-list P seq 10 permit 172.16.0.0/12', 'ip prefix-list P seq 5 permit 10.0.0.0/16\nip prefix-list P seq 10 permit 172.16.0.0/12')).toBe(
			'no ip prefix-list P seq 5 permit 10.0.0.0/8\nip prefix-list P seq 5 permit 10.0.0.0/16',
		);
	});

	it('appends to or removes from an IOS ACL without sequence numbers in place, and recreates it otherwise', () => {
		const run = 'ip access-list extended E\n permit tcp any any eq 22\n permit tcp any any eq 443';
		expect(fix(run, `${run}\n deny ip any any`, 'ios')).toBe('ip access-list extended E\n deny ip any any');
		expect(fix(run, 'ip access-list extended E\n permit tcp any any eq 443', 'ios')).toBe('ip access-list extended E\n no permit tcp any any eq 22');
		const r = remediate(run, 'ip access-list extended E\n permit tcp any any eq 443\n permit tcp any any eq 22', 'ios');
		expect(r.text).toBe('no ip access-list extended E\nip access-list extended E\n permit tcp any any eq 443\n permit tcp any any eq 22');
		expect(r.warnings[0]).toMatch(/removed and created again/);
	});

	it('recreates an IOS numbered ACL for any change but an addition at its end', () => {
		expect(fix('access-list 10 permit 192.0.2.1', 'access-list 10 permit 192.0.2.1\naccess-list 10 permit 192.0.2.2', 'ios')).toBe('access-list 10 permit 192.0.2.2');
		expect(fix('access-list 10 permit 192.0.2.1\naccess-list 10 permit 192.0.2.2', 'access-list 10 permit 192.0.2.1', 'ios')).toBe('no access-list 10\naccess-list 10 permit 192.0.2.1');
		expect(fix('access-list 10 permit 192.0.2.1\nhostname a', 'hostname a', 'ios')).toBe('no access-list 10');
	});

	it('adds and removes VLANs as sets, however they are written', () => {
		expect(fix('vlan 1,10-12\nvlan 10\n  name A', 'vlan 1,10-12,20-21\nvlan 10\n  name A\nvlan 20\n  name B', 'nxos')).toBe('vlan 20-21\nvlan 20\n  name B');
		expect(fix('vlan 1,10-12\nvlan 10\n  name A', 'vlan 1,10\nvlan 10\n  name C', 'nxos')).toBe('vlan 10\n  name C\nno vlan 11-12');
	});
});

describe('order', () => {
	it('creates objects before what uses them, and removes them after', () => {
		const run = `vrf definition OLD
 address-family ipv4
ip prefix-list OLD seq 5 permit 10.0.0.0/8
route-map RM permit 10
 match ip address prefix-list OLD
interface Gi1
 vrf forwarding OLD`;
		const want = `vrf definition NEW
 address-family ipv4
ip prefix-list NEW seq 5 permit 10.0.0.0/8
route-map RM permit 10
 match ip address prefix-list NEW
interface Gi1
 vrf forwarding NEW`;
		expect(fix(run, want, 'ios').split('\n')).toEqual([
			'vrf definition NEW',
			' address-family ipv4',
			'ip prefix-list NEW seq 5 permit 10.0.0.0/8',
			'route-map RM permit 10',
			' match ip address prefix-list NEW',
			' no match ip address prefix-list OLD',
			'interface Gi1',
			' vrf forwarding NEW',
			'no ip prefix-list OLD seq 5 permit 10.0.0.0/8',
			'no vrf definition OLD',
		]);
	});

	it('adds features first and removes them last, with a warning', () => {
		const r = remediate('feature ospf\nrouter ospf 1\n  router-id 192.0.2.1', 'feature bgp\nrouter bgp 65000\n  router-id 192.0.2.1', 'nxos');
		expect(r.text.split('\n')).toEqual(['feature bgp', 'no router ospf 1', 'router bgp 65000', '  router-id 192.0.2.1', 'no feature ospf']);
		expect(r.blocks.at(-1)!.lines[0].note?.level).toBe('warning');
	});
});

describe('how people log in', () => {
	const notes = (run: string, want: string, platform: 'ios' | 'nxos' = 'ios') => remediate(run, want, platform).blocks.flatMap((b) => b.lines.map((l) => l.note?.level));

	it('sets a new secret over the old one, never "no" first', () => {
		expect(fix('username admin privilege 15 secret 9 $9$abc\nenable secret 9 aaa', 'username admin privilege 15 secret 9 $9$def\nenable secret 9 bbb', 'ios')).toBe('username admin privilege 15 secret 9 $9$def\nenable secret 9 bbb');
		expect(fix('username admin password 5 abc role network-admin', 'username admin password 5 def role network-admin', 'nxos')).toBe('username admin password 5 def role network-admin');
	});

	it('changes the login lines of a vty in place', () => {
		const run = 'line vty 0 4\n access-class 10 in\n transport input all\n exec-timeout 0 0\n login local\n password 7 A';
		const want = 'line vty 0 4\n access-class 20 in\n transport input ssh\n exec-timeout 10 0\n login authentication VTY\n password 7 B';
		expect(fix(run, want, 'ios')).toBe(want);
		expect(notes(run, want).every((n) => n === undefined)).toBe(true);
	});

	it('keeps an ACL for each direction apart', () => {
		expect(fix('line vty 0 4\n access-class 10 in\n access-class 11 out', 'line vty 0 4\n access-class 20 in\n access-class 11 out', 'ios')).toBe('line vty 0 4\n access-class 20 in');
		expect(fix('line vty 0 4\n access-class 10 in', 'line vty 0 4\n access-class 10 in\n ipv6 access-class SIX in', 'ios')).toBe('line vty 0 4\n ipv6 access-class SIX in');
	});

	it('adds a new user before removing the old one', () => {
		expect(fix('username old privilege 15 secret 9 a\nhostname a', 'username new privilege 15 secret 9 b\nhostname b', 'ios')).toBe('username new privilege 15 secret 9 b\nhostname b\nno username old');
	});

	it('removes a user first only where IOS needs it, with a warning', () => {
		const r = remediate('username admin privilege 15 password 7 0822', 'username admin privilege 15 secret 9 x', 'ios');
		expect(r.text).toBe('no username admin\nusername admin privilege 15 secret 9 x');
		expect(r.blocks[0].lines[0].note?.level).toBe('warning');
	});

	it('marks a privilege level left out, and removes an old NX-OS role after the new one', () => {
		expect(notes('username a privilege 15 secret 9 x', 'username a secret 9 y')).toEqual(['check']);
		expect(fix('username a password 5 x role network-admin', 'username a password 5 x role network-operator', 'nxos')).toBe('username a password 5 x role network-operator\nno username a role network-admin');
	});

	it('leaves the other lines of a user alone', () => {
		expect(fix('username a secret 9 x\nusername a autocommand show clock', 'username a secret 9 y\nusername a autocommand show clock', 'ios')).toBe('username a secret 9 y');
	});

	it('builds AAA from the users up, and takes it down in reverse', () => {
		const plain = 'line vty 0 4\n login local';
		const aaa = 'aaa new-model\naaa group server tacacs+ T\n server name S\naaa authentication login VTY group T local\ntacacs server S\n address ipv4 192.0.2.5\nusername admin secret 9 x\nline vty 0 4\n login authentication VTY';
		const r = remediate(plain, aaa, 'ios');
		expect(r.text.split('\n').filter((l) => !l.startsWith(' '))).toEqual(['username admin secret 9 x', 'aaa new-model', 'tacacs server S', 'aaa group server tacacs+ T', 'aaa authentication login VTY group T local', 'line vty 0 4']);
		expect(r.warnings).toHaveLength(2);
		expect(fix(aaa, plain, 'ios').split('\n').filter((l) => !l.startsWith(' '))).toEqual(['line vty 0 4', 'no aaa authentication login VTY group T local', 'no aaa group server tacacs+ T', 'no tacacs server S', 'no aaa new-model', 'no username admin']);
	});

	it('replaces a server key, and does not take a key chain’s "key 1" for one', () => {
		expect(fix('radius server R\n key 7 AA', 'radius server R\n key 7 BB', 'ios')).toBe('radius server R\n key 7 BB');
		expect(keyOf('key 1')).toBe('key 1');
	});
});

describe('checks on the result', () => {
	it('warns about management access and reports faults the intended configuration brings', () => {
		const r = remediate('line vty 0 4\n transport input ssh', 'line vty 0 4\n transport input ssh\n access-class MGMT in', 'ios');
		expect(r.warnings).toEqual(['These commands change management access (lines, the management interface, AAA or SSH). Keep a second session open while you apply them.']);
		expect(r.intendedFindings.map((f) => f.message)).toEqual(['IPv4 ACL MGMT is not defined in this configuration.']);
	});

	it('gives nothing for the same configuration, and the reverse for the undo', () => {
		const a = 'hostname a\ninterface Gi1\n description x\n shutdown';
		const b = 'hostname b\ninterface Gi1\n description y\n no shutdown';
		expect(fix(a, a)).toBe('');
		expect(fix(a, b, 'ios')).toBe('hostname b\ninterface Gi1\n description y\n no shutdown');
		expect(fix(b, a, 'ios')).toBe('hostname a\ninterface Gi1\n description x\n shutdown');
	});
});

// --- Random round trip

// A small model of how a device takes the commands, built from the same rules: enough to check
// that the commands land in the right sections and in an order that ends at the intended
// configuration. It cannot show the rules match a real device; the tests above pin those.
interface M {
	text: string;
	children: M[];
}

const model = (text: string): M[] => {
	const conv = (nodes: ReturnType<typeof parseTree>): M[] => nodes.map((n) => ({ text: n.text, children: conv(n.children) }));
	return conv(parseTree(text));
};

function apply(config: M[], script: M[]) {
	for (const s of script) {
		const t = s.text;
		if (/^default interface /.test(t)) {
			removeWhere(config, (c) => keyOf(c.text) === keyOf(t.slice(8)));
			continue;
		}
		if (/^no /.test(t)) {
			const x = t.slice(3);
			const seq = /^\d+$/.test(x) ? x : null;
			const list = /^(access-list \S+|ip as-path access-list \S+|ip community-list \S+)$/.test(x);
			removeWhere(config, (c) => c.text === x || (seq !== null && c.text.startsWith(`${seq} `)) || (list && c.text.startsWith(`${x} `)) || (keyOf(c.text).startsWith('=') && c.text.startsWith(`${x} `)) || keyOf(c.text) === keyOf(x));
			continue;
		}
		const key = keyOf(t);
		let node = config.find((c) => c.text === t) ?? (s.children.length ? config.find((c) => keyOf(c.text) === key) : undefined);
		if (!node) {
			if (key.startsWith('=') || key === 'shutdown') removeWhere(config, (c) => keyOf(c.text) === key);
			node = { text: t, children: [] };
			config.push(node);
		}
		apply(node.children, s.children);
	}
}

function removeWhere(list: M[], test: (m: M) => boolean) {
	for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) list.splice(i, 1);
}

// "no X" lines are defaults the model drops; sections are compared in any order, except ACL entries.
const normal = (nodes: M[], ordered = false): string[] => {
	const lines = nodes.filter((n) => !/^no /.test(n.text)).map((n) => [n.text, ...normal(n.children, /^ip access-list/.test(n.text)).map((c) => ` ${c}`)].join('\n'));
	return ordered ? lines : lines.sort();
};

describe('random round trip', () => {
	let seed = 4242;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed % n;
	};
	const pick = <T,>(xs: T[]) => xs[rand(xs.length)];

	function config(): string {
		const out: string[] = [`hostname r${rand(3)}`];
		for (const p of ['PA', 'PB', 'PC']) if (rand(2)) for (const seq of [5, 10, 15].filter(() => rand(2))) out.push(`ip prefix-list ${p} seq ${seq} permit 10.${rand(3)}.0.0/16`);
		for (const m of ['RA', 'RB']) {
			if (!rand(2)) continue;
			for (const seq of [10, 20].filter(() => rand(2))) out.push(`route-map ${m} permit ${seq}`, ...(rand(2) ? [` match ip address prefix-list ${pick(['PA', 'PB', 'PC'])}`] : []), ...(rand(2) ? [` set local-preference ${pick([100, 200])}`] : []));
		}
		if (rand(2)) out.push('ip access-list extended E', ...['permit tcp any any eq 22', 'permit tcp any any eq 443', 'deny ip any any'].filter(() => rand(3)).map((l) => ` ${l}`));
		if (rand(2)) for (const host of ['192.0.2.1', '192.0.2.2'].filter(() => rand(2))) out.push(`access-list 10 permit ${host}`);
		for (const i of ['GigabitEthernet0/0/1', 'GigabitEthernet0/0/2', 'Loopback1', 'Loopback2']) {
			if (!rand(3)) continue;
			out.push(`interface ${i}`);
			if (rand(2)) out.push(` description ${pick(['a', 'b'])}`);
			if (rand(2)) out.push(` ip address 10.9.${rand(3)}.1 255.255.255.0`);
			if (rand(2)) out.push(pick([' shutdown', ' no shutdown']));
			if (rand(2)) out.push(` ip helper-address 192.0.2.${pick([50, 51])}`);
			if (rand(3) === 0) out.push(' ip access-group E in');
		}
		if (rand(2)) {
			out.push('router bgp 65000');
			for (const n of ['192.0.2.10', '192.0.2.11'].filter(() => rand(2))) out.push(` neighbor ${n} remote-as ${pick([65001, 65002])}`, ...(rand(2) ? [` neighbor ${n} route-map ${pick(['RA', 'RB'])} in`] : []));
		}
		return out.join('\n');
	}

	it('the commands turn every running configuration into the intended one', () => {
		for (let round = 0; round < 400; round++) {
			const run = config();
			const want = config();
			const script = remediate(run, want, 'ios').text;
			const result = model(run);
			apply(result, model(script));
			expect({ run, want, script, result: normal(result) }).toEqual({ run, want, script, result: normal(model(want)) });
		}
	});
});

// A list on IOS as the IOS XE sequence-numbering guide describes it: an entry without a number goes
// 5 or 10 past the last one, and an entry the list already has is not added again.
describe('random lists on a device that takes no entry twice', () => {
	let seed = 99;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return (seed >> 8) % n;
	};
	const bodies = ['A', 'B', 'C', 'D'].map((_, i) => `permit 10.${i}.0.0`);
	const shuffled = () => {
		const pool = [...bodies];
		return Array.from({ length: 1 + rand(4) }, () => pool.splice(rand(pool.length), 1)[0]);
	};
	const device = (script: string, step: number, start: { seq: number; body: string }[] = []) => {
		let entries = [...start];
		for (const line of script.split('\n').filter(Boolean)) {
			const no = /(^| )no /.test(line);
			const m = /(?:seq )?(\d+ )?(permit 10\.\d\.0\.0)\S*(?: \S+)?$/.exec(line);
			const bare = /^\s*no (\d+)$/.exec(line);
			if (bare) entries = entries.filter((e) => e.seq !== Number(bare[1]));
			else if (!m) {
				if (no) entries = [];
			} else if (no) entries = entries.filter((e) => e.body !== m[2]);
			else if (!entries.some((e) => e.body === m[2])) {
				const seq = m[1] ? Number(m[1]) : Math.floor(Math.max(0, ...entries.map((e) => e.seq)) / step) * step + step;
				if (entries.some((e) => e.seq === seq)) throw new Error(`${line}: number in use`);
				entries.push({ seq, body: m[2] });
			}
		}
		return entries.sort((a, b) => a.seq - b.seq);
	};
	const order = (entries: { body: string }[]) => entries.map((e) => e.body);

	it.each([
		['prefix-list', 5, (body: string, seq: number | null) => `ip prefix-list P ${seq ? `seq ${seq} ` : ''}${body}/16`, ''],
		['ACL', 10, (body: string, seq: number | null) => ` ${seq ? `${seq} ` : ''}${body} 0.0.255.255`, 'ip access-list standard P\n'],
	] as const)('ends with the intended %s, in order', (_, step, line, header) => {
		for (let round = 0; round < 500; round++) {
			const make = () => {
				const numbered = rand(2) === 0;
				return header + shuffled().map((b, i) => line(b, numbered ? (i + 1) * step : null)).join('\n');
			};
			const [run, want] = [make(), make()];
			const script = remediate(run, want, 'ios').text;
			expect({ run, want, script, order: order(device(script, step, device(run, step))) }).toEqual({ run, want, script, order: order(device(want, step)) });
		}
	});
});

// BGP neighbors on IOS as the command reference describes them: a neighbor goes with all its lines, and
// a line for a neighbor or group that is not there is refused.
describe('random BGP neighbors on a device that refuses a neighbor it does not have', () => {
	let seed = 7;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return (seed >> 8) % n;
	};
	const make = () => {
		const groups = ['G1', 'G2'].filter(() => rand(2));
		const peers = ['192.0.2.1', '192.0.2.2', '2001:DB8::1'].filter(() => rand(3));
		const out = ['router bgp 65000', ...groups.flatMap((g) => [` neighbor ${g} peer-group`, ` neighbor ${g} remote-as 65001`])];
		for (const p of peers) {
			const group = groups.length && rand(2) ? groups[rand(groups.length)] : null;
			if (!group || rand(2)) out.push(` neighbor ${p} remote-as ${65001 + rand(2)}`);
			if (group) out.push(` neighbor ${p} peer-group ${group}`);
			if (rand(2)) out.push(` neighbor ${p} description d${rand(2)}`);
		}
		// As IOS writes it with "no bgp default ipv4-unicast": every neighbor under IPv4, active or not.
		out.push(' address-family ipv4', '  bgp nexthop trigger delay 5', ...peers.map((p) => `  ${rand(3) ? '' : 'no '}neighbor ${p} activate`));
		out.push(' address-family vpnv4', '  bgp nexthop trigger delay 5', ...peers.filter(() => rand(2)).map((p) => `  neighbor ${p} activate`));
		return out.join('\n');
	};
	// Lines as "section | line".
	const device = (script: string, start: string[] = []) => {
		let lines = [...start];
		let af = '';
		for (const raw of script.split('\n').filter((l) => /^ /.test(l))) {
			const line = raw.trim();
			if (line.startsWith('address-family')) af = line;
			if (/^ \S/.test(raw) && !line.startsWith('address-family')) af = '';
			const m = /^(no )?neighbor (\S+) (.+)$/.exec(line);
			if (!m) continue;
			const [, no, name, rest] = m;
			const about = (l: string, who: string) => l.includes(` neighbor ${who} `);
			const known = lines.some((l) => about(l, name));
			const creates = /^(remote-as|peer-group)/.test(rest);
			if (!known && (no || !creates)) throw new Error(`refused: ${line}\n${script}`);
			if (no && rest === 'peer-group') {
				const gone = [name, ...lines.flatMap((l) => new RegExp(` neighbor (\\S+) peer-group ${name}$`).exec(l)?.[1] ?? [])];
				lines = lines.filter((l) => !gone.some((g) => about(l, g)));
			} else if (no && creates) lines = lines.filter((l) => !about(l, name));
			else {
				const word = rest.split(' ')[0];
				lines = lines.filter((l) => !(l.startsWith(`${af} | `) && about(l, name) && l.split(` ${name} `)[1].split(' ')[0] === word));
				if (!no) lines.push(`${af} | neighbor ${name} ${rest}`);
			}
		}
		return lines.sort();
	};

	it('ends with the intended neighbors', () => {
		for (let round = 0; round < 1000; round++) {
			const [run, want] = [make(), make()];
			const script = remediate(run, want, 'ios').text;
			expect({ run, want, script, lines: device(script, device(run)) }).toEqual({ run, want, script, lines: device(want) });
		}
	});
});

describe('the undo commands', () => {
	it('carry their own notes and warnings', async () => {
		const { handle } = await import('../src/lib/config/remediate-job');
		const config = (state: string) => `router bgp 64496\n address-family ipv4 vrf vrf1\n  neighbor 192.168.1.4 remote-as 100${state}`;
		// Activating is safe; undoing it is what may take the neighbor away.
		const r = handle({ running: config(''), intended: config('\n  neighbor 192.168.1.4 activate'), platform: 'ios' });
		if (r.kind !== 'done') throw new Error(r.message);
		expect(r.fix.warnings).toEqual([]);
		expect(r.undo.warnings).toHaveLength(1);
		expect(r.undoLines.map((l) => l.text).join('\n')).toBe(r.undo.text);
		expect(r.undoLines.at(-1)).toMatchObject({ text: '  no neighbor 192.168.1.4 activate', note: { level: 'warning' } });
	});
});

describe('the samples', () => {
	it('give the commands their comments describe', async () => {
		const { REMEDIATION_SAMPLES } = await import('../src/lib/config/remediate-examples');
		const { handle } = await import('../src/lib/config/remediate-job');
		const run = (id: string) => {
			const s = REMEDIATION_SAMPLES.find((x) => x.id === id)!;
			const r = handle({ running: s.running, intended: s.intended, platform: 'auto' });
			if (r.kind !== 'done') throw new Error(r.message);
			return { platform: r.fix.platform, lines: r.lines.map((l) => (l.note ? `${l.text}  [${l.note.level}]` : l.text)), warnings: r.fix.warnings, undo: r.undo.text.split('\n').length };
		};
		expect(run('simple')).toEqual({
			platform: 'ios',
			lines: [
				'ip access-list extended GUEST-IN',
				' permit tcp any any eq 443',
				'ip prefix-list LAN seq 5 permit 10.20.0.0/16 le 24',
				'route-map TO-WAN permit 10',
				' match ip address prefix-list LAN',
				' no match ip address prefix-list LAN-OLD',
				'interface GigabitEthernet0/0/0',
				' no ip verify unicast source reachable-via rx  [check]',
				' description WAN uplink, circuit ABC-123',
				' mtu 1500',
				'interface GigabitEthernet0/0/1.30',
				' no ip helper-address 10.20.1.10',
				' ip helper-address 10.20.1.20',
				' no shutdown',
				'no interface Loopback9',
				'no ip prefix-list LAN-OLD seq 5 permit 10.20.0.0/16 le 24',
			],
			warnings: [],
			// The 17 lines that reverse the change, and uRPF put back on the uplink.
			undo: 18,
		});
		expect(run('complex')).toEqual({
			platform: 'nxos',
			lines: [
				'vlan 30',
				'  name STORAGE',
				'  vn-segment 30030',
				'ip access-list MGMT-ONLY',
				'  no 20',
				'  20 permit ip 203.0.113.0/24 any',
				'interface Vlan20',
				'  vrf member TENANT',
				'  ip address 10.20.0.1/24',
				'  fabric forwarding mode anycast-gateway',
				'interface Vlan30',
				'  no shutdown',
				'  vrf member TENANT',
				'  ip address 10.30.0.1/24',
				'  fabric forwarding mode anycast-gateway',
				'interface nve1',
				'  member vni 30030',
				'    mcast-group 239.1.1.30',
				'interface Ethernet1/49',
				'  switchport trunk allowed vlan add 30',
				'evpn',
				'  vni 30030 l2',
				'    rd auto',
				'    route-target import auto',
				'    route-target export auto',
				'no route-map RM-OLD-EXPORT permit 10',
			],
			warnings: ['Changing the VRF of interface Vlan20 removes its layer-3 configuration; the commands set it again after the VRF.'],
			// The 16 lines that reverse the change, and the anycast gateway set again after the VRF.
			undo: 17,
		});
		const complex = REMEDIATION_SAMPLES.find((x) => x.id === 'complex')!;
		const back = handle({ running: complex.running, intended: complex.intended, platform: 'auto' });
		expect(back.kind === 'done' && back.undo.text).toContain(['interface Vlan20', '  vrf member LAB', '  ip address 10.20.0.1/24', '  fabric forwarding mode anycast-gateway'].join('\n'));
	});
});
