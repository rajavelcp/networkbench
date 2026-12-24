import { describe, expect, it } from 'vitest';
import { SAMPLES as ACL } from '../src/lib/acl/examples';
import { AUDIT_SAMPLES } from '../src/lib/config/examples';
import { REMEDIATION_SAMPLES } from '../src/lib/config/remediate-examples';
import { handle as remediation } from '../src/lib/config/remediate-job';
import { audit } from '../src/lib/config/references';
import { parseConfig } from '../src/lib/acl/cisco';
import { detectedText, readPlatform } from '../src/lib/platform';
import { parsePolicy } from '../src/lib/policy/cisco';
import { POLICY_SAMPLES } from '../src/lib/policy/examples';
import { parseQos } from '../src/lib/qos/cisco';

const NEXUS = `ip access-list WEB
  10 permit tcp any 10.1.1.0/24 eq 443
interface Ethernet1/1
  no switchport
  ip address 10.1.1.1/24
  ip access-group WEB in`;

describe('platform detection', () => {
	it('reads one paste as one platform in every config tool', () => {
		const read = [parseConfig(NEXUS), audit(NEXUS), parsePolicy(NEXUS), parseQos(NEXUS)].map((r) => r.platform);
		expect(read).toEqual(['nxos', 'nxos', 'nxos', 'nxos']);
		const result = remediation({ running: NEXUS, intended: NEXUS.replace('443', '8443'), platform: 'auto' });
		expect(result.kind === 'done' && result.fix.platform).toBe('nxos');
	});

	it.each([
		['interface GigabitEthernet0/0/1\n ip address 10.1.1.1 255.255.255.0', 'ios'],
		['interface Vlan10\n ip address 10.1.1.1 255.255.255.0', 'ios'],
		['interface Ethernet0/1\n switchport mode access', 'ios'],
		['router ospf 1\n network 10.0.0.0 0.0.0.255 area 0', 'ios'],
		['interface Ethernet1/49\n  switchport mode trunk', 'nxos'],
		['vlan 10\n  vn-segment 10010', 'nxos'],
		['class-map type qos match-any VOICE\n  match dscp 46', 'nxos'],
		// A clear sign outweighs faint ones, however many lines carry them.
		['feature bgp\nip route 10.0.0.0 255.0.0.0 10.1.1.1\nip route 10.2.0.0 255.255.0.0 10.1.1.1', 'nxos'],
		['vrf definition red\ninterface Ethernet1/1\n vrf forwarding red', 'ios'],
	] as const)('is sure of %j', (text, platform) => {
		expect(readPlatform(text)).toEqual({ platform, sure: true });
	});

	it.each(['hello world\nthis is not a config', '', 'route-map X permit 10', 'ip prefix-list P seq 5 permit 10.0.0.0/8', 'interface Ethernet1/1\n ip address 10.1.1.1 255.255.255.0', 'feature bgp\naaa new-model', 'ip access-list logging'])(
		'is not sure of %j',
		(text) => {
			expect(readPlatform(text).sure).toBe(false);
		},
	);

	it('is sure of every sample whose platform it names', () => {
		for (const s of [...ACL, ...AUDIT_SAMPLES, ...POLICY_SAMPLES]) expect(readPlatform(s.config).sure, s.id).toBe(true);
		for (const s of REMEDIATION_SAMPLES) expect(readPlatform(`${s.running}\n${s.intended}`).sure, s.id).toBe(true);
	});

	it('claims the syntax only when it decided', () => {
		expect(detectedText('auto', 'ios', { sure: false })).toBe('No line here tells IOS-XE from NX-OS. Read as Cisco IOS-XE; choose the platform if it is not.');
		expect(detectedText('ios', 'ios', { sure: false })).toBe('');
	});

	it('asks for the platform before giving commands it cannot be sure of', () => {
		const pair = { running: 'route-map X permit 10', intended: 'route-map X permit 20' };
		expect(remediation({ ...pair, platform: 'auto' }).kind).toBe('choose');
		expect(remediation({ ...pair, platform: 'nxos' }).kind).toBe('done');
		expect(remediation({ running: pair.running, intended: pair.running, platform: 'auto' }).kind).toBe('done');
	});
});
