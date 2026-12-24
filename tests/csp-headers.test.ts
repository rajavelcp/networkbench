import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTACT_CSP, cspFor } from '../src/lib/csp';
import { headerPolicy, headerRules, MAX_RULES, pagePath, policyIn, withPageRules } from '../src/lib/csp-headers';

const page = (policy: string, extra = '') =>
	`<!doctype html><html><head><meta charset="utf-8">${extra}<meta http-equiv="Content-Security-Policy" content="${policy}"><title>x</title></head></html>`;

describe('page paths', () => {
	it('serve index.html files at their folder', () => {
		expect(pagePath('index.html')).toBe('/');
		expect(pagePath('tools/dns/index.html')).toBe('/tools/dns/');
		expect(pagePath('tools\\dns\\index.html')).toBe('/tools/dns/');
		expect(pagePath('contact/sent/index.html')).toBe('/contact/sent/');
	});

	it('give the 404 page no rule', () => {
		expect(pagePath('404.html')).toBeUndefined();
	});

	it('refuse any other HTML file, which would get no header', () => {
		expect(() => pagePath('tools/dns.html')).toThrow(/no Content-Security-Policy header/);
		expect(() => pagePath('tools/404.html')).toThrow();
	});
});

describe('reading the policy from a page', () => {
	it('finds the meta tag among others', () => {
		expect(policyIn(page(cspFor(), '<meta name="description" content="A tool">'))).toBe(cspFor());
	});

	it('decodes the escapes an HTML writer may use', () => {
		expect(policyIn(page("default-src &#39;self&#39;; img-src &amp;"))).toBe("default-src 'self'; img-src &");
	});

	it('finds nothing in a page without one', () => {
		expect(policyIn('<html><head><meta name="description" content="Content-Security-Policy"></head></html>')).toBeUndefined();
	});
});

describe('the header policy', () => {
	it('is the page policy with frame-ancestors added', () => {
		expect(headerPolicy(CONTACT_CSP)).toBe(`${CONTACT_CSP}; frame-ancestors 'none'`);
		expect(headerPolicy("default-src 'self';")).toBe("default-src 'self'; frame-ancestors 'none'");
	});

	it('refuses a page policy that sets frame-ancestors itself', () => {
		expect(() => headerPolicy("default-src 'self'; frame-ancestors 'self'")).toThrow();
	});
});

describe('the _headers file', () => {
	const existing = readFileSync('public/_headers', 'utf8');
	const pages = [
		{ path: '/tools/dns/', policy: cspFor(['https://dns.google']) },
		{ path: '/', policy: cspFor() },
	];

	it('keeps the existing rules and adds one per page, in path order', () => {
		const text = withPageRules(existing, pages);
		expect(text.startsWith(existing.trimEnd())).toBe(true);
		const rules = headerRules(text);
		expect(rules.get('/')).toEqual(['content-security-policy']);
		expect(rules.get('/tools/dns/')).toEqual(['content-security-policy']);
		expect(text.indexOf('\n/\n')).toBeLessThan(text.indexOf('\n/tools/dns/\n'));
		expect(text).toContain(`/tools/dns/\n  Content-Security-Policy: ${cspFor(['https://dns.google'])}; frame-ancestors 'none'\n`);
	});

	// Cloudflare merges every matching rule, and two policies are both enforced: a policy on /*
	// would block the lookup tools' services.
	it('refuses a page policy in public/_headers', () => {
		expect(() => withPageRules(`/*\n  Content-Security-Policy: default-src 'none'\n`, pages)).toThrow(/\/\*/);
		expect(() => withPageRules(`/tools/*\n  Content-Security-Policy: default-src 'none'\n`, pages)).toThrow();
		expect(() => withPageRules(`/_astro/workers/*\n  Content-Security-Policy: default-src 'none'\n`, pages)).not.toThrow();
	});

	it('has no page policy in public/_headers today', () => {
		for (const [pattern, names] of headerRules(existing))
			if (names.includes('content-security-policy')) expect(pattern.startsWith('/_astro/'), pattern).toBe(true);
	});

	it('refuses two rules for one page', () => {
		expect(() => withPageRules(existing, [...pages, pages[0]])).toThrow(/Two rules/);
	});

	it('stays within Cloudflare’s limits', () => {
		const many = Array.from({ length: MAX_RULES }, (_, i) => ({ path: `/p${i}/`, policy: cspFor() }));
		expect(() => withPageRules(existing, many)).toThrow(/at most/);
		expect(() => withPageRules(existing, [{ path: '/', policy: cspFor(['https://a.example'.padEnd(2000, 'x')]) }])).toThrow(/longer/);
	});
});
