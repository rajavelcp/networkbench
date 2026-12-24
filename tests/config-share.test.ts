import { describe, expect, it } from 'vitest';
import { findTool } from '../src/data/tools';
import { AUDIT_SAMPLES } from '../src/lib/config/examples';
import { CONFIG_TOOLS, readShared, toolsFor } from '../src/lib/config-share';

const ids = (text: string, here: Parameters<typeof toolsFor>[2] = 'config-references', platform: Parameters<typeof toolsFor>[1] = 'auto') =>
	toolsFor(text, platform, here).map((t) => t.id);

describe('Open this configuration in', () => {
	it('names the tools as the tools index does', () => {
		for (const tool of CONFIG_TOOLS) expect(findTool(`/tools/${tool.id}/`)?.title).toBe(tool.title);
	});

	it('offers the tools that have something to read, never the page itself', () => {
		expect(ids('hostname r1\ninterface Loopback0')).toEqual(['config-remediation']);
		expect(ids('ip access-list extended A\n permit ip any any')).toEqual(['acl-analyzer', 'config-remediation']);
		expect(ids('ip prefix-list A seq 5 permit 10.0.0.0/8\nroute-map X permit 10', 'acl-analyzer')).toEqual(['route-policy', 'config-references', 'config-remediation']);
		expect(ids('policy-map type qos P\n class C')).toEqual(['qos', 'config-remediation']);
		// A line that only uses a route-map or a policy has none to read.
		expect(ids('interface Gi1\n ip policy route-map X\n service-policy input P')).toEqual(['config-remediation']);
		expect(ids(AUDIT_SAMPLES[0].config)).toContain('acl-analyzer');
	});

	it('offers nothing for an empty box, stray words or another platform', () => {
		expect(ids('')).toEqual([]);
		expect(ids('hello there')).toEqual([]);
		const xr = 'hostname xr1\nrouter static\n';
		expect(ids(xr)).toEqual([]);
		expect(ids(xr, 'config-references', 'ios')).toEqual(['config-remediation']);
	});

	it('takes only a configuration from a message', () => {
		expect(readShared({ type: 'networkbench:config', text: 'hostname r1', platform: 'nxos' })).toEqual({ text: 'hostname r1', platform: 'nxos' });
		expect(readShared({ type: 'networkbench:config', text: 'hostname r1', platform: 'junos' })).toEqual({ text: 'hostname r1', platform: 'auto' });
		for (const data of [null, 'networkbench:config', { type: 'other', text: 'x' }, { type: 'networkbench:config', text: 5 }, { type: 'networkbench:config', text: '' }])
			expect(readShared(data)).toBeNull();
	});
});
