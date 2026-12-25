import { describe, expect, it } from 'vitest';
import { toolGroups } from '../src/data/tools';
import { foldText, matches, namesAdvisories, namesOtherVendor, nearest, score, searchFields, searchWords } from '../src/lib/tool-search';

// The same text the tools index searches through for each tool.
const tools = toolGroups.flatMap((group) =>
	group.tools.map((tool) => ({
		href: tool.href,
		text: foldText(`${tool.title} ${tool.short} ${tool.text} ${tool.keywords} ${group.title} ${tool.lookup ? `lookup ${tool.lookup}` : 'local offline private browser'}`),
	})),
);
const found = (query: string) => tools.filter((t) => matches(t.text, searchWords(query))).map((t) => t.href);

describe('tools index search', () => {
	it('cuts typed words to their stem, and keeps short ones whole', () => {
		expect(searchWords('VLANs ACLs subnetting routing prefixes addresses')).toEqual(['vlan', 'acl', 'subnet', 'rout', 'prefix', 'address']);
		expect(searchWords('dns ping status nx-os')).toEqual(['dns', 'ping', 'status', 'nxos']);
	});

	it('finds tools by plural, -ing, and with or without hyphens', () => {
		expect(found('acls')).toContain('/tools/acl-analyzer/');
		expect(found('subnetting')).toContain('/tools/subnet/');
		expect(found('vlans')).toContain('/tools/config-remediation/');
		expect(found('nxos')).toContain('/tools/capture/');
		expect(found('route map')).toContain('/tools/route-policy/');
		expect(found('routemap')).toContain('/tools/route-policy/');
	});

	it('matches the start of a word, never the middle of one', () => {
		// "ssl" is inside "access-list" once the hyphen goes, and "nat" inside "alternative".
		expect(found('ssl')).not.toContain('/tools/acl-analyzer/');
		expect(found('ssl')).not.toContain('/tools/route-policy/');
		expect(found('ssl')).toContain('/tools/cert-decoder/');
		expect(found('nat')).not.toContain('/tools/bgp-best-path/');
		expect(found('nat')).toContain('/tools/myip/');
		expect(found('subn')).toContain('/tools/subnet/');
		expect(found('crt.sh')).toEqual(['/tools/health/']);
		expect(found('nx os')).toContain('/tools/capture/');
	});

	it('finds the tools by what they produce', () => {
		expect(found('playbook')).toContain('/tools/config-remediation/');
		expect(found('playbook')).toContain('/tools/automation-playground/');
		expect(found('ansible')).toContain('/tools/config-remediation/');
		expect(found('ios_config')).toContain('/tools/config-remediation/');
		expect(found('ospf')).toContain('/tools/config-references/');
	});

	it('finds the tools that take both address families by either', () => {
		for (const href of ['/tools/acl-analyzer/', '/tools/route-policy/', '/tools/bgp-best-path/', '/tools/subnet/', '/tools/prefixes/', '/tools/capture/']) {
			expect(found('ipv4'), href).toContain(href);
			expect(found('ipv6'), href).toContain(href);
		}
	});

	it('knows a search for another vendor', () => {
		expect(namesOtherVendor('juniper')).toBe(true);
		expect(namesOtherVendor('Arista EOS acl')).toBe(true);
		expect(namesOtherVendor('asa')).toBe(true);
		expect(namesOtherVendor('nexus')).toBe(false);
		expect(namesOtherVendor('ease')).toBe(false);
	});

	it('knows a search for vendor CVEs, which are not a tool', () => {
		for (const query of ['cve', 'CVE-2026-1234', 'cisco advisories', 'psirt', 'vulnerability']) expect(namesAdvisories(query)).toBe(true);
		for (const query of ['cvd', 'advertised routes', 'receive', 'keyvault']) expect(namesAdvisories(query)).toBe(false);
	});

	it('ranks a tool named for the search first, so Enter opens what was meant', () => {
		const ranked = toolGroups.flatMap((group) => group.tools.map((tool) => ({ href: tool.href, fields: searchFields({ ...tool, group: group.title }).map(foldText) })));
		const best = (query: string) => {
			const words = searchWords(query);
			return ranked
				.map((t, i) => ({ href: t.href, s: score(t.fields, words), i }))
				.filter((t) => t.s !== null)
				.sort((a, b) => b.s! - a.s! || a.i - b.i)
				.map((t) => t.href);
		};
		// My IP queries Cloudflare DNS, and the ACL analyzer has "bgp" among its keywords.
		expect(best('dns')[0]).toBe('/tools/dns/');
		expect(best('bgp').slice(0, 2).sort()).toEqual(['/tools/bgp-best-path/', '/tools/route-policy/']);
		expect(best('ssl')[0]).toBe('/tools/cert-decoder/');
		expect(best('certificate')[0]).toBe('/tools/cert-decoder/');
		expect(best('subnet')[0]).toBe('/tools/subnet/');
		expect(best('email')[0]).toBe('/tools/headers/');
		expect(best('ping')).toEqual(['/tools/packet/']);
		// The same tools as the plain match, only in another order.
		for (const query of ['dns', 'bgp', 'ipv6', 'nxos', 'crt.sh']) expect([...best(query)].sort()).toEqual([...found(query)].sort());
	});

	it('offers the nearest tool for a slip of the keys, and none for a word it cannot place', () => {
		const all = toolGroups.flatMap((group) => group.tools.map((tool) => ({ href: tool.href, fields: searchFields({ ...tool, group: group.title }).map(foldText) })));
		const near = (query: string) => all[nearest(all.map((t) => t.fields), searchWords(query))]?.href;
		expect(near('subent')).toBe('/tools/subnet/');
		expect(near('subnt calculator')).toBe('/tools/subnet/');
		expect(near('wiregaurd')).toBe('/tools/mtu/');
		expect(near('certficate')).toBe('/tools/cert-decoder/');
		expect(near('ospg')).toBe('/tools/ospf/');
		for (const query of ['zebra', 'xyz', 'kubernetes', '']) expect(near(query), query).toBeUndefined();
	});

	it('finds the tools by the words people type for them', () => {
		expect(found('wildcard mask')).toContain('/tools/subnet/');
		expect(found('show run')).toEqual(expect.arrayContaining(['/tools/config-references/', '/tools/config-remediation/', '/tools/diff/']));
		expect(found('geoip')).toContain('/tools/myip/');
		expect(found('convert mac')).toContain('/tools/mac/');
	});
});
