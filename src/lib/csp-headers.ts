// Each page's Content-Security-Policy as a response header, written into dist/_headers after the
// build (src/integrations/csp-headers.ts). The policy itself is built in src/lib/csp.ts and goes
// into each page's <meta> tag; this copies it from the built HTML, so the header and the tag
// never differ, and adds frame-ancestors, which browsers ignore in a <meta> tag.
//
// Cloudflare merges every _headers rule that matches a path, and two Content-Security-Policy
// headers are two policies, both enforced. So there is one rule per page, with its exact path,
// and no other rule may set the header for a page; only /_astro/ (the Web Workers) has its own.
//
// Cloudflare's limits for _headers: at most 100 rules, and 2,000 characters a line.

export const MAX_RULES = 100;
export const MAX_LINE = 2000;

// The address a built file is served at: "tools/dns/index.html" is "/tools/dns/". 404.html,
// served for unknown addresses, has no address of its own, so no rule (its <meta> tag still
// applies). Any other HTML file would be a page without a header, so it fails the build.
export function pagePath(file: string): string | undefined {
	const path = file.replaceAll('\\', '/');
	if (path === 'index.html') return '/';
	if (path.endsWith('/index.html')) return `/${path.slice(0, -'index.html'.length)}`;
	if (path === '404.html') return undefined;
	throw new Error(`${path} is not served as a folder's index.html, so it would get no Content-Security-Policy header`);
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', '#39': "'", '#x27': "'", lt: '<', gt: '>' };

// The policy in a built page's <meta http-equiv="Content-Security-Policy"> tag.
export function policyIn(html: string): string | undefined {
	for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
		if (!/http-equiv\s*=\s*["']?Content-Security-Policy["'\s>]/i.test(tag)) continue;
		const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
		if (!content) return undefined;
		return (content[1] ?? content[2]).replace(/&(amp|quot|#39|#x27|lt|gt);/g, (_, name: string) => ENTITIES[name]);
	}
	return undefined;
}

// The header's policy: the page's own, plus frame-ancestors.
export function headerPolicy(policy: string): string {
	if (/(^|;)\s*frame-ancestors\b/.test(policy)) throw new Error('The page policy already has frame-ancestors');
	return `${policy.replace(/;\s*$/, '')}; frame-ancestors 'none'`;
}

// The rules in a _headers file: each path pattern with the names of the headers it sets.
export function headerRules(text: string): Map<string, string[]> {
	const rules = new Map<string, string[]>();
	let current: string[] | undefined;
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim() || line.trim().startsWith('#')) continue;
		if (!/^\s/.test(line)) rules.set(line.trim(), (current = []));
		else current?.push(line.trim().split(':')[0].trim().toLowerCase());
	}
	return rules;
}

export interface Page {
	path: string;
	policy: string;
}

// The _headers file with a rule for each page added at its end. Throws when the result would
// break the promise or Cloudflare's limits, so the build fails instead.
export function withPageRules(existing: string, pages: readonly Page[]): string {
	const rules = headerRules(existing);
	for (const [pattern, names] of rules)
		if (names.includes('content-security-policy') && !pattern.startsWith('/_astro/'))
			throw new Error(`public/_headers sets Content-Security-Policy for ${pattern}; page policies come from the pages`);
	const seen = new Set<string>();
	const lines: string[] = ['', '# Each page\'s Content-Security-Policy, copied from its <meta> tag by the build', '# (src/lib/csp-headers.ts), with frame-ancestors added.'];
	for (const page of [...pages].sort((a, b) => a.path.localeCompare(b.path))) {
		if (seen.has(page.path) || rules.has(page.path)) throw new Error(`Two rules for ${page.path}`);
		seen.add(page.path);
		const header = `  Content-Security-Policy: ${headerPolicy(page.policy)}`;
		if (page.path.length > MAX_LINE || header.length > MAX_LINE) throw new Error(`The rule for ${page.path} is longer than ${MAX_LINE} characters`);
		lines.push(page.path, header);
	}
	if (rules.size + pages.length > MAX_RULES) throw new Error(`_headers would have ${rules.size + pages.length} rules; Cloudflare reads at most ${MAX_RULES}`);
	return `${existing.replace(/\s*$/, '')}\n${lines.join('\n')}\n`;
}
