import { describe, expect, it } from 'vitest';
import { HOME_ACL, SAMPLES } from '../src/lib/acl/examples';
import { handle as acl } from '../src/lib/acl/report';
import { AUDIT_SAMPLES } from '../src/lib/config/examples';
import { REMEDIATION_SAMPLES } from '../src/lib/config/remediate-examples';
import { handle as remediation } from '../src/lib/config/remediate-job';
import { handle as audit } from '../src/lib/config/report';
import { POLICY_SAMPLES } from '../src/lib/policy/examples';
import { handle as policy } from '../src/lib/policy/report';
import { QOS_SAMPLES } from '../src/lib/qos/examples';
import { handle as qos } from '../src/lib/qos/report';
import { CHOOSE_PLATFORM, otherVendor, refusal } from '../src/lib/vendor';
import { resultOf } from '../src/lib/worker-client';

const JUNOS = 'set system host-name r1\nset interfaces ge-0/0/0 unit 0 family inet address 192.0.2.1/30\n';

const OTHERS: [string, string, number][] = [
	['Juniper Junos', JUNOS, 1],
	['Juniper Junos', 'version 21.4R3;\nsystem {\n    host-name r1;\n}\n', 2],
	['Cisco IOS-XR', 'hostname xr1\ninterface MgmtEth0/RP0/CPU0/0\n ipv4 address 192.0.2.1 255.255.255.0\n', 2],
	['Cisco IOS-XR', 'RP/0/RP0/CPU0:r1#show run\nhostname r1\n', 1],
	['Cisco AireOS', 'config sysname wlc\nconfig radius auth add 1 192.0.2.1 1812 ascii x\n', 1],
	['Cisco IOS-XR', 'route-policy PASS\n  pass\nend-policy\n', 3],
	['Cisco IOS-XR', 'ipv4 access-list EDGE\n 10 permit tcp any host 192.0.2.10 eq 443\n', 1],
	['Cisco ASA or FTD', 'hostname fw1\ninterface GigabitEthernet0/0\n nameif outside\n security-level 0\n', 3],
	['Cisco ASA or FTD', 'access-list outside_in extended permit tcp any host 192.0.2.10 eq https\n', 1],
	['Arista EOS', '! device: leaf1 (DCS-7050SX3, EOS-4.31.2F)\nhostname leaf1\n', 1],
	['Arista EOS', 'vrf instance RED\n', 1],
	['VyOS', "set interfaces ethernet eth0 address '192.0.2.1/24'\n", 1],
	['Palo Alto PAN-OS', 'set deviceconfig system hostname fw1\n', 1],
	['Fortinet FortiOS', 'config system global\n    set hostname "fw1"\nend\n', 1],
	['Huawei or H3C', '#\nsysname SW1\n#\n', 2],
	['MikroTik RouterOS', '/ip address\nadd address=192.0.2.1/24 interface=ether1\n', 1],
];

describe('configurations of other platforms', () => {
	it.each(OTHERS)('names %s', (name, text, line) => {
		expect(otherVendor(text)).toMatchObject({ name, line });
		expect(otherVendor(text.replace(/\n/g, '\r\n'))).toMatchObject({ name, line });
	});

	it('never refuses a sample of the tools', () => {
		const texts = [
			HOME_ACL,
			...[...SAMPLES, ...AUDIT_SAMPLES, ...POLICY_SAMPLES, ...QOS_SAMPLES].map((s) => s.config),
			...REMEDIATION_SAMPLES.flatMap((s) => [s.running, s.intended]),
		];
		for (const text of texts) expect(otherVendor(text)).toBeNull();
	});

	it('leaves Cisco lines that look alike alone', () => {
		const cisco = [
			'route-map OUT permit 10\nset community 65000:1\nset interface Null0\nset ip next-hop 192.0.2.1',
			'interface TwentyFiveGigE1/0/1\n ip address 192.0.2.1 255.255.255.0',
			'interface HundredGigE1/0/1\n ipv6 address 2001:db8::1/64',
			'access-list 101 permit ip any any\naccess-list 10 standard',
			'class-map match-any X\n match access-group name EDGE',
			'vrf definition RED\n address-family ipv4\n exit-address-family',
			'router static-looking\nip route 0.0.0.0 0.0.0.0 192.0.2.1',
			'interface GigabitEthernet1\n description set system host-name r1',
			'snmp-server location system {',
			'',
			'hello',
		];
		for (const text of cisco) expect(otherVendor(text), text).toBeNull();
	});

	it('does not read the text of a banner', () => {
		expect(otherVendor('banner motd ^C\nsysname is not a command here\n^C\nhostname r1')).toBeNull();
		expect(otherVendor('banner motd ^Cwelcome^C\nsysname SW1')).toMatchObject({ line: 2 });
		// A banner that never closes hides nothing.
		expect(otherVendor('banner motd ^Cwelcome\nsysname SW1')).toMatchObject({ line: 2 });
	});

	it('says which line gave it away, and nothing once a platform is chosen', () => {
		expect(refusal(JUNOS, 'auto')).toBe(
			'This looks like Juniper Junos, from line 1: “set system host-name r1”. Only Cisco IOS-XE and NX-OS are read here, so nothing was analyzed.',
		);
		expect(refusal(JUNOS, 'ios')).toBe('');
		expect(refusal(`set system ${'x'.repeat(200)}`, 'auto')).toContain('x…”');
	});

	it('is refused by every config tool', () => {
		const text = JUNOS;
		const platform = 'auto';
		expect(acl({ kind: 'analyze', text, platform }).kind).toBe('refused');
		expect(qos({ text, platform }).kind).toBe('refused');
		expect(policy({ text, platform, map: '', routes: [] }).kind).toBe('refused');
		expect(audit({ text, platform }).kind).toBe('refused');
		const cisco = 'hostname r1\n';
		expect(remediation({ running: text, intended: cisco, platform })).toMatchObject({ kind: 'refused', message: expect.stringMatching(/^The running configuration looks like Juniper Junos/) });
		expect(remediation({ running: cisco, intended: text, platform })).toMatchObject({ kind: 'refused', message: expect.stringMatching(/^The intended configuration looks like/) });
		expect(remediation({ running: text, intended: cisco, platform: 'ios' }).kind).toBe('done');
	});

	it('tells the visitor the way around it', () => {
		const result = acl({ kind: 'analyze', text: JUNOS, platform: 'auto' });
		const words = { timeout: '', failed: '' };
		expect(resultOf({ status: 'done', result, ms: 1 }, 'analyzed', words)).toMatch(new RegExp(`${CHOOSE_PLATFORM}$`));
	});
});
