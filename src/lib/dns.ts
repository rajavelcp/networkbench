// DNS over HTTPS through Cloudflare or Google's JSON API, and SPF parsing, shared by the DNS
// lookup and the domain health check.

import { ServiceError, describeFailure, fetchJson } from './service';

export const TYPES: Record<string, number> = {
	A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, DS: 43, DNSKEY: 48, HTTPS: 65, CAA: 257,
};

export interface Answer {
	name: string;
	type: number;
	TTL: number;
	data: string;
}

export interface Reply {
	Status: number;
	AD: boolean;
	Answer?: Answer[];
}

// 'auto' (the health check) tries Cloudflare, then Google. Either way, if the browser cannot
// reach the resolver, as behind proxies that block DNS-over-HTTPS, the query goes through this
// site's /api/dns relay (worker/dns.ts) to the same resolver instead.
export type Resolver = 'cloudflare' | 'google' | 'auto';

// The health check fires dozens of queries at once, so keep a few in flight at a time.
const MAX_IN_FLIGHT = 6;
let inFlight = 0;
const waiting: (() => void)[] = [];

// A query that finishes hands its place straight to the next one waiting, so a new query cannot
// take it in the moment before the waiting one resumes.
async function limited<T>(task: () => Promise<T>): Promise<T> {
	if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>((resolve) => waiting.push(resolve));
	else inFlight++;
	try {
		return await task();
	} finally {
		const next = waiting.shift();
		if (next) next();
		else inFlight--;
	}
}


type Upstream = 'cloudflare' | 'google';
const BASE: Record<Upstream, string> = { cloudflare: 'https://cloudflare-dns.com/dns-query', google: 'https://dns.google/resolve' };
const NAMES: Record<Upstream, string> = { cloudflare: 'Cloudflare', google: 'Google' };

interface Route {
	resolver: Upstream;
	relay: boolean;
}

// Once a direct query has failed and the relay has worked, go straight to the relay.
let directBlocked = false;

function routes(resolver: Resolver): Route[] {
	const direct: Route[] = resolver === 'auto' ? [{ resolver: 'cloudflare', relay: false }, { resolver: 'google', relay: false }] : [{ resolver, relay: false }];
	const relay: Route = { resolver: resolver === 'auto' ? 'cloudflare' : resolver, relay: true };
	return directBlocked ? [relay, ...direct] : [...direct, relay];
}

const urlOf = ({ resolver, relay }: Route, name: string, type: string) =>
	relay
		? `/api/dns?name=${encodeURIComponent(name)}&type=${type}&resolver=${resolver}`
		: `${BASE[resolver]}?name=${encodeURIComponent(name)}&type=${type}`;

const describe = ({ resolver, relay }: Route, error: unknown) =>
	`${NAMES[resolver]}${relay ? ' through this site' : ''} ${error instanceof ServiceError && error.kind === 'http' ? `answered HTTP ${error.status}` : 'did not answer'}`;

export async function dnsQuery(name: string, type: string, resolver: Resolver = 'cloudflare'): Promise<Reply> {
	return limited(async () => {
		const failures: string[] = [];
		let first: unknown;
		let directFailed = false;
		for (const route of routes(resolver)) {
			try {
				const reply = await fetchJson<Reply>(`${NAMES[route.resolver]} DNS`, urlOf(route, name, type), 10000, { headers: { accept: 'application/dns-json' } });
				if (route.relay && directFailed) directBlocked = true;
				return reply;
			} catch (error) {
				// The direct query's failure is the one worth telling: the relay is the way around it.
				if (!route.relay && !directFailed) first = error;
				if (!route.relay) directFailed = true;
				failures.push(describe(route, error));
			}
		}
		throw new Error(`No resolver answered: ${failures.join('; ')}`, { cause: first });
	});
}

// Why a lookup failed, for a note under it: what the resolver did, and that the way around it, this
// site's relay, was tried too.
export function describeDnsFailure(error: unknown): string {
	const cause = error instanceof Error ? error.cause : undefined;
	if (!(cause instanceof ServiceError)) return describeFailure(error);
	return `${describeFailure(cause)} Asking it through this site did not work either.`;
}

// What is wrong with a name typed for a lookup, or ''. Underscores are fine (_dmarc, _sip._tcp), and
// so are letters outside ASCII and a leading * for a wildcard.
export function nameFault(name: string): string {
	if (/\s/.test(name)) return 'A DNS name cannot hold a space. Enter one name, such as example.com.';
	const odd = name.match(/[^\p{L}\p{M}\p{N}._*-]/u);
	if (odd) return `A DNS name cannot hold “${odd[0]}”. Enter a name such as example.com, or an IP address.`;
	const labels = name.split('.');
	if (labels.some((label) => !label)) return 'A part of the name between two dots is empty.';
	if (labels.some((label) => label.length > 63)) return 'Each part of a DNS name can have at most 63 characters.';
	if (name.length > 253) return 'A DNS name can have at most 253 characters.';
	return '';
}

// The answers of one type, without the CNAME chain a resolver adds; trailing dots removed.
export const answersOf = (reply: Reply, type: string) =>
	(reply.Answer ?? []).filter((a) => a.type === TYPES[type]).map((a) => (type === 'TXT' ? txt(a.data) : a.data.replace(/\.$/, '')));

// TXT data arrives as one or more quoted strings; a long record is split into several.
export const txt = (data: string) => {
	const parts = data.match(/"((?:[^"\\]|\\.)*)"/g);
	return parts ? parts.map((p) => p.slice(1, -1).replace(/\\(.)/g, '$1')).join('') : data;
};

// SPF terms explained, with the DNS lookups each one costs (the limit is 10, RFC 7208).
const QUALIFIER: Record<string, string> = { '+': 'Allow', '-': 'Fail', '~': 'Soft fail', '?': 'Neutral for' };

export function explainSpf(term: string): { text: string; lookups: number; target?: string } {
	const qualifier = '+-~?'.includes(term[0]) ? term[0] : '+';
	const body = term.replace(/^[+\-~?]/, '');
	const [, mechanism, value] = body.match(/^([a-z0-9]+)(?:[:=](.*))?/i) ?? [, body, ''];
	const verb = QUALIFIER[qualifier];
	const own = (v?: string) => v || 'this domain';
	switch (mechanism?.toLowerCase()) {
		case 'all':
			return qualifier === '+'
				? { text: 'Allow every server on the internet. Almost always a mistake.', lookups: 0 }
				: { text: `${verb} everything not matched above.`, lookups: 0 };
		case 'include':
			return { text: `${verb} servers allowed by ${value}’s SPF record.`, lookups: 1, target: value };
		case 'a':
			return { text: `${verb} the A and AAAA addresses of ${own(value)}.`, lookups: 1 };
		case 'mx':
			return { text: `${verb} the mail servers (MX) of ${own(value)}.`, lookups: 1 };
		case 'ip4':
		case 'ip6':
			return { text: `${verb} ${value}.`, lookups: 0 };
		case 'exists':
			return { text: `${verb} senders if ${value} resolves.`, lookups: 1 };
		case 'ptr':
			return { text: `${verb} senders whose reverse DNS matches. Deprecated and slow; avoid.`, lookups: 1 };
		case 'redirect':
			return { text: `If nothing above matched, use ${value}’s SPF policy instead.`, lookups: 1, target: value };
		case 'exp':
			return { text: `Explanation for rejected mail comes from ${value}.`, lookups: 0 };
		default:
			return { text: 'Unknown term.', lookups: 0 };
	}
}

// A resolver to use, or a query function in its place (the health check's tests pass one).
export type Query = (name: string, type: string) => Promise<Reply>;

const spfIn = (reply: Reply) => answersOf(reply, 'TXT').filter((t) => /^v=spf1(\s|$)/i.test(t));

export async function getSpf(domain: string, resolver: Resolver | Query = 'cloudflare') {
	const reply = typeof resolver === 'function' ? await resolver(domain, 'TXT') : await dnsQuery(domain, 'TXT', resolver);
	return spfIn(reply);
}

// No answer is not an empty answer: only NOERROR (0) and NXDOMAIN (3) say that a record is not there.
export const unanswered = (reply: Reply) => reply.Status !== 0 && reply.Status !== 3;

// Lookups inside an include or redirect target, followed down to 10 levels. Throws when a record on the
// way could not be looked up, as its lookups would then be missing from the count.
export async function nestedLookups(domain: string, seen: Set<string>, resolver: Resolver | Query = 'cloudflare', depth = 0): Promise<number> {
	if (depth > 10 || seen.has(domain) || domain.includes('%')) return 0;
	seen.add(domain);
	const reply = typeof resolver === 'function' ? await resolver(domain, 'TXT') : await dnsQuery(domain, 'TXT', resolver);
	if (unanswered(reply)) throw new Error(`The TXT query for ${domain} was not answered`);
	const [record] = spfIn(reply);
	if (!record) return 0;
	let count = 0;
	for (const term of record.split(/\s+/).slice(1)) {
		const { lookups, target } = explainSpf(term);
		count += lookups;
		if (target) count += await nestedLookups(target, seen, resolver, depth + 1);
	}
	return count;
}

// What each DMARC tag says, by its value.
const DMARC: Record<string, (v: string) => string> = {
	v: () => 'DMARC version.',
	p: (v) =>
		({ none: 'Monitor only: failing mail is delivered as normal.', quarantine: 'Treat failing mail as suspicious, usually the spam folder.', reject: 'Reject failing mail.' })[v.toLowerCase()] ?? 'Unknown policy.',
	sp: (v) => `Policy for subdomains: ${v}.`,
	np: (v) => `Policy for subdomains that do not exist: ${v}.`,
	pct: (v) => `Apply the policy to ${v}% of failing mail.`,
	rua: (v) => `Daily aggregate reports go to ${v.replace(/mailto:/gi, '')}.`,
	ruf: (v) => `Per-message failure reports go to ${v.replace(/mailto:/gi, '')}.`,
	adkim: (v) => (v.toLowerCase() === 's' ? 'DKIM must match the exact From domain.' : 'DKIM may match a subdomain of the From domain.'),
	aspf: (v) => (v.toLowerCase() === 's' ? 'SPF must match the exact From domain.' : 'SPF may match a subdomain of the From domain.'),
	fo: () => 'When to send failure reports.',
	ri: (v) => `Aggregate report interval: ${v} seconds.`,
};

// The tags of a DMARC record in the order written, each with its meaning ('' for one not known
// here), and what is weak in the policy.
export function explainDmarc(record: string) {
	const tags = record
		.split(';')
		.map((t) => t.trim())
		.filter(Boolean)
		.map((t) => {
			const [tag, value = ''] = t.split('=').map((s) => s.trim());
			return { tag, value, text: DMARC[tag.toLowerCase()]?.(value) ?? '' };
		});
	const valueOf = (name: string) => tags.find(({ tag }) => tag.toLowerCase() === name)?.value;
	const warnings: string[] = [];
	if (valueOf('p')?.toLowerCase() === 'none') warnings.push('The policy is “none”: reports only, no protection yet.');
	if (valueOf('rua') === undefined) warnings.push('No rua address, so nobody receives the aggregate reports.');
	return { tags, warnings };
}

// An SPF record's terms with their meaning and the DNS lookups each costs, those inside an include
// or redirect counted in, and the total. `uncounted` names the targets whose lookups could not be
// counted, which makes the total a minimum.
export async function explainSpfRecord(record: string, domain: string, resolver: Resolver | Query = 'cloudflare') {
	const uncounted: string[] = [];
	const terms = await Promise.all(
		record
			.split(/\s+/)
			.slice(1)
			.filter(Boolean)
			.map(async (term) => {
				const { text, lookups, target } = explainSpf(term);
				const nested = target
					? await nestedLookups(target, new Set([domain]), resolver).catch(() => {
							uncounted.push(target);
							return 0;
						})
					: 0;
				return { term, text, lookups: lookups && lookups + nested };
			}),
	);
	return {
		terms,
		total: terms.reduce((sum, t) => sum + t.lookups, 0),
		uncounted,
		// Whether it says what happens to mail that nothing matched.
		ends: /[~-]all\b/i.test(record) || /redirect=/i.test(record),
	};
}
