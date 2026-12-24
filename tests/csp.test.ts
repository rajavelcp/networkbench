import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOCAL_ONLY_CSP, toolCsp, toolGroups } from '../src/data/tools';
import { CONTACT_CSP, CVE_FEED_CSP, allows, cspFor } from '../src/lib/csp';
import { CVE_FEED_URL } from '../src/lib/cve-feed';

const tools = toolGroups.flatMap((group) => group.tools);
const connectOf = (tool: (typeof tools)[number]): readonly string[] => tool.connect ?? [];
const directive = (csp: string, name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `));

// A tool page's script with the modules it is made of: its parts in src/ui, and the RIPEstat client.
function scriptOf(href: string): string {
	const page = `src/pages${href.replace(/\/$/, '')}.astro`;
	const read = new Set<string>();
	const withParts = (path: string, code: string): string => {
		const parts = [...code.matchAll(/from '(\.{1,2}\/[^']+)'/g)].map((m) => `${join(dirname(path), m[1])}.ts`);
		const own = parts.filter((p) => (p.startsWith('src/ui/') || p === 'src/lib/ripestat.ts') && !read.has(p));
		for (const part of own) read.add(part);
		return [code, ...own.map((part) => withParts(part, readFileSync(part, 'utf8')))].join('\n');
	};
	return withParts(page, readFileSync(page, 'utf8').split('<script>')[1] ?? '');
}

describe('security policy', () => {
	it('lets a page with no connect hosts reach only this site', () => {
		expect(LOCAL_ONLY_CSP).toBe(cspFor([]));
		expect(directive(LOCAL_ONLY_CSP, 'connect-src')).toBe("connect-src 'self'");
		expect(directive(LOCAL_ONLY_CSP, 'form-action')).toBe("form-action 'none'");
	});

	it('changes only connect-src for a tool that queries outside services', () => {
		const csp = cspFor(['https://crt.sh']);
		expect(directive(csp, 'connect-src')).toBe("connect-src 'self' https://crt.sh");
		const others = (policy: string) => policy.split('; ').filter((d) => !d.startsWith('connect-src'));
		expect(others(csp)).toEqual(others(LOCAL_ONLY_CSP));
	});

	it('lets the contact page reach Web3Forms and nothing else', () => {
		expect(directive(CONTACT_CSP, 'connect-src')).toBe("connect-src 'self' https://api.web3forms.com");
		// 'self' as Web3Forms redirects the no-JavaScript form back to /contact/sent/.
		expect(directive(CONTACT_CSP, 'form-action')).toBe("form-action 'self' https://api.web3forms.com");
		const others = (policy: string) => policy.split('; ').filter((d) => !/^(connect-src|form-action) /.test(d));
		expect(others(CONTACT_CSP)).toEqual(others(LOCAL_ONLY_CSP));
	});

	it('lets the pages with the vendor CVEs fetch that file and nothing else', () => {
		expect(directive(CVE_FEED_CSP, 'connect-src')).toBe("connect-src 'self' https://data.networkbench.net");
		expect(allows(['https://data.networkbench.net'], CVE_FEED_URL)).toBe(true);
		const others = (policy: string) => policy.split('; ').filter((d) => !d.startsWith('connect-src'));
		expect(others(CVE_FEED_CSP)).toEqual(others(LOCAL_ONLY_CSP));
	});

	it('matches hosts as the browser does', () => {
		expect(allows(['https://crt.sh'], 'https://crt.sh/?q=example.com')).toBe(true);
		expect(allows(['https://crt.sh'], 'https://www.crt.sh/')).toBe(false);
		expect(allows(['https://crt.sh'], 'http://crt.sh/')).toBe(false);
		expect(allows(['https://crt.sh'], 'https://crt.sh:8443/')).toBe(false);
		expect(allows(['https://*.rdap.apnic.net'], 'https://jpnic.rdap.apnic.net/autnum/2497')).toBe(true);
		expect(allows(['https://*.rdap.apnic.net'], 'https://rdap.apnic.net/ip/1.1.1.1')).toBe(false);
		expect(allows(['https://*.rdap.apnic.net'], 'https://evil-rdap.apnic.net/')).toBe(false);
		expect(allows(['https:'], 'https://rdap.nic.example/domain/x')).toBe(true);
		expect(allows(['https:'], 'http://rdap.nic.example/domain/x')).toBe(false);
		expect(() => allows(['example.com'], 'https://example.com/')).toThrow();
	});
});

describe('tool pages', () => {
	it('list connect hosts exactly when they have a lookup', () => {
		for (const tool of tools) expect(connectOf(tool).length > 0, tool.href).toBe(Boolean(tool.lookup));
	});

	it('give local tools the local-only policy', () => {
		for (const tool of tools) if (!tool.lookup) expect(toolCsp(tool), tool.href).toBe(LOCAL_ONLY_CSP);
	});

	it('use only connect sources the matcher understands', () => {
		for (const tool of tools) expect(() => allows(connectOf(tool), 'https://example.com/'), tool.href).not.toThrow();
	});

	// Every https host a lookup page's script names is allowed, except in links people follow.
	it('allow every host their scripts query', () => {
		for (const tool of tools.filter((t) => t.lookup)) {
			const script = scriptOf(tool.href);
			const urls = script
				.split('\n')
				.filter((line) => !/link\(|href/.test(line))
				.flatMap((line) => line.match(/https:\/\/[a-z0-9.-]+/g) ?? []);
			if (/\bdnsQuery\b/.test(script)) urls.push('https://cloudflare-dns.com', 'https://dns.google');
			if (/\b(bootstrap|ipServer|asnServer)\b/.test(script)) urls.push('https://data.iana.org');
			expect(urls.length, tool.href).toBeGreaterThan(0);
			for (const url of urls) expect(allows(connectOf(tool), url), `${tool.href} ${url}`).toBe(true);
		}
	});
});
