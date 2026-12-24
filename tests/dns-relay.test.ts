import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleDns } from '../worker/dns';

const ask = (query = 'name=example.com&type=A') => handleDns(new Request(`https://networkbench.net/api/dns?${query}`));
const upstream = (body: string, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));

afterEach(() => vi.unstubAllGlobals());

describe('DNS relay', () => {
	it('relays an answer and caches it for the shortest TTL, within limits', async () => {
		upstream(JSON.stringify({ Status: 0, Answer: [{ TTL: 120 }, { TTL: 90 }] }));
		const response = await ask();
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('public, max-age=90');
		expect(await response.json()).toEqual({ Status: 0, Answer: [{ TTL: 120 }, { TTL: 90 }] });

		upstream(JSON.stringify({ Answer: [{ TTL: 5 }] }));
		expect((await ask()).headers.get('cache-control')).toBe('public, max-age=30');
		upstream(JSON.stringify({ Answer: [{ TTL: 86400 }] }));
		expect((await ask()).headers.get('cache-control')).toBe('public, max-age=300');
		upstream(JSON.stringify({ Status: 3 }));
		expect((await ask()).headers.get('cache-control')).toBe('public, max-age=60');
	});

	it('ignores TTLs that are not numbers', async () => {
		upstream(JSON.stringify({ Answer: [{ TTL: 'soon' }, {}, null, { TTL: 200 }] }));
		expect((await ask()).headers.get('cache-control')).toBe('public, max-age=200');
		upstream(JSON.stringify({ Answer: 'none' }));
		expect((await ask()).headers.get('cache-control')).toBe('public, max-age=60');
	});

	it('answers 502, not 500, when the resolver sends something other than DNS JSON', async () => {
		for (const body of ['<html>Blocked by proxy</html>', 'null', '[1]', '"text"', '']) {
			upstream(body);
			const response = await ask();
			expect(response.status, body).toBe(502);
			expect(response.headers.get('cache-control'), body).toBe('no-store');
			expect((await response.json()).error, body).toMatch(/not DNS JSON/);
		}
	});

	it('answers 502 when the resolver fails or cannot be reached', async () => {
		upstream('oops', 503);
		expect((await ask()).status).toBe(502);
		vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('network'))));
		expect((await ask()).status).toBe(502);
	});

	it('refuses bad names, unsupported types and other methods before asking anyone', async () => {
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		expect((await ask('name=exa mple.com&type=A')).status).toBe(400);
		expect((await ask('name=example.com&type=ANY')).status).toBe(400);
		expect((await handleDns(new Request('https://networkbench.net/api/dns?name=example.com&type=A', { method: 'POST' }))).status).toBe(405);
		expect(fetch).not.toHaveBeenCalled();
	});
});
