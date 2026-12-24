import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

// A resolver that answers each query when the test says so, and counts how many wait at once.
function resolver() {
	const pending: (() => void)[] = [];
	let inFlight = 0;
	let most = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					most = Math.max(most, ++inFlight);
					pending.push(() => {
						inFlight--;
						resolve(new Response('{"Status":0,"AD":false}'));
					});
				}),
		),
	);
	return {
		pending,
		most: () => most,
		// Answers the oldest few queries, then lets every promise chain run.
		answer: async (n = 1) => {
			for (const done of pending.splice(0, n)) done();
			for (let i = 0; i < 20; i++) await Promise.resolve();
		},
	};
}

describe('dnsQuery', () => {
	it('never has more than six queries in flight, also when answers start new queries', async () => {
		const dns = resolver();
		const { dnsQuery } = await import('../src/lib/dns');
		const all: Promise<unknown>[] = [];
		for (let i = 0; i < 20; i++) all.push(dnsQuery(`a${i}.example`, 'A'));
		// Each answer starts two more queries at once, as the health check's SPF walk does.
		for (let i = 0; i < 10; i++) all.push(dnsQuery(`b${i}.example`, 'TXT').then(() => Promise.all([dnsQuery(`c${i}.example`, 'TXT'), dnsQuery(`d${i}.example`, 'TXT')])));
		while (dns.pending.length) await dns.answer(Math.ceil(Math.random() * 3));
		await Promise.all(all);
		expect(dns.most()).toBe(6);
		expect(vi.mocked(fetch)).toHaveBeenCalledTimes(50);
	});

	it('hands a freed place to a waiting query before a new one can take it', async () => {
		const dns = resolver();
		const { dnsQuery } = await import('../src/lib/dns');
		const all: Promise<unknown>[] = [];
		for (let i = 0; i < 7; i++) all.push(dnsQuery(`a${i}.example`, 'A'));
		// A caller that starts a query on every microtask, so one lands in any gap there is.
		let started = 0;
		const pester = () => {
			if (started++ >= 40) return;
			all.push(dnsQuery(`p${started}.example`, 'A'));
			queueMicrotask(pester);
		};
		dns.pending.shift()!();
		pester();
		while (dns.pending.length) await dns.answer(1);
		await Promise.all(all);
		expect(dns.most()).toBe(6);
	});
});
