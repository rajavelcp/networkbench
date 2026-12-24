import { describe, expect, it } from 'vitest';
import { type BgpPath, type Platform, type Settings, decide, defaultSettings } from '../src/lib/bestpath/decide';
import { BEST_PATH_SAMPLES } from '../src/lib/bestpath/examples';
import { parseBgpOutput, settingsFromConfig, withArrival } from '../src/lib/bestpath/parse';
import { type Suggestion, prefixListName, whatIf } from '../src/lib/bestpath/whatif';
import { parsePolicy } from '../src/lib/policy/cisco';
import { evaluate, makeRoute } from '../src/lib/policy/evaluate';
import { parseAddress } from '../src/lib/ip';

function sample(id: string) {
	const s = BEST_PATH_SAMPLES.find((x) => x.id === id);
	if (!s) throw new Error(id);
	const parsed = parseBgpOutput(s.config);
	const settings = { ...defaultSettings(parsed.platform), ...settingsFromConfig(s.bgp, parsed.platform).settings };
	return { parsed, settings, paths: withArrival(parsed, settings) };
}
const summaries = (xs: Suggestion[]) => xs.map((x) => `${x.lever}: ${x.summary}`);

describe('the samples', () => {
	const simple = sample('simple');
	const complex = sample('complex');
	const ask = (s: ReturnType<typeof sample>, id: string) => whatIf(s.paths, s.settings, id, s.parsed.prefix);

	it('has nothing to suggest for the best path, and nothing for an invalid one', () => {
		expect(ask(simple, '4')).toMatchObject({ status: 'best', suggestions: [] });
		expect(ask(complex, '4')).toMatchObject({ status: 'invalid', reason: 'Path 4 is not used: the router marks it as not valid. No attribute change makes it valid.' });
	});

	it('path 1, losing on router ID: weight, local preference, or prepending the two paths that beat it', () => {
		const w = ask(simple, '1');
		expect(w.fixed).toBe('Path 1 loses now because the best path’s router ID is lower.');
		expect(summaries(w.suggestions)).toEqual([
			'weight: weight 1 or more',
			'local-pref: local preference 101 or more',
			'prepend: paths 2 and 4 prepended to an AS path length of 3, one more than path 1’s',
		]);
		expect(w.suggestions[0]).toMatchObject({
			where: 'inbound policy from 192.0.2.13',
			changes: [{ id: '1', text: 'weight 0 to 1' }],
			allOrders: true,
			lines: ['ip prefix-list WHATIF-203-0-113-0-24 seq 5 permit 203.0.113.0/24', 'match ip address prefix-list WHATIF-203-0-113-0-24', 'set weight 1'],
		});
		expect(w.suggestions[2].changes).toEqual([
			{ id: '2', text: 'AS path prepended once with 64500' },
			{ id: '4', text: 'AS path prepended once with 64500' },
		]);
		expect(w.suggestions[2].lines).toBeUndefined();
	});

	it('path 2, losing on MED: MED 9 or less', () => {
		const w = ask(simple, '2');
		expect(summaries(w.suggestions)).toContain('med: MED 9 or less');
		expect(w.suggestions.find((x) => x.lever === 'med')?.lines?.at(-1)).toBe('set metric 9');
	});

	it('path 6, losing on local preference 80: 101 is the least that wins', () => {
		expect(summaries(ask(simple, '6').suggestions)).toEqual(['weight: weight 1 or more', 'local-pref: local preference 101 or more']);
	});

	it('path 5, iBGP: why it loses, and what still works', () => {
		const w = ask(simple, '5');
		expect(w.fixed).toBe('Path 5 loses now because it is learned over iBGP and the best path over eBGP.');
		expect(w.suggestions.map((x) => x.lever)).toEqual(['weight', 'local-pref', 'prepend']);
	});

	it('complex path 2: an IGP metric one below the best path’s, and IPv6 lines', () => {
		const w = ask(complex, '2');
		expect(summaries(w.suggestions)).toContain('igp: IGP metric 40 or less to the next hop');
		expect(w.suggestions.find((x) => x.lever === 'igp')?.lines).toBeUndefined();
		expect(w.suggestions[0].lines).toEqual([
			'ipv6 prefix-list WHATIF-2001-db8-100-48 seq 5 permit 2001:db8:100::/48',
			'match ipv6 address prefix-list WHATIF-2001-db8-100-48',
			'set weight 1',
		]);
	});

	it('gives no lines for a prefix with a route distinguisher', () => {
		const w = whatIf(simple.paths, simple.settings, '6', '1100:1001:203.0.113.0/24');
		expect(w.suggestions[0].lines).toBeUndefined();
	});
});

describe('the route-map lines', () => {
	// Each set of lines, put in a route-map, does to the route what the suggestion says, as the
	// route policy simulator reads it on both platforms.
	const cases: [string, string, Partial<{ weight: number; localPref: number; med: number; origin: string }>][] = [
		['203.0.113.0/24', 'set weight 1', { weight: 1 }],
		['203.0.113.0/24', 'set local-preference 201', { localPref: 201 }],
		['2001:db8:100::/48', 'set metric 9', { med: 9 }],
		['2001:db8:100::/48', 'set origin igp', { origin: 'igp' }],
	];
	for (const platform of ['ios', 'nxos'] as Platform[]) {
		for (const [prefix, set, after] of cases) {
			it(`${platform}: ${prefix}, ${set}`, () => {
				const ip = prefix.includes(':') ? 'ipv6' : 'ip';
				const name = prefixListName(prefix);
				const lines = [`${ip} prefix-list ${name} seq 5 permit ${prefix}`, `match ${ip} address prefix-list ${name}`, set];
				const config = `${lines[0]}\nroute-map FROM-PEER permit 10\n ${lines[1]}\n ${lines[2]}\n`;
				const policy = parsePolicy(config, platform);
				const map = policy.routeMaps.get('FROM-PEER');
				const route = makeRoute({ prefix, asPath: '64500', origin: 'incomplete' });
				if (!map || typeof route === 'string') throw new Error('not read');
				const e = evaluate(policy, map, route);
				expect(e.permitted).toBe(true);
				expect(e.after).toMatchObject(after);
				const other = makeRoute({ prefix: prefix.includes(':') ? '2001:db8:200::/48' : '198.51.100.0/24', asPath: '64500' });
				if (typeof other === 'string') throw new Error(other);
				expect(evaluate(policy, map, other).permitted).toBe(false);
			});
		}
	}
});

// --- Random cross-checks

function random(seed: number) {
	let x = seed >>> 0;
	return () => {
		x = (x + 0x6d2b79f5) >>> 0;
		let t = x;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomPaths(rand: () => number, n: number): BgpPath[] {
	const pick = <T>(items: T[]) => items[Math.floor(rand() * items.length)];
	return Array.from({ length: n }, (_, i) => ({
		id: String(i + 1),
		asPath: pick(['64500 64510', '64500 64520 64510', '64501 64510', '64502', '{64503,64504} 64510']),
		origin: pick(['igp', 'igp', 'egp', 'incomplete'] as const),
		med: pick([null, 0, 10, 20]),
		localPref: pick([100, 100, 200]),
		weight: pick([0, 0, 0, 100]),
		kind: pick(['ebgp', 'ibgp'] as const),
		igpMetric: pick([0, 10, 20]),
		routerId: parseAddress(`192.0.2.${10 + i}`)?.value ?? null,
		originatorId: null,
		clusterListLength: 0,
		peer: parseAddress(`198.51.100.${10 + i}`),
		received: i,
		routerBest: i === 0,
	}));
}

const wins = (paths: BgpPath[], s: Settings, id: string) => {
	const d = decide(paths, s);
	return d.status === 'decided' && d.best === id && d.candidates.length === 1;
};
const changed = (paths: BgpPath[], id: string, change: Partial<BgpPath>) => paths.map((p) => (p.id === id ? { ...p, ...change } : p));

describe('random cross-checks', () => {
	it('every suggestion makes its path the best in every order, and one step less does not', () => {
		const rand = random(41);
		let checked = 0;
		for (let i = 0; i < 60; i++) {
			const s = rand() < 0.5 ? defaultSettings('ios') : defaultSettings('nxos');
			const paths = randomPaths(rand, 2 + Math.floor(rand() * 3));
			const d = decide(paths, s);
			if (d.status !== 'decided') continue;
			for (const target of paths) {
				if (target.id === d.best) continue;
				const w = whatIf(paths, s, target.id, '203.0.113.0/24');
				const own = paths.find((p) => p.id === target.id) as BgpPath;
				// Weight comes first, so it always works while no other path has the highest weight.
				expect(w.suggestions.some((x) => x.lever === 'weight' && x.allOrders)).toBe(true);
				for (const x of w.suggestions) {
					checked++;
					if (x.allOrders) expect(wins(x.paths, s, target.id), `${x.summary} for path ${target.id}`).toBe(true);
					const after = x.paths.find((p) => p.id === target.id) as BgpPath;
					const less: Record<string, Partial<BgpPath> | null> = {
						weight: after.weight - 1 > own.weight ? { weight: after.weight - 1 } : null,
						'local-pref': (after.localPref ?? 100) - 1 > (own.localPref ?? 100) ? { localPref: (after.localPref ?? 100) - 1 } : null,
						med: after.med !== null && after.med + 1 < (own.med ?? 0) ? { med: after.med + 1 } : null,
						igp: after.igpMetric + 1 < own.igpMetric ? { igpMetric: after.igpMetric + 1 } : null,
					};
					const step = less[x.lever];
					if (step && x.allOrders) expect(wins(changed(paths, target.id, step), s, target.id), `one step less than ${x.summary}`).toBe(false);
				}
			}
		}
		expect(checked).toBeGreaterThan(100);
	});
});
