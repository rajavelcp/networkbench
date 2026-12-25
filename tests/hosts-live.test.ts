// The weekly host check (.github/workflows/check-hosts.yml), run with `npm run test:live`. It
// asks each outside service the tools use a real question and fails if the answer comes from,
// or redirects to, a host the tool's page does not allow (`connect` in src/data/tools.ts), or if
// IANA's registry lists name a server the IP WHOIS page cannot reach. A failed scheduled run
// emails the repository owner. It also checks that the live security.txt is being renewed. Skipped by `npm test`, as it needs the network.

import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { describe, expect, it } from 'vitest';
import { findTool } from '../src/data/tools';
import { allows } from '../src/lib/csp';
import { CVE_FEED_URL, readFeed } from '../src/lib/cve-feed';
import { parseAddress } from '../src/lib/ip';
import { UNLISTED_DOMAIN_RDAP, asnServer, bootstrap, ipServer } from '../src/lib/rdap';
import { MIN_DAYS_LEFT, SECURITY_TXT_URL, daysLeft } from '../src/lib/security-txt';

// Node gives each address of a host a quarter of a second to connect, and then gives up on it. From
// GitHub's machines AFRINIC, in Africa, takes longer, so it looked down when it was not.
setDefaultAutoSelectFamilyAttemptTimeout(10_000);

const connectOf = (href: string): readonly string[] => {
	const tool = findTool(href);
	if (!tool?.connect) throw new Error(`${href} has no connect hosts`);
	return tool.connect;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Thrown for a service that keeps answering that it is busy (429, or 502 to 504): it has not moved.
class BusyError extends Error {}

// Fetches a URL as the page would, following redirects one at a time so that every host on the
// way is checked against the page's list. Busy or failing services are retried a few times.
async function follow(href: string, url: string, init: RequestInit = {}, timeout = 20000): Promise<number> {
	const connect = connectOf(href);
	let last = '';
	let busy = false;
	for (let attempt = 1; attempt <= 3; attempt++) {
		if (attempt > 1) await sleep(5000 * attempt);
		let target = url;
		busy = false;
		try {
			for (let hop = 0; hop < 10; hop++) {
				expect(allows(connect, target), `${href} may not reach ${target}`).toBe(true);
				const response = await fetch(target, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
				const location = response.headers.get('location');
				if (response.status >= 300 && response.status < 400 && location) {
					target = new URL(location, target).href;
					continue;
				}
				if (response.status >= 500 || response.status === 429) {
					last = `${target} answered HTTP ${response.status}`;
					busy = [429, 502, 503, 504].includes(response.status);
					break;
				}
				return response.status;
			}
		} catch (error) {
			if (error instanceof Error && error.name === 'AssertionError') throw error;
			// Name the host that did not answer, which after a redirect is not the one first asked.
			last = `${target}: ${error instanceof Error ? error.message : error}`;
		}
	}
	throw new (busy ? BusyError : Error)(`No answer after three tries: ${last}`);
}

const DNS_JSON = { headers: { accept: 'application/dns-json' } };
const RDAP_JSON = { headers: { accept: 'application/rdap+json' } };

describe.runIf(import.meta.env.MODE === 'live')('outside services', { timeout: 120000 }, () => {
	describe('IP WHOIS registries', () => {
		const href = '/tools/ip-whois/';

		it.each(['ipv4', 'ipv6', 'asn'] as const)("allows every server in IANA's %s list", async (registry) => {
			for (const [, url] of await bootstrap(registry)) {
				expect(allows(connectOf(href), url), `IANA now lists ${url} for ${registry}; add it to REGIONAL_REGISTRIES`).toBe(true);
			}
		});

		// One address or AS number from each registry and from the national registries that some
		// of them redirect to. The comment names where each answer comes from today.
		it.each([
			'8.8.8.8', // ARIN
			'193.0.6.139', // RIPE
			'2001:67c:2e8::1', // RIPE
			'202.12.27.33', // APNIC
			'211.233.0.1', // APNIC to KRNIC
			'203.66.0.1', // APNIC to TWNIC
			'202.152.0.1', // APNIC to IDNIC
			'200.33.0.1', // LACNIC
			'200.160.2.3', // LACNIC to registro.br
			'2001:12ff::1', // LACNIC to registro.br
			'196.216.2.1', // AFRINIC
		])('reaches the registry for %s', async (text) => {
			const address = parseAddress(text)!;
			const server = await ipServer(address.value, address.family);
			expect(server, `no registry for ${text}`).not.toBeNull();
			expect(await follow(href, `${server}ip/${text}`, RDAP_JSON)).toBe(200);
		});

		it.each([
			3356, // ARIN
			3333, // RIPE
			4608, // APNIC
			2497, // APNIC to JPNIC
			28000, // LACNIC
			22548, // LACNIC to registro.br
			33764, // AFRINIC
		])('reaches the registry for AS%i', async (asn) => {
			const server = await asnServer(asn);
			expect(server, `no registry for AS${asn}`).not.toBeNull();
			expect(await follow(href, `${server}autnum/${asn}`, RDAP_JSON)).toBe(200);
		});

		it('reaches RIPEstat', async () => {
			expect(await follow(href, 'https://stat.ripe.net/data/prefix-overview/data.json?resource=193.0.0.0/21&sourceapp=networkbench')).toBe(200);
		});
	});

	// Registries that run RDAP without listing it at IANA (UNLISTED_DOMAIN_RDAP). Each must still
	// answer for a domain it holds, and let a browser read the answer.
	describe('unlisted domain registries', () => {
		const SAMPLES: Record<string, string> = { me: 'nic.me', io: 'nic.io', ch: 'switch.ch', li: 'nic.li' };

		it('has a sample domain for each', () => {
			expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(UNLISTED_DOMAIN_RDAP).sort());
		});

		it.each(Object.entries(UNLISTED_DOMAIN_RDAP))('.%s answers at %s', async (tld, base) => {
			const url = `${base}domain/${SAMPLES[tld]}`;
			expect(await follow('/tools/whois/', url, RDAP_JSON)).toBe(200);
			const response = await fetch(url, { headers: { ...RDAP_JSON.headers, origin: 'https://networkbench.net' }, signal: AbortSignal.timeout(20000) });
			expect(response.headers.get('access-control-allow-origin'), `${base} no longer allows browsers to read it`).toMatch(/^(\*|https:\/\/rajavel\.dev)$/);
		});
	});

	describe('fixed services', () => {
		it.each([
			['/tools/myip/', 'https://api.ipify.org', {}],
			['/tools/myip/', 'https://ipv4.icanhazip.com', {}],
			['/tools/myip/', 'https://stat.ripe.net/data/network-info/data.json?resource=193.0.6.139&sourceapp=networkbench', {}],
			['/tools/myip/', 'https://cloudflare-dns.com/dns-query?name=139.6.0.193.in-addr.arpa&type=PTR', DNS_JSON],
			['/tools/dns/', 'https://cloudflare-dns.com/dns-query?name=example.com&type=A', DNS_JSON],
			['/tools/dns/', 'https://dns.google/resolve?name=example.com&type=A', DNS_JSON],
		] as const)('%s reaches %s', async (href, url, init) => {
			expect(await follow(href, url, init)).toBe(200);
		});

		// crt.sh is slow, so it gets longer. It is also often too busy for hours, which the page tells
		// the visitor and nobody here can fix, so that skips the check instead of failing it.
		it('/tools/health/ reaches crt.sh', { timeout: 300000 }, async (context) => {
			try {
				expect(await follow('/tools/health/', 'https://crt.sh/?q=%25.example.com&exclude=expired&deduplicate=Y&output=json', {}, 90000)).toBe(200);
			} catch (error) {
				if (!(error instanceof BusyError)) throw error;
				context.skip(error.message);
			}
		});

		// GitHub's runners have no IPv6, so these are checked only where IPv6 works.
		it.for(['https://api6.ipify.org', 'https://ipv6.icanhazip.com'])('/tools/myip/ reaches %s over IPv6', async (url, context) => {
			try {
				await fetch(url, { signal: AbortSignal.timeout(5000) });
			} catch {
				context.skip('no IPv6 here');
			}
			expect(await follow('/tools/myip/', url)).toBe(200);
		});
	});

	// The file behind the line under the intro and /advisories/, which Lantern writes every 15
	// minutes. Without the Origin header the bucket sends no CORS headers. Cloudflare's Bot fight mode
	// asks GitHub's machines to prove they are a browser, which a script cannot, so there this is
	// skipped: only a run from another machine checks the file. The pages never show an old one.
	it('the network vendor CVEs are current, and a browser may read them', async (context) => {
		const response = await fetch(CVE_FEED_URL, { headers: { origin: 'https://networkbench.net' }, redirect: 'manual', signal: AbortSignal.timeout(20000) });
		if (response.headers.get('cf-mitigated') === 'challenge') context.skip("Cloudflare's bot protection stopped this machine");
		expect(response.status).toBe(200);
		expect(response.headers.get('access-control-allow-origin')).toMatch(/^(\*|https:\/\/networkbench\.net)$/);
		const feed = readFeed(await response.json());
		expect(feed, 'the file is not one the pages can read').not.toBeNull();
		expect(feed!.unusable, 'entries the pages leave out').toBe(0);
		expect(feed!.stale, `the file was last written ${feed!.generated.toISOString()}`).toBe(false);
	});
});

// Every deploy moves the expiry date of security.txt forward (src/lib/security-txt.ts), so a date
// that comes close means the site has not been deployed for months. Bot fight mode lets GitHub's
// machines read this file (tried 2026-12-25), though not the site's pages.
describe.runIf(import.meta.env.MODE === 'live')('this site', () => {
	it('security.txt is served and not close to its expiry date', async () => {
		const response = await fetch(SECURITY_TXT_URL, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toMatch(/^text\/plain; *charset=utf-8$/i);
		expect(daysLeft(await response.text(), new Date()), 'days left; has the site been deployed lately?').toBeGreaterThan(MIN_DAYS_LEFT);
	});
});
