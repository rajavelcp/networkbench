// /api/dns?name=…&type=…&resolver=cloudflare|google
//
// A fallback for the DNS tools. They query Cloudflare or Google over DNS-over-HTTPS straight from
// the browser, but some corporate proxies block DoH, so the tools retry through this endpoint on
// the site's own domain. It only relays JSON DoH queries for the record types the tools use.

const UPSTREAM = {
	cloudflare: 'https://cloudflare-dns.com/dns-query',
	google: 'https://dns.google/resolve',
} as const;

const TYPES = new Set(['A', 'NS', 'CNAME', 'SOA', 'PTR', 'MX', 'TXT', 'AAAA', 'SRV', 'DS', 'DNSKEY', 'HTTPS', 'CAA']);

// Hostnames, plus the underscore labels used by _dmarc, _domainkey and SRV names.
const NAME = /^(?=.{1,253}\.?$)([a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.?$/i;

const json = (body: unknown, status: number, maxAge = 0) =>
	new Response(JSON.stringify(body), {
		status,
		headers: {
			'content-type': 'application/dns-json',
			'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
			'x-content-type-options': 'nosniff',
		},
	});

export async function handleDns(request: Request): Promise<Response> {
	if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
	const params = new URL(request.url).searchParams;
	const name = params.get('name') ?? '';
	const type = (params.get('type') ?? '').toUpperCase();
	const resolver = params.get('resolver') === 'google' ? 'google' : 'cloudflare';
	if (!NAME.test(name) || !TYPES.has(type)) return json({ error: 'Expected a DNS name and a supported record type.' }, 400);

	const upstream = await fetch(`${UPSTREAM[resolver]}?name=${encodeURIComponent(name)}&type=${type}`, {
		headers: { accept: 'application/dns-json' },
		signal: AbortSignal.timeout(8000),
	}).catch(() => null);
	if (!upstream?.ok) return json({ error: `The ${resolver} resolver did not answer.` }, 502);

	// A resolver behind a proxy or an outage page may answer 200 with HTML, or with JSON that is
	// not a DNS answer: report it like no answer, rather than failing with a bare 500.
	const reply = (await upstream.json().catch(() => null)) as { Answer?: { TTL?: unknown }[] } | null;
	if (typeof reply !== 'object' || reply === null || Array.isArray(reply))
		return json({ error: `The ${resolver} resolver sent an answer that is not DNS JSON.` }, 502);

	// Cache for the shortest TTL in the answer, between 30 seconds and 5 minutes.
	const ttls = Array.isArray(reply.Answer) ? reply.Answer.map((a) => a?.TTL).filter((t): t is number => Number.isFinite(t)) : [];
	const shortest = ttls.length ? Math.min(...ttls) : 60;
	return json(reply, 200, Math.min(300, Math.max(30, shortest)));
}
