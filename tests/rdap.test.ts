import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Entity, day, findRole, holderOf, isMaintainer, redacted, registryName, relative, remarkLines, vcardText } from '../src/lib/rdap';

// A made-up version of IANA's bootstrap lists, served in place of data.iana.org.
const BOOTSTRAP: Record<string, { services: [string[], string[]][] }> = {
	ipv4: {
		services: [
			[['192.0.0.0/8'], ['http://rdap.big.example/', 'https://rdap.big.example/']],
			[['192.0.2.0/24'], ['https://rdap.small.example']],
		],
	},
	ipv6: { services: [[['2001:db8::/32'], ['https://rdap.six.example/']]] },
	asn: { services: [[['64496-64511', '65536'], ['https://rdap.asn.example/']]] },
	dns: { services: [[['com', 'net', 'IO'], ['http://rdap.only-http.example/']]] },
};

// A fresh copy of the module each time, as it keeps the lists it has downloaded.
async function load(fetch: (url: string) => Promise<Response>) {
	vi.resetModules();
	vi.stubGlobal('fetch', vi.fn(fetch));
	return import('../src/lib/rdap');
}
const serve = async (url: string) => {
	const name = url.match(/rdap\/(\w+)\.json$/)?.[1];
	return name && BOOTSTRAP[name] ? new Response(JSON.stringify(BOOTSTRAP[name])) : new Response('', { status: 404 });
};

afterEach(() => vi.unstubAllGlobals());

describe('bootstrap', () => {
	it('picks the most specific block for an address', async () => {
		const { ipServer } = await load(serve);
		expect(await ipServer(0xc0000201n, 4)).toBe('https://rdap.small.example/');
		expect(await ipServer(0xc0010101n, 4)).toBe('https://rdap.big.example/');
		expect(await ipServer(0x0a000001n, 4)).toBeNull();
		expect(await ipServer(0x20010db8000000000000000000000001n, 6)).toBe('https://rdap.six.example/');
	});

	it('prefers https and ends every base URL with a slash', async () => {
		const { bootstrap } = await load(serve);
		expect((await bootstrap('ipv4')).map(([, url]) => url)).toEqual(['https://rdap.big.example/', 'https://rdap.small.example/']);
		expect((await bootstrap('dns'))[0][1]).toBe('http://rdap.only-http.example/');
	});

	it('finds AS numbers in ranges and single numbers', async () => {
		const { asnServer } = await load(serve);
		expect(await asnServer(64496)).toBe('https://rdap.asn.example/');
		expect(await asnServer(64511)).toBe('https://rdap.asn.example/');
		expect(await asnServer(65536)).toBe('https://rdap.asn.example/');
		expect(await asnServer(64512)).toBeNull();
	});

	it('finds a domain registry in IANA’s list first, then in the unlisted ones', async () => {
		const { domainServer } = await load(serve);
		expect(await domainServer('com')).toBe('http://rdap.only-http.example/');
		// Listed by IANA (in capitals here), so its entry wins over the unlisted one.
		expect(await domainServer('io')).toBe('http://rdap.only-http.example/');
		expect(await domainServer('ME')).toBe('https://rdap.identitydigital.services/rdap/');
		expect(await domainServer('li')).toBe('https://rdap.nic.ch/');
		expect(await domainServer('de')).toBeUndefined();
	});

	it('keeps every unlisted registry on https, with a trailing slash', async () => {
		const { UNLISTED_DOMAIN_RDAP } = await load(serve);
		for (const url of Object.values(UNLISTED_DOMAIN_RDAP)) expect(url).toMatch(/^https:\/\/[^/]+\/(.*\/)?$/);
	});

	it('downloads each list once', async () => {
		const { bootstrap } = await load(serve);
		await Promise.all([bootstrap('asn'), bootstrap('asn'), bootstrap('asn')]);
		expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
	});

	it('does not keep a failed download, so the next lookup tries again', async () => {
		let calls = 0;
		const { bootstrap } = await load(async (url) => (++calls === 1 ? new Response('', { status: 503 }) : serve(url)));
		await expect(bootstrap('asn')).rejects.toMatchObject({ service: "IANA's list of RDAP servers", kind: 'http', status: 503 });
		expect((await bootstrap('asn'))[0][1]).toBe('https://rdap.asn.example/');
	});
});

describe('rdap', () => {
	it('returns the record, null for 404, and throws for other errors', async () => {
		const { rdap } = await load(async (url) =>
			url.endsWith('/found') ? new Response('{"ldhName":"example.com"}') : url.endsWith('/missing') ? new Response('', { status: 404 }) : new Response('', { status: 429 }),
		);
		expect(await rdap('https://rdap.example/domain/found')).toEqual({ ldhName: 'example.com' });
		expect(await rdap('https://rdap.example/domain/missing')).toBeNull();
		await expect(rdap('https://rdap.example/domain/busy')).rejects.toMatchObject({ service: 'rdap.example', kind: 'http', status: 429 });
	});
});

describe('contacts', () => {
	const card = (fields: [string, string][]) => ['vcard', fields.map(([name, value]) => [name, {}, 'text', value])] as Entity['vcardArray'];
	const entities: Entity[] = [
		{ roles: ['registrant'], vcardArray: card([['fn', 'Example Holder']]) },
		{
			roles: ['technical'],
			entities: [{ roles: ['abuse'], vcardArray: card([['fn', 'Abuse desk'], ['email', 'mailto:abuse@example.net'], ['tel', 'tel:+1.5550100']]) }],
		},
	];

	it('finds a role at the top level first, then in nested contacts', () => {
		expect(vcardText(findRole(entities, 'registrant'), 'fn')).toBe('Example Holder');
		const abuse = findRole(entities, 'abuse');
		expect(vcardText(abuse, 'email')).toBe('abuse@example.net');
		expect(vcardText(abuse, 'tel')).toBe('+1.5550100');
		expect(findRole(entities, 'registrar')).toBeUndefined();
		expect(vcardText(undefined, 'fn')).toBe('');
	});

	it('skips RIPE maintainers when looking for the holder', () => {
		// The shapes RIPE's RDAP gives: a maintainer listed before the organization (an aut-num),
		// and a maintainer on its own (an inetnum without org:).
		const maintainer = (handle: string): Entity => ({ handle, roles: ['registrant'], vcardArray: card([['fn', handle], ['kind', 'individual']]) });
		const org: Entity = { handle: 'ORG-EX1-RIPE', roles: ['registrant'], vcardArray: card([['fn', 'Example Networks Ltd'], ['kind', 'org']]) };
		const role: Entity = { handle: 'EXNOC-RIPE', roles: ['administrative', 'technical'], vcardArray: card([['fn', 'Example NOC']]) };
		expect(vcardText(holderOf([maintainer('EXAMPLE-MNT'), role, org]), 'fn')).toBe('Example Networks Ltd');
		expect(holderOf([role, maintainer('EXAMPLE-MNT')])).toBeUndefined();
		expect(holderOf([maintainer('ex-customer-1-mnt')])).toBeUndefined();
		expect(holderOf([maintainer('EXMAINT')])).toBeUndefined();
		expect(isMaintainer(org)).toBe(false);
		expect(vcardText(holderOf(entities), 'fn')).toBe('Example Holder');
	});

	it('lists untitled remarks, up to a limit', () => {
		const remarks = [
			{ description: ['Example Networks Copenhagen', '---- LEGAL ----', '', 'Send requests to legal@example.net'] },
			{ title: 'Registration Comments', description: ['Not shown'] },
		];
		expect(remarkLines(remarks)).toEqual(['Example Networks Copenhagen', '---- LEGAL ----', 'Send requests to legal@example.net']);
		expect(remarkLines(remarks, 2)).toEqual(['Example Networks Copenhagen', '---- LEGAL ----', '…']);
		expect(remarkLines(undefined)).toEqual([]);
	});

	it('spots redacted values', () => {
		for (const value of ['', 'REDACTED FOR PRIVACY', 'Data Protected', 'Not Disclosed', 'withheld']) expect(redacted(value), value).toBe(true);
		expect(redacted('Example Holder')).toBe(false);
	});

	it('names the regional registries from their server', () => {
		expect(registryName('https://rdap.db.ripe.net/')).toBe('RIPE NCC');
		expect(registryName('https://jpnic.rdap.apnic.net/')).toBe('APNIC');
		expect(registryName('https://rdap.registro.br/')).toBe('rdap.registro.br');
	});
});

describe('dates', () => {
	const now = Date.parse('2026-11-15T12:00:00Z');

	it('says how far away a date is, in days, months or years', () => {
		expect(relative('2026-11-15T12:00:00Z', now)).toBe('in 0 days');
		expect(relative('2026-12-01T12:00:00Z', now)).toBe('in 16 days');
		expect(relative('2027-01-13T12:00:00Z', now)).toBe('in 59 days');
		expect(relative('2027-01-14T12:00:00Z', now)).toBe('in 2 months');
		expect(relative('2028-11-14T12:00:00Z', now)).toBe('in 2 years');
		expect(relative('2026-11-01T12:00:00Z', now)).toBe('14 days ago');
		expect(relative('1997-07-11T00:00:00Z', now)).toBe('29 years ago');
	});

	it('keeps only the day', () => {
		expect(day('2027-11-15T12:00:00Z')).toBe('2027-11-15');
		expect(day(undefined)).toBe('');
	});
});
