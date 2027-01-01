import { describe, expect, it } from 'vitest';
import { type Reply, TYPES } from '../src/lib/dns';
import { type Check, type Services, healthCheck, healthSummary, normalize, soaCheck } from '../src/lib/health';

// A made-up DNS zone. Keys are "name TYPE"; values are the answers' data as DNS-over-HTTPS
// returns it (TXT quoted). "CNAME:target" adds an alias answer to an A query. An Error makes the
// query fail, as when a resolver cannot be reached.
type Zone = Record<string, string[] | Error>;

const HEALTHY: Zone = {
	'example.com NS': ['ns1.example.net.', 'ns2.example.org.'],
	'ns1.example.net A': ['192.0.2.1'],
	'ns1.example.net AAAA': ['2001:db8::1'],
	'ns2.example.org A': ['192.0.2.2'],
	'ns2.example.org AAAA': ['2001:db8::2'],
	'example.com SOA': ['ns1.example.net. hostmaster.example.com. 2026111501 7200 3600 1209600 3600'],
	'example.com A': ['192.0.2.10'],
	'example.com AAAA': ['2001:db8::10'],
	'www.example.com A': ['CNAME:example.com.', '192.0.2.10'],
	'example.com MX': ['10 mx1.example.com.', '20 mx2.example.com.'],
	'mx1.example.com A': ['192.0.2.25'],
	'mx1.example.com AAAA': ['2001:db8::25'],
	'mx2.example.com A': ['192.0.2.26'],
	'example.com TXT': ['"v=spf1 include:_spf.example.net -all"', '"some-site-verification=abc"'],
	'_spf.example.net TXT': ['"v=spf1 ip4:192.0.2.0/24 ip6:2001:db8::/32 -all"'],
	'_dmarc.example.com TXT': ['"v=DMARC1; p=reject; rua=mailto:dmarc@example.com"'],
	'example.com CAA': ['0 issue "ca.example"', '0 issuewild ";"'],
	'example.com DS': ['12345 13 2 ABCDEF'],
	'example.com DNSKEY': ['257 3 13 abc'],
	'selector1._domainkey.example.com TXT': ['"v=DKIM1; k=rsa; p=MIIB"'],
	'_mta-sts.example.com TXT': ['"v=STSv1; id=1"'],
	'_smtp._tls.example.com TXT': ['"v=TLSRPTv1; rua=mailto:tls@example.com"'],
};

const NOW = Date.parse('2026-11-15T12:00:00Z');
const RDAP = 'https://rdap.example/';
const REGISTERED = {
	ldhName: 'example.com',
	status: ['client transfer prohibited', 'active'],
	events: [{ eventAction: 'expiration', eventDate: '2027-11-15T12:00:00Z' }],
	entities: [{ roles: ['registrar'], vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar']]] }],
};

interface Setup {
	zone?: Zone;
	ad?: boolean;
	nxdomain?: boolean;
	records?: Record<string, unknown>;
	// null: the TLD's registry has no RDAP.
	rdapBase?: string | null;
	rdapError?: boolean;
}

function fake({ zone = HEALTHY, ad = true, nxdomain = false, records = { [`${RDAP}domain/example.com`]: REGISTERED }, rdapBase = RDAP, rdapError = false }: Setup = {}) {
	const asked: string[] = [];
	const services: Services = {
		query: async (name, type) => {
			const value = zone[`${name.replace(/\.$/, '')} ${type}`];
			if (value instanceof Error) throw value;
			if (nxdomain) return { Status: 3, AD: false };
			const Answer = (value ?? []).map((data) => {
				const alias = data.startsWith('CNAME:');
				return { name, type: alias ? TYPES.CNAME : TYPES[type], TTL: 300, data: alias ? data.slice(6) : data };
			});
			return { Status: 0, AD: ad, Answer } satisfies Reply;
		},
		rdapBase: async () => rdapBase ?? undefined,
		rdap: async <T,>(url: string) => {
			asked.push(url);
			if (rdapError) throw new Error('HTTP 503');
			return (records[url] ?? null) as T | null;
		},
		now: NOW,
	};
	return { services, asked };
}

const with_ = (changes: Zone): Zone => {
	const zone = { ...HEALTHY, ...changes };
	for (const [key, value] of Object.entries(zone)) if (Array.isArray(value) && !value.length) delete zone[key];
	return zone;
};

async function checks(setup: Setup = {}, domain = 'example.com'): Promise<Check[]> {
	const outcome = await healthCheck(domain, fake(setup).services);
	if (outcome.kind !== 'checks') throw new Error(`no checks: ${outcome.kind}`);
	return outcome.checks;
}

// "level: title" for each check, or for the checks whose title matches.
const summary = (list: Check[], title?: RegExp) => list.filter((c) => !title || title.test(c.title)).map((c) => `${c.level}: ${c.title}`);
const one = async (title: RegExp, setup: Setup = {}) => {
	const found = (await checks(setup)).filter((c) => title.test(c.title));
	expect(found, `one check matching ${title}`).toHaveLength(1);
	return found[0];
};

describe('normalize', () => {
	it('turns what people paste into a domain', () => {
		expect(normalize('Example.COM')).toBe('example.com');
		expect(normalize('https://www.example.com/path?q=1')).toBe('example.com');
		expect(normalize('user@mail.example.co.uk')).toBe('mail.example.co.uk');
		expect(normalize('example.com:8443')).toBe('example.com');
		expect(normalize('example.com.')).toBe('example.com');
	});

	it('refuses what is not a domain', () => {
		expect(normalize('')).toBeNull();
		expect(normalize('localhost')).toBeNull();
		expect(normalize('exa mple.com')).toBeNull();
		expect(normalize('example.c')).toBeNull();
	});
});

describe('a healthy domain', () => {
	it('passes everything', async () => {
		expect(summary(await checks())).toEqual([
			'pass: 2 name servers',
			'pass: Name servers have IPv6',
			'pass: SOA timers are within the usual ranges',
			'pass: DNSSEC is on and validates',
			'pass: CAA limits who can issue certificates',
			'pass: example.com has an address',
			'pass: Website has IPv6',
			'pass: www.example.com resolves',
			'pass: 2 mail servers',
			'pass: Mail servers have IPv6',
			'pass: SPF is set up',
			'pass: DMARC policy is reject',
			'pass: DKIM keys found',
			'pass: MTA-STS is on',
			'pass: Registration expires in 12 months',
			'pass: Transfer lock is on',
			'info: Registrar',
		]);
	});

	it('gives the details and links', async () => {
		const list = await checks();
		const by = (title: string) => list.find((c) => c.title === title)!;
		expect(by('2 name servers')).toMatchObject({ detail: 'ns1.example.net\nns2.example.org', href: '/tools/dns/?q=example.com&t=NS' });
		expect(by('CAA limits who can issue certificates').detail).toBe('Allowed: ca.example, none.');
		expect(by('www.example.com resolves').detail).toBe('An alias for example.com.');
		expect(by('SPF is set up').detail).toBe('v=spf1\ninclude:_spf.example.net\n-all\n(1 lookup of 10)');
		expect(by('2 mail servers').detail).toBe('mx1.example.com\nmx2.example.com');
		expect(by('Website has IPv6').detail).toBe('2001:db8::10');
		expect(by('example.com has an address').detail).toBe('192.0.2.10\n2001:db8::10');
		expect(by('DKIM keys found')).toMatchObject({ detail: 'Selectors: selector1.', href: '/tools/dns/?q=selector1._domainkey.example.com&t=TXT' });
		expect(by('MTA-STS is on').detail).toBe('Senders must use TLS to deliver. TLS reporting is on too.');
		expect(by('Registration expires in 12 months')).toMatchObject({ detail: 'On 2027-11-15.', href: '/tools/whois/?q=example.com' });
		expect(by('Registrar').detail).toBe('Example Registrar');
	});
});

describe('when the check cannot run', () => {
	it('reports that DNS did not answer, with the reason', async () => {
		const zone = Object.fromEntries(Object.keys(HEALTHY).map((k) => [k, new Error('Cloudflare did not answer')]));
		zone['example.com NS'] = new Error('Cloudflare did not answer');
		expect(await healthCheck('example.com', fake({ zone }).services)).toEqual({ kind: 'no-dns', error: 'Cloudflare did not answer' });
	});

	it('reports a name that does not exist, and one without name servers', async () => {
		expect(await healthCheck('example.com', fake({ nxdomain: true }).services)).toEqual({ kind: 'nxdomain' });
		expect(await healthCheck('example.com', fake({ zone: with_({ 'example.com NS': [] }) }).services)).toEqual({ kind: 'no-ns' });
	});

	it('never takes a failed query for a missing record', async () => {
		const failed = (...keys: string[]) => checks({ zone: with_(Object.fromEntries(keys.map((key) => [key, new Error('timeout')]))) });
		const cases: [string[], RegExp, string[]][] = [
			[['example.com CAA'], /CAA/, ['info: CAA not checked']],
			[['example.com SOA'], /SOA|DNSSEC/, ['info: SOA timers not checked', 'info: DNSSEC not checked']],
			[['example.com DS'], /DNSSEC/, ['info: DNSSEC not checked']],
			[['example.com TXT'], /SPF/, ['info: SPF not checked']],
			[['_dmarc.example.com TXT'], /DMARC/, ['info: DMARC not checked']],
			[['example.com MX'], /MX|mail server/i, ['info: Mail servers not checked']],
			[['mx2.example.com A'], /mail servers/i, ['info: Some mail servers not checked', 'pass: Mail servers have IPv6']],
			[['mx1.example.com AAAA'], /mail servers/i, ['pass: 2 mail servers', 'info: IPv6 on the mail servers not checked']],
			[['ns1.example.net A', 'ns1.example.net AAAA'], /name servers/i, ['pass: 2 name servers', 'info: Some name servers not checked', 'info: IPv6 on the name servers not checked']],
			[['example.com A', 'example.com AAAA'], /website|address/i, ['info: The address of the website not checked']],
			[['example.com AAAA'], /^Website|IPv6 on the website/, ['info: IPv6 on the website not checked']],
			[['www.example.com A'], /www/, ['info: www.example.com not checked']],
			[['mx2.example.com AAAA'], /mail servers/i, ['info: IPv6 on the mail servers not checked']],
			[['selector1._domainkey.example.com TXT'], /DKIM/, ['info: Some DKIM selectors not checked']],
			[['_mta-sts.example.com TXT'], /MTA-STS/, ['info: MTA-STS not checked']],
		];
		for (const [keys, title, expected] of cases) {
			const list = await failed(...keys);
			expect(summary(list, title).filter((c) => !/^pass: 2 mail servers$/.test(c) || expected.includes(c)), keys.join()).toEqual(expected);
			expect(list.filter((c) => c.level === 'fail' || c.level === 'warn'), keys.join()).toEqual([]);
			expect(healthSummary(list).level, keys.join()).toBe('');
		}
	});

	it('takes a resolver’s own error for no answer as well, except for a server’s address and broken DNSSEC', async () => {
		const answering = (status: number, key: string) => {
			const { services } = fake();
			return healthCheck('example.com', { ...services, query: async (name, type) => (`${name} ${type}` === key ? { Status: status, AD: false } : services.query(name, type)) });
		};
		const titles = async (status: number, key: string, title: RegExp) => {
			const outcome = await answering(status, key);
			return outcome.kind === 'checks' ? summary(outcome.checks, title) : [];
		};
		expect(await titles(2, 'example.com TXT', /SPF/)).toEqual(['info: SPF not checked']);
		expect(await titles(3, '_dmarc.example.com TXT', /DMARC/)).toEqual(['fail: No DMARC record']);
		expect(await titles(2, 'example.com SOA', /DNSSEC/)).toEqual(['fail: DNSSEC is broken']);
		expect(await titles(2, 'mx2.example.com A', /do not resolve/)).toEqual(['fail: Some mail servers do not resolve']);
	});

	it('tells a resolver’s error on the name servers from a domain without any', async () => {
		const failing = (zone: Zone) => {
			const { services } = fake({ zone });
			return healthCheck('example.com', { ...services, query: async (name, type) => (type === 'DS' ? services.query(name, type) : { Status: 2, AD: false }) });
		};
		expect(await failing(HEALTHY)).toEqual({ kind: 'dns-error', status: 2, signed: true });
		expect(await failing(with_({ 'example.com DS': [] }))).toEqual({ kind: 'dns-error', status: 2, signed: false });
	});

	it('finds www by its IPv6 address alone', async () => {
		const zone = with_({ 'www.example.com A': [], 'www.example.com AAAA': ['2001:db8::10'] });
		expect(summary(await checks({ zone }), /www/)).toEqual(['pass: www.example.com resolves']);
		expect(summary(await checks({ zone: with_({ 'www.example.com A': [] }) }), /www/)).toEqual(['info: www.example.com does not resolve']);
	});

	it('does not need the DNSKEY records when the parent has a DS record, and says so when it has none', async () => {
		const timeout = { 'example.com DNSKEY': new Error('timeout') };
		expect((await one(/DNSSEC/, { zone: with_(timeout) })).level).toBe('pass');
		expect((await one(/DNSSEC/, { zone: with_({ ...timeout, 'example.com DS': [] }), ad: false })).title).toBe('DNSSEC not checked');
	});
});

describe('DNS checks', () => {
	it('wants two name servers that resolve, with IPv6', async () => {
		expect(summary(await checks({ zone: with_({ 'example.com NS': ['ns1.example.net.'] }) }), /name server/i)).toEqual(['fail: Only one name server', 'pass: Name servers have IPv6']);
		expect(summary(await checks({ zone: with_({ 'ns2.example.org A': [], 'ns2.example.org AAAA': [] }) }), /name server/i)).toEqual([
			'pass: 2 name servers',
			'fail: Some name servers do not resolve',
			'info: Some name servers lack IPv6',
		]);
		expect((await one(/name servers lack IPv6/, { zone: with_({ 'ns2.example.org AAAA': [] }) })).detail).toBe('1 of 2 have an IPv6 address.');
		expect((await one(/^Name servers.*IPv6/, { zone: with_({ 'ns1.example.net AAAA': [], 'ns2.example.org AAAA': [] }) }).then((c) => `${c.level}: ${c.title}`))).toBe('warn: Name servers have no IPv6');
	});

	it('checks each SOA timer against its usual range, edges included', () => {
		const soa = (refresh: number, retry: number, expire: number, minimum: number) => soaCheck(`ns1.example.net hostmaster.example.com 1 ${refresh} ${retry} ${expire} ${minimum}`);
		expect(soa(1200, 120, 604800, 60).level).toBe('pass');
		expect(soa(86400, 86399, 2419200, 86400).level).toBe('pass');
		expect(soa(1199, 120, 604800, 60).detail).toBe('Check refresh 1199 s (usual: 20 min to 1 day).');
		expect(soa(86401, 120, 604800, 60).level).toBe('warn');
		expect(soa(7200, 119, 604800, 60).detail).toBe('Check retry 119 s (should be shorter than refresh).');
		expect(soa(7200, 7200, 604800, 60).level).toBe('warn');
		expect(soa(7200, 3600, 604799, 60).detail).toBe('Check expire 604799 s (usual: 1 to 4 weeks).');
		expect(soa(7200, 3600, 2419201, 60).level).toBe('warn');
		expect(soa(7200, 3600, 604800, 59).detail).toBe('Check negative-caching TTL 59 s (usual: 1 minute to 1 day).');
		expect(soa(7200, 3600, 604800, 86401).level).toBe('warn');
		expect(soa(60, 30, 60, 1).detail).toBe(
			'Check refresh 60 s (usual: 20 min to 1 day); retry 30 s (should be shorter than refresh); expire 60 s (usual: 1 to 4 weeks); negative-caching TTL 1 s (usual: 1 minute to 1 day).',
		);
		expect(soa(NaN, NaN, NaN, NaN).level).toBe('warn');
	});

	it('fails a zone without SOA', async () => {
		expect((await one(/SOA/, { zone: with_({ 'example.com SOA': [] }) })).level).toBe('fail');
	});

	it('tells the four DNSSEC states apart', async () => {
		const state = async (setup: Setup) => (await checks(setup)).filter((c) => /DNSSEC/.test(c.title)).map((c) => `${c.level}: ${c.title}`);
		expect(await state({})).toEqual(['pass: DNSSEC is on and validates']);
		expect(await state({ ad: false })).toEqual(['fail: DNSSEC is broken']);
		expect(await state({ zone: with_({ 'example.com DS': [] }), ad: false })).toEqual(['warn: DNSSEC is half set up']);
		expect(await state({ zone: with_({ 'example.com DS': [], 'example.com DNSKEY': [] }), ad: false })).toEqual(['info: DNSSEC is off']);
	});

	it('warns without CAA', async () => {
		expect(await one(/CAA/, { zone: with_({ 'example.com CAA': [] }) })).toMatchObject({ level: 'warn', href: '/tools/dns/?q=example.com&t=CAA' });
		expect((await one(/CAA/, { zone: with_({ 'example.com CAA': ['0 iodef "mailto:sec@example.com"'] }) })).detail).toBe('0 iodef "mailto:sec@example.com"');
	});
});

describe('web checks', () => {
	it('wants an address on the bare domain, with IPv6', async () => {
		expect(summary(await checks({ zone: with_({ 'example.com A': [], 'example.com AAAA': [] }) }), /address|IPv6/)).toEqual([
			'pass: Name servers have IPv6',
			'warn: example.com has no address',
			'pass: Mail servers have IPv6',
		]);
		expect((await one(/^Website/, { zone: with_({ 'example.com AAAA': [] }) })).level).toBe('warn');
	});

	it('notes a www name that does not resolve, or has its own address', async () => {
		expect((await one(/^www/, { zone: with_({ 'www.example.com A': [] }) })).level).toBe('info');
		expect((await one(/^www/, { zone: with_({ 'www.example.com A': ['192.0.2.11'] }) })).detail).toBe('It has its own address.');
	});
});

describe('mail servers', () => {
	it('accepts a null MX and skips the mail server checks', async () => {
		const list = await checks({ zone: with_({ 'example.com MX': ['0 .'] }) });
		expect(summary(list, /mail|MX|MTA/i)).toEqual(['pass: Declares that it receives no mail']);
	});

	it('notes a missing MX, and fails mail servers that do not resolve', async () => {
		expect((await one(/MX/, { zone: with_({ 'example.com MX': [] }) })).level).toBe('info');
		expect(await one(/do not resolve/, { zone: with_({ 'mx2.example.com A': [] }) })).toMatchObject({ level: 'fail', detail: 'mx2.example.com has no address, so mail sent there bounces or waits.' });
		expect((await one(/Mail servers/, { zone: with_({ 'mx1.example.com AAAA': [] }) })).level).toBe('info');
	});
});

describe('SPF', () => {
	const spf = async (records: string[], extra: Zone = {}, mx?: string[]) => {
		const list = await checks({ zone: with_({ 'example.com TXT': records, ...extra, ...(mx ? { 'example.com MX': mx } : {}) }) });
		return list.find((c) => /SPF/.test(c.title))!;
	};

	it('fails or warns without a record, depending on mail', async () => {
		expect(await spf([])).toMatchObject({ level: 'fail', title: 'No SPF record' });
		expect(await spf([], {}, [])).toMatchObject({ level: 'warn', detail: 'Anyone can send mail claiming to be from this domain. If it sends no mail, publish "v=spf1 -all".' });
	});

	it('fails two records', async () => {
		expect((await spf(['"v=spf1 -all"', '"v=spf1 mx -all"'])).title).toBe('More than one SPF record');
	});

	it('grades the final all', async () => {
		expect(await spf(['"v=spf1 mx -all"'])).toMatchObject({ level: 'pass', title: 'SPF is set up' });
		expect(await spf(['"v=spf1 mx ~all"'])).toMatchObject({ level: 'pass', title: 'SPF is set up' });
		expect(await spf(['"v=spf1 mx +all"'])).toMatchObject({ level: 'fail', title: 'SPF allows every server' });
		expect(await spf(['"v=spf1 mx all"'])).toMatchObject({ level: 'fail', title: 'SPF allows every server' });
		expect(await spf(['"v=spf1 mx ?all"'])).toMatchObject({ level: 'warn', title: 'SPF ends with ?all' });
		expect(await spf(['"v=spf1 mx"'])).toMatchObject({ level: 'warn', title: 'SPF does not end with -all or ~all' });
		expect(await spf(['"v=spf1 redirect=_spf.example.net"'])).toMatchObject({ level: 'pass', detail: 'v=spf1\nredirect=_spf.example.net\n(1 lookup of 10)' });
	});

	it('counts lookups through nested includes, up to the limit of 10', async () => {
		const chain: Zone = {
			'a.example.net TXT': ['"v=spf1 include:b.example.net a mx ptr exists:x.example.net -all"'],
			'b.example.net TXT': ['"v=spf1 a mx ip4:192.0.2.0/24 -all"'],
		};
		// 1 (a) + 5 in a + 2 in b = 8, then 2 more mechanisms at the top: 10.
		expect(await spf(['"v=spf1 include:a.example.net a mx -all"'], chain)).toMatchObject({ level: 'pass', detail: 'v=spf1\ninclude:a.example.net\na\nmx\n-all\n(10 lookups of 10)' });
		expect(await spf(['"v=spf1 include:a.example.net a mx a:c.example.net -all"'], chain)).toMatchObject({
			level: 'fail',
			title: 'SPF needs too many DNS lookups',
			detail: '11 lookups, over the limit of 10, so receivers return an error and SPF fails.',
		});
	});

	it('says when an include could not be counted', async () => {
		const failing: Zone = { '_spf.example.net TXT': new Error('timeout') };
		expect(await spf(['"v=spf1 include:_spf.example.net -all"'], failing)).toMatchObject({
			level: 'warn',
			title: 'SPF lookups could not all be counted',
			detail: 'v=spf1 include:_spf.example.net -all — the lookups inside _spf.example.net could not all be counted, as a DNS query failed, so the total is at least 1 of 10.',
		});
	});
});

describe('DMARC', () => {
	const dmarc = async (records: string[], extra: Zone = {}) => {
		const list = await checks({ zone: with_({ '_dmarc.example.com TXT': records, ...extra }) });
		return list.find((c) => /DMARC/.test(c.title))!;
	};

	it('passes reject or quarantine with reports, and warns without them', async () => {
		expect(await dmarc(['"v=DMARC1; p=quarantine; rua=mailto:d@example.com"'])).toMatchObject({ level: 'pass', title: 'DMARC policy is quarantine' });
		expect(await dmarc(['"v=DMARC1; p=reject"'])).toMatchObject({ level: 'warn', detail: 'v=DMARC1; p=reject. No rua address, so nobody receives the reports.' });
		expect(await dmarc(['"v=DMARC1; p=none; rua=mailto:d@example.com"'])).toMatchObject({ level: 'warn', title: 'DMARC policy is none' });
	});

	it('reads the policy tag, not sp= or a tag that only contains p', async () => {
		expect((await dmarc(['"v=DMARC1;sp=reject;p=none;rua=mailto:d@example.com"'])).title).toBe('DMARC policy is none');
		expect((await dmarc(['"v=DMARC1; P = Reject; rua=mailto:d@example.com"'])).title).toBe('DMARC policy is reject');
	});

	it('treats a record without a valid policy as none if it has reports, and as no DMARC otherwise', async () => {
		expect(await dmarc(['"v=DMARC1; rua=mailto:d@example.com"'])).toMatchObject({ level: 'warn', title: 'DMARC has no valid policy' });
		expect(await dmarc(['"v=DMARC1; p=rejected; rua=mailto:d@example.com"'])).toMatchObject({ level: 'warn', title: 'DMARC has no valid policy' });
		expect(await dmarc(['"v=DMARC1; pct=100"'])).toMatchObject({
			level: 'fail',
			title: 'DMARC record is not valid',
			detail: 'v=DMARC1; pct=100. It has no valid p= tag and no rua address, so receivers apply no DMARC at all.',
		});
	});

	it('fails two records, as receivers then apply none', async () => {
		expect(await dmarc(['"v=DMARC1; p=reject; rua=mailto:a@example.com"', '"v=DMARC1; p=none"'])).toMatchObject({
			level: 'fail',
			title: 'More than one DMARC record',
			detail: '_dmarc.example.com has 2 records, so receivers apply no DMARC at all. Merge them into one.',
		});
	});

	it('ignores other text records, and fails or warns when there is none', async () => {
		expect((await dmarc(['"v=DMARC1; p=reject; rua=mailto:d@example.com"', '"site-verification=abc"'])).level).toBe('pass');
		expect((await dmarc(['"v=DMARC10; p=reject"'])).title).toBe('No DMARC record');
		expect((await dmarc([])).level).toBe('fail');
		expect((await dmarc([], { 'example.com MX': [], 'example.com TXT': [] })).level).toBe('warn');
	});
});

describe('DKIM and MTA-STS', () => {
	it('notes when no key is found under the common selectors', async () => {
		expect(await one(/DKIM/, { zone: with_({ 'selector1._domainkey.example.com TXT': [] }) })).toMatchObject({ level: 'info', href: '/tools/headers/' });
		const two = await one(/DKIM/, { zone: with_({ 'google._domainkey.example.com TXT': ['"v=DKIM1; p=abc"'] }) });
		expect(two.detail).toBe('Selectors: google, selector1.');
	});

	it('notes MTA-STS and TLS reporting', async () => {
		expect(await one(/MTA-STS/, { zone: with_({ '_smtp._tls.example.com TXT': [] }) })).toMatchObject({ level: 'pass', detail: 'Senders must use TLS to deliver. Add a TLS-RPT record to get failure reports.' });
		expect(await one(/MTA-STS/, { zone: with_({ '_mta-sts.example.com TXT': [] }) })).toMatchObject({ level: 'info', detail: 'Senders may fall back to unencrypted delivery if TLS fails. TLS reporting is on.' });
	});
});

describe('registration', () => {
	const expiring = (date: string, extra: object = {}) => ({ records: { [`${RDAP}domain/example.com`]: { ...REGISTERED, events: [{ eventAction: 'expiration', eventDate: date }], ...extra } } });
	const registration = async (setup: Setup) => summary((await checks(setup)).filter((c) => c.area === 'Registration'));

	it('grades the expiry at 7 and 30 days', async () => {
		const level = async (date: string) => (await one(/^Registration/, expiring(date))).level;
		expect(await level('2026-11-22T11:59:00Z')).toBe('fail');
		expect(await level('2026-11-22T12:00:00Z')).toBe('warn');
		expect(await level('2026-12-15T11:59:00Z')).toBe('warn');
		expect(await level('2026-12-15T12:00:00Z')).toBe('pass');
		expect(await one(/^Registration/, expiring('2026-12-01T00:00:00Z'))).toMatchObject({ title: 'Registration expires in 16 days', detail: 'On 2026-12-01. Renew it, or check auto-renew is on.' });
		expect(await one(/^Registration/, expiring('2026-11-01T00:00:00Z'))).toMatchObject({ level: 'fail', title: 'Registration has expired' });
	});

	it('reads the expiry and registrar from the registrar’s record when the registry has none', async () => {
		const thin = { ldhName: 'example.com', status: ['client transfer prohibited'], links: [{ rel: 'related', type: 'application/rdap+json', href: 'https://rdap.registrar.example/domain/example.com' }] };
		const records = { [`${RDAP}domain/example.com`]: thin, 'https://rdap.registrar.example/domain/example.com': REGISTERED };
		expect(await registration({ records })).toEqual(['pass: Registration expires in 12 months', 'pass: Transfer lock is on', 'info: Registrar']);
	});

	it('fails a domain on hold and warns without a transfer lock', async () => {
		expect(await registration(expiring('2027-11-15T12:00:00Z', { status: ['client hold', 'redemption period'] }))).toEqual([
			'pass: Registration expires in 12 months',
			'fail: Domain is on hold',
			'warn: No transfer lock',
			'info: Registrar',
		]);
	});

	// .ch and .li publish no dates at all.
	it('says the expiry was not checked when neither record has one', async () => {
		const undated = { records: { [`${RDAP}domain/example.com`]: { ...REGISTERED, events: [] } } };
		expect(await registration(undated)).toEqual(['info: Expiry not checked', 'pass: Transfer lock is on', 'info: Registrar']);
		expect(await one(/^Expiry/, undated)).toMatchObject({ detail: 'The .com registry does not publish the expiry date.' });
	});

	// It tries the last four labels at most, longest first, and stops at the first record.
	it('looks up the registered domain for a subdomain', async () => {
		const { services, asked } = fake({ records: { [`${RDAP}domain/example.co.uk`]: REGISTERED }, zone: Object.fromEntries(Object.entries(HEALTHY).map(([k, v]) => [k.replace('example.com', 'a.b.example.co.uk'), v])) });
		const outcome = await healthCheck('a.b.example.co.uk', services);
		expect(asked).toEqual([`${RDAP}domain/b.example.co.uk`, `${RDAP}domain/example.co.uk`]);
		expect(outcome.kind === 'checks' && summary(outcome.checks.filter((c) => c.area === 'Registration'))).toEqual(['pass: Registration expires in 12 months', 'pass: Transfer lock is on', 'info: Registrar']);
	});

	it('says when it is not registered, has no RDAP, or the registry does not answer', async () => {
		expect(await registration({ records: {} })).toEqual(['fail: Not registered']);
		expect(await registration({ rdapBase: null })).toEqual(['info: Expiry not checked']);
		expect(await registration({ rdapError: true })).toEqual(['info: Registration not checked']);
	});
});

describe('the sentence over the report', () => {
	const checks = async (setup: Setup = {}) => {
		const outcome = await healthCheck('example.com', fake(setup).services);
		return outcome.kind === 'checks' ? outcome.checks : [];
	};
	const busy: Check = { area: 'Certificates', level: 'info', title: 'Certificates not checked', detail: '', unchecked: 'area' };
	const valid: Check = { area: 'Certificates', level: 'pass', title: 'Valid certificates come from CAs that CAA allows', detail: '' };

	it('calls a domain healthy only when every area was checked', async () => {
		expect(healthSummary([...(await checks()), valid])).toEqual({ words: 'Everything checked looks healthy.', level: 'ok' });
	});

	it('names the areas no service answered for, and is not green', async () => {
		expect(healthSummary([...(await checks({ rdapError: true })), busy])).toEqual({ words: 'No problems in DNS, web and email. Certificates and registration were not checked.', level: '' });
		expect(healthSummary([...(await checks({ rdapBase: null })), valid])).toEqual({ words: 'No problems in DNS, web, email and certificates. Registration was not checked.', level: '' });
	});

	it('says that the certificates are still being searched for', async () => {
		expect(healthSummary(await checks(), ['Certificates'])).toEqual({ words: 'No problems in DNS, web, email and registration. The search for certificates is still running.', level: '' });
	});

	it('names an area that was checked only in part, and is not green', async () => {
		const noSpf = await checks({ zone: { ...HEALTHY, 'example.com TXT': new Error('timeout') } });
		expect(healthSummary([...noSpf, valid])).toEqual({ words: 'No problems in DNS, web, email, certificates and registration. Email was only partly checked.', level: '' });
		const hidden = await checks({ records: { [`${RDAP}domain/example.com`]: { ...REGISTERED, events: [] } } });
		expect(healthSummary([...hidden, valid])).toEqual({ words: 'No problems in DNS, web, email, certificates and registration. Registration was only partly checked.', level: '' });
	});

	it('keeps the gap beside a problem or a warning', async () => {
		expect(healthSummary([...(await checks({ records: {} })), busy])).toEqual({ words: '1 problem to fix. Certificates were not checked.', level: 'bad' });
		const warned: Check = { area: 'Web', level: 'warn', title: '', detail: '' };
		expect(healthSummary([warned, busy])).toEqual({ words: 'No failures, but 1 warning worth a look. Certificates were not checked.', level: 'warn' });
	});
});
