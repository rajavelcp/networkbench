import { describe, expect, it } from 'vitest';
import {
	type Certificate,
	type CrtShEntry,
	QUERY_BUDGET,
	allowedBy,
	authorityOf,
	caaCrossCheck,
	certificateChecks,
	issuerOrg,
	parseCaa,
	parseCrtSh,
} from '../src/lib/caa';
import { type Query, type Reply, TYPES } from '../src/lib/dns';
import type { Check } from '../src/lib/health';

const NOW = Date.parse('2026-11-15T12:00:00Z');
const DAY = 86400000;

const LE = "C=US, O=Let's Encrypt, CN=R11";
const GTS = 'C=US, O=Google Trust Services, CN=WR1';
const SECTIGO = 'C=GB, O=Sectigo Limited, CN=Sectigo Public Server Authentication CA DV R36';
const DIGICERT = 'C=US, O=DigiCert Inc, CN=DigiCert Global G2 TLS RSA SHA256 2020 CA1';
const UNKNOWN = 'C=XX, O=Example Trust, CN=Example Issuing CA 1';

let nextId = 1;
// A certificate valid from 30 days ago for 90 days, unless told otherwise.
const cert = (issuer: string, names: string[], from = NOW - 30 * DAY, until = from + 90 * DAY): Certificate => ({ id: nextId++, issuer, names, from, until });

// A made-up zone of CAA records. "CNAME:target" makes the name an alias, as a resolver answers
// it: the alias, then the target's records, taken from the zone. An Error makes the query fail.
type Zone = Record<string, string[] | Error>;

function resolver(zone: Zone) {
	const asked: string[] = [];
	const query: Query = async (name, type) => {
		asked.push(name);
		const value = zone[name];
		if (value instanceof Error) throw value;
		const Answer = (value ?? []).flatMap((data) => {
			if (!data.startsWith('CNAME:')) return [{ name, type: TYPES[type], TTL: 300, data }];
			const target = data.slice(6);
			const own = zone[target];
			return [{ name, type: TYPES.CNAME, TTL: 300, data: `${target}.` }, ...(Array.isArray(own) ? own.map((d) => ({ name: target, type: TYPES[type], TTL: 300, data: d })) : [])];
		});
		return { Status: 0, AD: false, Answer } satisfies Reply;
	};
	return { query, asked };
}

async function run(certs: Certificate[], zone: Zone = {}, apex = zone['example.com']) {
	const { query, asked } = resolver(zone);
	const checks = await caaCrossCheck('example.com', Array.isArray(apex) ? apex : [], certs, query, NOW);
	return { checks, asked };
}

const levels = (checks: Check[]) => checks.map((c) => `${c.level}: ${c.title}`);
const find = (checks: Check[], title: RegExp) => checks.find((c) => title.test(c.title));

describe('reading certificates and CAA records', () => {
	it('names the CA owner from the issuer’s O= field', () => {
		expect(issuerOrg(LE)).toBe("Let's Encrypt");
		expect(issuerOrg('C=US, O="Example, Inc.", CN=X')).toBe('Example, Inc.');
		expect(authorityOf(LE)?.name).toBe('Let’s Encrypt');
		expect(authorityOf(GTS)?.name).toBe('Google Trust Services');
		expect(authorityOf('C=US, O=Google Trust Services LLC, CN=GTS CA 1C3')?.name).toBe('Google Trust Services');
		expect(authorityOf(DIGICERT)?.name).toBe('DigiCert');
		expect(authorityOf('C=AT, O=ZeroSSL, CN=ZeroSSL RSA Domain Secure Site CA')?.name).toBe('Sectigo');
		expect(authorityOf('C=US, O=Amazon, CN=Amazon RSA 2048 M01')?.name).toBe('Amazon');
		expect(authorityOf('C=US, O=SSL Corporation, CN=SSL.com TLS Issuing RSA CA R1')?.name).toBe('SSL.com');
		expect(authorityOf(UNKNOWN)).toBeNull();
		expect(authorityOf('CN=No Organization')).toBeNull();
	});

	it('reads crt.sh entries: names one per line, times in UTC', () => {
		const entries: CrtShEntry[] = [{ id: 7, issuer_name: LE, name_value: 'Example.com\nwww.example.com\nexample.com', not_before: '2026-10-01T00:00:00', not_after: '2026-12-30T00:00:00' }];
		expect(parseCrtSh(entries)).toEqual([{ id: 7, issuer: LE, names: ['example.com', 'www.example.com'], from: Date.parse('2026-10-01T00:00:00Z'), until: Date.parse('2026-12-30T00:00:00Z') }]);
	});

	it('reads issue, issuewild, parameters, ";" and critical flags', () => {
		const set = parseCaa(['0 issue "letsencrypt.org; accounturi=https://acme.example/1"', '0 ISSUE "PKI.goog"', '0 issuewild ";"', '0 iodef "mailto:ca@example.com"', '128 iodef "mailto:x@example.com"']);
		expect(set).toEqual({ issue: ['letsencrypt.org', 'pki.goog'], issuewild: [''], critical: false });
		expect(parseCaa(['128 tbs "something"']).critical).toBe(true);
		expect(parseCaa(['0 tbs "something"']).critical).toBe(false);
	});

	it('works out who may issue, for a name and a wildcard', () => {
		expect(allowedBy(parseCaa([]), false)).toBeNull();
		expect(allowedBy(parseCaa(['0 iodef "mailto:a@example.com"']), false)).toBeNull();
		expect(allowedBy(parseCaa(['0 issue ";"']), false)).toEqual([]);
		const set = parseCaa(['0 issue "sectigo.com"', '0 issuewild "letsencrypt.org"']);
		expect(allowedBy(set, false)).toEqual(['sectigo.com']);
		expect(allowedBy(set, true)).toEqual(['letsencrypt.org']);
		expect(allowedBy(parseCaa(['0 issue "sectigo.com"']), true)).toEqual(['sectigo.com']);
		expect(allowedBy(parseCaa(['0 issuewild "letsencrypt.org"']), false)).toBeNull();
	});
});

describe('the CAA cross-check', () => {
	const ZONE: Zone = { 'example.com': ['0 issue "letsencrypt.org"'] };

	it('passes certificates from an allowed CA', async () => {
		const { checks } = await run([cert(LE, ['example.com', 'www.example.com'])], ZONE);
		expect(levels(checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);
		expect(checks[0].detail).toBe('1 valid certificate, from Let’s Encrypt.');
	});

	it('warns about a valid certificate from a CA that CAA does not allow', async () => {
		const sectigo = cert(SECTIGO, ['shop.example.com'], Date.parse('2026-10-01T08:00:00Z'));
		const { checks } = await run([cert(LE, ['example.com']), sectigo], ZONE);
		expect(levels(checks)).toEqual(['warn: 1 valid certificate comes from a CA that CAA does not allow']);
		expect(checks[0].detail).toContain('shop.example.com: Sectigo, issued 2026-10-01 (CAA at example.com allows letsencrypt.org)');
	});

	it('ignores certificates that are expired or not valid yet', async () => {
		const expired = cert(SECTIGO, ['old.example.com'], NOW - 400 * DAY);
		const future = cert(SECTIGO, ['new.example.com'], NOW + DAY);
		expect(levels((await run([cert(LE, ['example.com']), expired, future], ZONE)).checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);
		expect(levels((await run([expired], ZONE)).checks)).toEqual(['info: No valid certificates in the CT logs']);
		expect(levels((await run([], ZONE)).checks)).toEqual(['info: No valid certificates in the CT logs']);
	});

	it('follows a subdomain’s own CAA record', async () => {
		const zone = { ...ZONE, 'shop.example.com': ['0 issue "sectigo.com"'] };
		const { checks } = await run([cert(SECTIGO, ['shop.example.com']), cert(SECTIGO, ['blog.shop.example.com'])], zone);
		// The apex allows Let’s Encrypt, which issued none of them.
		expect(levels(checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows', 'info: CAA allows CAs with no valid certificate']);

		const { checks: stricter } = await run([cert(LE, ['shop.example.com'])], zone);
		expect(find(stricter, /does not allow/)?.detail).toContain('(CAA at shop.example.com allows sectigo.com)');
	});

	it('uses the records of a CNAME target, and the parent when the target has none', async () => {
		const zone = { ...ZONE, 'shop.example.com': ['CNAME:shops.saas.example'], 'shops.saas.example': ['0 issue "sectigo.com"'] };
		expect(levels((await run([cert(LE, ['example.com']), cert(SECTIGO, ['shop.example.com'])], zone)).checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);

		const bare = { ...ZONE, 'shop.example.com': ['CNAME:shops.saas.example'], 'shops.saas.example': [] };
		expect(find((await run([cert(SECTIGO, ['shop.example.com'])], bare)).checks, /does not allow/)?.detail).toContain('CAA at example.com');
	});

	it('checks a wildcard against issuewild, falling back to issue', async () => {
		const noWild = { 'example.com': ['0 issue "letsencrypt.org"', '0 issuewild ";"'] };
		const { checks } = await run([cert(LE, ['*.example.com'])], noWild);
		expect(find(checks, /does not allow/)?.detail).toContain('*.example.com: Let’s Encrypt, issued 2026-10-16 (CAA at example.com allows no CA)');
		// The same CA for the bare name is fine: issuewild does not apply to it.
		expect(levels((await run([cert(LE, ['example.com'])], noWild)).checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);

		const wildOnly = { 'example.com': ['0 issue "sectigo.com"', '0 issuewild "letsencrypt.org"'] };
		expect(levels((await run([cert(LE, ['*.example.com']), cert(SECTIGO, ['example.com'])], wildOnly)).checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);
		expect(find((await run([cert(SECTIGO, ['*.example.com'])], wildOnly)).checks, /does not allow/)).toBeDefined();
	});

	it('accepts any identifier the CA owner recognizes, such as DigiCert for amazon.com', async () => {
		expect(levels((await run([cert(DIGICERT, ['example.com'])], { 'example.com': ['0 issue "amazon.com"'] })).checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);
		expect(levels((await run([cert(DIGICERT, ['example.com'])], { 'example.com': ['0 issue "www.digicert.com"'] })).checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);
	});

	it('never reports an issuer it does not know as not allowed', async () => {
		const { checks } = await run([cert(UNKNOWN, ['example.com'])], ZONE);
		expect(levels(checks)).toEqual(['info: Some issuers could not be checked']);
		expect(checks[0].detail).toContain('Example Trust');

		// Nor says an allowed CA is unused: the unknown issuer may be that CA under another name.
		const zone = { 'example.com': ['0 issue "letsencrypt.org"', '0 issue "digicert.com"'] };
		expect(levels((await run([cert(LE, ['example.com']), cert(UNKNOWN, ['www.example.com'])], zone)).checks)).toEqual([
			'pass: Valid certificates come from CAs that CAA allows',
			'info: Some issuers could not be checked',
		]);
	});

	it('looks only at names in the domain', async () => {
		const { checks, asked } = await run([cert(LE, ['example.com', 'other.example.org'])], ZONE);
		expect(levels(checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);
		expect(asked).not.toContain('other.example.org');
	});

	it('suggests a CAA record built from the CAs in use when there is none', async () => {
		const { checks } = await run([cert(LE, ['example.com']), cert(GTS, ['www.example.com']), cert(LE, ['api.example.com'])], {});
		expect(levels(checks)).toEqual(['info: A CAA record to match the certificates in use']);
		expect(checks[0].detail).toBe('Valid certificates come from Let’s Encrypt and Google Trust Services. Publishing this at example.com limits issuing to them:\n0 issue "letsencrypt.org"\n0 issue "pki.goog"');

		const { checks: withUnknown } = await run([cert(LE, ['example.com']), cert(UNKNOWN, ['www.example.com'])], {});
		expect(withUnknown[0].detail).toContain('Add the CAA identifier of Example Trust as well');
	});

	it('notes CAs that CAA allows but no valid certificate comes from', async () => {
		const zone = { 'example.com': ['0 issue "letsencrypt.org"', '0 issue "digicert.com"', '0 issue "ca.example"', '0 issue ";"'] };
		const { checks } = await run([cert(LE, ['example.com'])], zone);
		expect(levels(checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows', 'info: CAA allows CAs with no valid certificate']);
		expect(find(checks, /no valid certificate/)?.detail).toMatch(/^digicert\.com is allowed/);
	});

	it('does not judge names under a critical property it does not know', async () => {
		const { checks } = await run([cert(LE, ['www.example.com']), cert(SECTIGO, ['example.com'])], { 'example.com': ['0 issue "letsencrypt.org"', '128 tbs "x"'] });
		expect(levels(checks)).toEqual(['info: CAA has a critical property this check does not know']);
	});

	it('marks names whose lookup fails as not checked', async () => {
		const { checks } = await run([cert(LE, ['example.com']), cert(SECTIGO, ['shop.example.com'])], { ...ZONE, 'shop.example.com': new Error('timeout') });
		expect(levels(checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows', 'info: 1 name was not checked']);
	});

	it('stops at the query budget, checking the names that may be findings first', async () => {
		const many = Array.from({ length: QUERY_BUDGET + 10 }, (_, i) => cert(LE, [`host${i}.example.com`]));
		const { checks, asked } = await run([...many, cert(SECTIGO, ['last.example.com'])], ZONE);
		expect(asked.length).toBe(QUERY_BUDGET);
		expect(asked[0]).toBe('last.example.com');
		expect(levels(checks)).toEqual(['warn: 1 valid certificate comes from a CA that CAA does not allow', 'info: 11 names were not checked']);
	});
});

describe('the certificates section', () => {
	const entry: CrtShEntry = { id: 1, issuer_name: LE, name_value: 'example.com', not_before: '2026-11-01T00:00:00', not_after: '2027-01-30T00:00:00' };

	it('compares crt.sh’s certificates with the domain’s CAA records', async () => {
		const { query } = resolver({ 'example.com': ['0 issue "letsencrypt.org"'] });
		const checks = await certificateChecks('example.com', { query, certificates: async () => [entry], now: NOW });
		expect(levels(checks)).toEqual(['pass: Valid certificates come from CAs that CAA allows']);
	});

	it('notes, without failing, when crt.sh or DNS does not answer', async () => {
		const { query } = resolver({});
		const busy = await certificateChecks('example.com', { query, certificates: async () => Promise.reject(new Error('HTTP 502')), now: NOW });
		expect(levels(busy)).toEqual(['info: Certificates not checked']);
		expect(busy[0].detail).toContain('crt.sh');

		const noDns = await certificateChecks('example.com', { query: async () => Promise.reject(new Error('timeout')), certificates: async () => [entry], now: NOW });
		expect(levels(noDns)).toEqual(['info: Certificates not checked']);
		expect(noDns[0].detail).toContain('CAA records');
	});
});
