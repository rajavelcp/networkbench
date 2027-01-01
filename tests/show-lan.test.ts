// The tables of src/lib/show/lan.ts: port channels, vPC, HSRP, VRRP, CDP and LLDP.
import { describe, expect, it } from 'vitest';
import { compareShow } from '../src/lib/show/compare';
import { type Kind, readShow } from '../src/lib/show/parse';
import { SAMPLES } from './show-samples';

const rows = (text: string, kind: Kind) =>
	readShow(text).tables.filter((table) => table.kind === kind).flatMap(({ items }) => [...items.values()].map(({ name, fields, up }) => [name, up, fields.map(([label, value]) => `${label}: ${value}`).join(', ')]));
const changes = (before: string, after: string) => compareShow(before, after)!.tables.flatMap((table) => table.changes.map(({ type, name }) => `${table.title}: ${type} ${name}`));

describe('port channels', () => {
	it('reads each channel and each member on IOS', () => {
		expect(rows(SAMPLES.iosSwitch, 'channel')).toEqual([
			['Po1', true, 'State: SU (Layer 2, in use), Protocol: LACP'],
			['Gi1/0/1 in Po1', true, 'Member: P (bundled)'],
			['Gi1/0/2 in Po1', true, 'Member: P (bundled)'],
			['Gi1/0/3 in Po1', false, 'Member: D (down)'],
			['Gi1/0/4 in Po1', false, 'Member: s (suspended)'],
			['Po2', false, 'State: RD (Layer 3, down), Protocol: PAgP'],
			['Te1/1/1 in Po2', false, 'Member: I (stand-alone)'],
			['Po11', false, 'State: SD (Layer 2, down), Protocol: none'],
		]);
	});

	it('reads them on NX-OS, also without members', () => {
		expect(rows(SAMPLES.nxosSwitch, 'channel')).toEqual([
			['Po10', true, 'State: SU (Layer 2, in use), Protocol: LACP, Type: Eth'],
			['Eth1/47 in Po10', true, 'Member: P (bundled)'],
			['Eth1/48 in Po10', true, 'Member: P (bundled)'],
			['Po20', false, 'State: SD (Layer 2, down), Protocol: LACP, Type: Eth'],
			['Eth1/20 in Po20', false, 'Member: D (down)'],
			['Po12', false, 'State: RD (Layer 3, down), Protocol: NONE, Type: Eth'],
		]);
	});

	it('says which member went down, and which is gone', () => {
		const { nxosSwitch: before } = SAMPLES;
		expect(changes(before, before.replace('Eth1/48(P)', 'Eth1/48(s)'))).toEqual(['Port channels: down Eth1/48 in Po10']);
		expect(changes(before, before.replace('   Eth1/48(P)', ''))).toEqual(['Port channels: lost Eth1/48 in Po10']);
	});

	it('leaves a member line without its channel, and a flag it does not know', () => {
		const head = 'Group  Port-channel  Protocol    Ports\n------+-------------+-----------+------';
		expect([...readShow(`${head}\n                Gi1/0/1(P)`).read]).toEqual([1, 2]);
		expect(rows(`${head}\n1      Po1(SN)         LACP        Gi1/0/1(z)`, 'channel')).toEqual([['Po1', false, 'State: SN, Protocol: LACP'], ['Gi1/0/1 in Po1', false, 'Member: z']]);
	});
});

describe('a long line', () => {
	it('is read in no time, whatever it holds', () => {
		const head = 'Flags:  D - down        P - bundled in port-channel\nGroup  Port-channel  Protocol    Ports\n1      Po1(SU)         LACP        Gi1/0/1(P)\n';
		for (const part of ['!(A)', '!(A) ', 'A ', 'R - Router ', '1 ']) expect(readShow(`${head}   ${part.repeat(3000)}!`).read.has(4)).toBe(false);
	});
});

describe('vPC', () => {
	it('reads the domain, the peer link and each vPC, with cells that go on in the next line', () => {
		const read = rows(SAMPLES.nxosSwitch, 'vpc');
		expect(read[0].slice(0, 2)).toEqual(['vPC domain', true]);
		expect(read[0][2]).toContain('vPC domain id: 100, Peer status: peer adjacency formed ok, vPC keep-alive status: peer is alive');
		expect(read.slice(1)).toEqual([
			['Peer link Po10', true, 'ID: 1, Port: Po10, Status: up, Active VLANs: 1-2,10,20,30-40,50,60,70,80,90,100,110,120,130,140,150'],
			['vPC 20', true, 'Port: Po20, Status: up, Consistency: success, Reason: success, Active VLANs: 1-2,10'],
			['vPC 21', false, 'Port: Po21, Status: down*, Consistency: success, Reason: success, Active VLANs: -'],
			['vPC 22', false, 'Port: Po22, Status: down, Consistency: Not Applicable, Reason: Consistency Check Not Performed, Active VLANs: -'],
		]);
	});

	it('reads rows that lost their spacing', () => {
		const text = 'vPC domain id : 1\nvPC status\nId Port Status Consistency Reason Active vlans\n-- ---- ------ ----------- ------ ------------\n20 Po20 down failed Global compat check failed -';
		expect(rows(text, 'vpc')[1]).toEqual(['vPC 20', false, 'Port: Po20, Status: down, Consistency: failed, Reason: Global compat check failed, Active VLANs: -']);
	});

	it('reports a lost peer, and not the seconds left of a timer', () => {
		const { nxosSwitch: before } = SAMPLES;
		expect(changes(before, before.replace('peer adjacency formed ok', 'peer link is down'))).toEqual(['vPC: down vPC domain']);
		const timer = (left: string) => before.replace('Timer is off.(timeout = 30s)', `Timer is on.(timeout = 30s, ${left} left)`);
		expect(changes(timer('21s'), timer('3s'))).toEqual([]);
	});
});

describe('HSRP and VRRP', () => {
	it('reads HSRP groups of both', () => {
		expect(rows(SAMPLES.iosGateway, 'hsrp')).toEqual([
			['Vl10 group 10', true, 'State: Active, Priority: 110, Preempt: yes, Active: local, Standby: 10.0.10.3, Virtual address: 10.0.10.1'],
			['Vl20 group 20', true, 'State: Standby, Priority: 100, Preempt: no, Active: 10.0.20.3, Standby: local, Virtual address: 10.0.20.1'],
			['Vl30 group 30', false, 'State: Init, Priority: 100, Preempt: no, Active: unknown, Standby: unknown, Virtual address: 10.0.30.1'],
			['GigabitEthernet0/0/1.100 group 100 IPv6', true, 'State: Active, Priority: 105, Preempt: yes, Active: local, Standby: FE80::3, Virtual address: FE80::5:73FF:FEA0:1'],
		]);
		expect(rows(SAMPLES.nxosSwitch, 'hsrp')).toEqual([
			['Vlan10 group 10', true, 'State: Active, Priority: 110, Preempt: yes, Active: local, Standby: 10.0.10.3, Virtual address: 10.0.10.1 (conf)'],
			['Vlan10 group 11 IPv6', true, 'State: Standby, Priority: 100, Preempt: no, Active: fe80::3, Standby: local, Virtual address: fe80::5:73ff:fea0:b (impl auto EUI64)'],
		]);
	});

	it('reads VRRP groups, and tells a blank owner from a blank preempt by the column', () => {
		expect(rows(SAMPLES.iosGateway, 'vrrp').map((row) => row[2])).toEqual([
			'State: Master, Priority: 110, Address owner: no, Preempt: yes, Master: 10.0.40.2, Virtual address: 10.0.40.1',
			'State: Master, Priority: 255, Address owner: yes, Preempt: yes, Master: 10.0.50.1, Virtual address: 10.0.50.1',
			'State: Backup, Priority: 100, Address owner: no, Preempt: no, Master: 10.0.60.3, Virtual address: 10.0.60.1',
		]);
		const spaceless = 'Interface Grp Pri Time Own Pre State Master addr Group addr\nVl40 40 110 3570 Y Master 10.0.40.2 10.0.40.1';
		expect(rows(spaceless, 'vrrp')[0][2]).toContain('Address owner or preempt: Y');
		expect(rows(SAMPLES.vrrpv3, 'vrrp').map((row) => row.slice(0, 2))).toEqual([['Et1/0 group 1 IPv4', true], ['Et1/0 group 1 IPv6', false], ['Et1/0 group 6 IPv6', true]]);
	});

	it('calls a change of role a change, and a group that stopped down', () => {
		const { iosGateway: before } = SAMPLES;
		const role = before.replace('110 P Active  local           10.0.10.3 ', '110 P Standby 10.0.10.3       local     ');
		expect(changes(before, role)).toEqual(['HSRP groups: changed Vl10 group 10']);
		expect(changes(before, before.replace('110 P Active  local           10.0.10.3 ', '110 P Init    unknown         unknown   '))).toEqual(['HSRP groups: down Vl10 group 10']);
	});
});

describe('CDP and LLDP', () => {
	it('reads the neighbors, also with the name on its own line or touching the port', () => {
		expect(rows(SAMPLES.iosSwitch, 'cdp').map((row) => [row[0], row[2]])).toEqual([
			['core1 on Gig 1/0/1', 'Port ID: Gig 1/0/24, Platform: WS-C3850-, Capability: R S I'],
			['access7.lan.example.net on Ten 1/1/1', 'Port ID: Ten 1/1/8, Platform: C9300-48P, Capability: S I'],
			['SEP0011223344AA on Gig 1/0/9', 'Port ID: Port 1, Platform: IP Phone, Capability: H P M'],
			['core1 on Gig 1/0/2', 'Port ID: Gig 2/0/24, Platform: WS-C3850-, Capability: R S I'],
		]);
		expect(rows(SAMPLES.nxosSwitch, 'cdp').map((row) => [row[0], row[2]])).toEqual([
			['spine1.example.net(FOX1234ABCD) on Eth1/10', 'Port ID: Eth1/1, Platform: N9K-C9508, Capability: R S I s'],
			['mgmt-sw on mgmt0', 'Port ID: Gig0/48, Platform: WS-C3560X-48, Capability: S I'],
		]);
		expect(rows(SAMPLES.iosSwitch, 'lldp').map((row) => [row[0], row[2]])).toEqual([
			['core1 on Gi1/0/1', 'Port ID: Gi1/0/24, Capability: B,R'],
			['building-4-access-07 on Gi1/0/2', 'Port ID: Gi2/0/24, Capability: B'],
			['door camera 2 on Gi1/0/7', 'Port ID: 0011.2233.44bb, Capability: '],
		]);
	});

	it('lists a lost neighbor, and one that moved to another port', () => {
		const { iosSwitch: before } = SAMPLES;
		expect(changes(before, before.replace(/access7\S+\n.*\n/, ''))).toEqual(['CDP neighbors: lost access7.lan.example.net on Ten 1/1/1']);
		expect(changes(before, before.replace('Gi1/0/2        120', 'Gi1/0/3        120'))).toEqual(['LLDP neighbors: lost building-4-access-07 on Gi1/0/2', 'LLDP neighbors: added building-4-access-07 on Gi1/0/3']);
	});

	it('does not take the detail for an empty list', () => {
		const detail = 'sw1#show lldp neighbors detail\nCapability codes:\n    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device\n    (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other\n------------------------------------------------\nLocal Intf: Gi1/0/1';
		expect(readShow(detail).tables).toEqual([]);
	});

	it('leaves a name alone whose row does not follow', () => {
		const head = 'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID';
		expect([...readShow(`${head}\nlonely-switch\nanother line here`).read]).toEqual([1]);
	});
});
