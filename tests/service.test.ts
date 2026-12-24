import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceError, describeFailure, fetchJson, fetchText } from '../src/lib/service';

const timeout = () => new DOMException('The operation timed out.', 'TimeoutError');
const failWith = async (promise: Promise<unknown>) => {
	try {
		await promise;
	} catch (error) {
		return error as ServiceError;
	}
	throw new Error('did not fail');
};

describe('requests to outside services', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('returns the answer', async () => {
		vi.stubGlobal('fetch', async () => new Response('{"data":{"ip":"192.0.2.1"}}'));
		expect(await fetchJson('RIPEstat', 'https://stat.ripe.net/x', 1000)).toEqual({ data: { ip: '192.0.2.1' } });
		vi.stubGlobal('fetch', async () => new Response('192.0.2.1\n'));
		expect(await fetchText('ipify', 'https://api.ipify.org', 1000)).toBe('192.0.2.1\n');
	});

	it('tells a timeout from no connection', async () => {
		vi.stubGlobal('fetch', async () => Promise.reject(timeout()));
		expect(await failWith(fetchJson('RIPEstat', 'https://stat.ripe.net/x', 1000))).toMatchObject({ service: 'RIPEstat', kind: 'timeout' });
		vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')));
		expect(await failWith(fetchJson('RIPEstat', 'https://stat.ripe.net/x', 1000))).toMatchObject({ kind: 'unreachable' });
	});

	it('keeps the status of an error answer', async () => {
		vi.stubGlobal('fetch', async () => new Response('busy', { status: 503 }));
		expect(await failWith(fetchJson('RIPEstat', 'https://stat.ripe.net/x', 1000))).toMatchObject({ kind: 'http', status: 503 });
	});

	it('counts a stalled or broken answer against the service', async () => {
		vi.stubGlobal('fetch', async () => new Response('<html>'));
		expect(await failWith(fetchJson('RIPEstat', 'https://stat.ripe.net/x', 1000))).toMatchObject({ kind: 'unreadable' });
		const stalled = new Response('{}');
		stalled.json = () => Promise.reject(timeout());
		vi.stubGlobal('fetch', async () => stalled);
		expect(await failWith(fetchJson('RIPEstat', 'https://stat.ripe.net/x', 1000))).toMatchObject({ kind: 'timeout' });
	});
});

describe('failure messages', () => {
	it('blames the service only when it answered with a server error', () => {
		expect(describeFailure(new ServiceError('RIPEstat', 'http', 503))).toBe('RIPEstat answered with an error (HTTP 503), so it is having problems of its own.');
		expect(describeFailure(new ServiceError('RIPEstat', 'http', 429))).toBe('RIPEstat is limiting requests right now (HTTP 429).');
		expect(describeFailure(new ServiceError('RIPEstat', 'http', 404))).toBe('RIPEstat turned the request down (HTTP 404).');
		expect(describeFailure(new ServiceError('RIPEstat', 'timeout'))).toBe('RIPEstat did not answer in time. It is usually quick again after a moment.');
		expect(describeFailure(new ServiceError('RIPEstat', 'unreachable'))).toBe('RIPEstat could not be reached. It may be down, or a browser extension may be blocking it.');
	});

	it('does not name a service for an error of the page itself', () => {
		expect(describeFailure(new TypeError("Cannot read properties of undefined (reading 'prefix')"))).toBe('Something went wrong. The browser console has the details.');
	});
});
