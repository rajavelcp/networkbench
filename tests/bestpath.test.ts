import { describe, expect, it } from 'vitest';
import {
	type BgpPath,
	type Platform,
	type Settings,
	asPathLength,
	asPathSegments,
	comparePaths,
	decide,
	defaultSettings,
	medComparable,
	settingProblems,
} from '../src/lib/bestpath/decide';
import { parseAddress } from '../src/lib/ip';

const addr = (text: string) => {
	const a = parseAddress(text);
	if (!a) throw new Error(text);
	return a;
};
const rid = (text: string) => addr(text).value;

// An eBGP path; each test changes what it is about.
const path = (id: string, over: Partial<BgpPath> = {}): BgpPath => ({
	id,
	asPath: '65001 65100',
	origin: 'igp',
	med: null,
	localPref: 100,
	weight: 0,
	kind: 'ebgp',
	igpMetric: 0,
	routerId: rid(`192.0.2.${10 + Number(id.replace(/\D/g, '') || 0)}`),
	originatorId: null,
	clusterListLength: 0,
	peer: addr(`198.51.100.${10 + Number(id.replace(/\D/g, '') || 0)}`),
	received: Number(id.replace(/\D/g, '') || 0),
	routerBest: false,
	...over,
});
const settings = (platform: Platform, over: Partial<Settings> = {}): Settings => ({ ...defaultSettings(platform), ...over });
const cmp = (a: BgpPath, b: BgpPath, platform: Platform = 'ios', over: Partial<Settings> = {}) => comparePaths(a, b, settings(platform, over));
const both: Platform[] = ['ios', 'nxos'];

describe('AS paths', () => {
	it('counts an AS_SET as one and confederation segments as none', () => {
		const len = (t: string) => asPathLength(asPathSegments(t) ?? []);
		expect(len('')).toBe(0);
		expect(len('65001 65002 65002')).toBe(3);
		expect(len('65001 {64512,64513,64514}')).toBe(2);
		expect(len('(65010 65011) 65001')).toBe(1);
		expect(len('(65010)')).toBe(0);
		expect(asPathSegments('65001 x')).toBeNull();
	});
});

describe('Cisco’s deterministic-med examples (document 16046)', () => {
	// The document's 10.0.0.0/8 paths, entry1 the newest. Example 1 says entry1 loses to
	// entry2 on router ID; with the oldest-path rule, entry2 (received earlier) also wins there.
	const entries = [
		path('entry1', { asPath: '500', med: 150, kind: 'ebgp', routerId: rid('172.16.13.1'), received: 2 }),
		path('entry2', { asPath: '100', med: 200, kind: 'ebgp', routerId: rid('1.1.1.1'), received: 1 }),
		path('entry3', { asPath: '500', med: 100, kind: 'ibgp', routerId: rid('172.16.8.4'), received: 0 }),
	];
	const best = (over: Partial<Settings>) => decide(entries, settings('ios', over));

	it('picks entry2 with neither command', () => {
		const d = best({});
		expect(d.best).toBe('entry2');
		expect(d.trace.map((o) => [o.winner, o.step])).toEqual([
			['entry2', 'oldest'],
			['entry2', 'peer-type'],
		]);
	});

	it('picks entry3 with always-compare-med', () => {
		const d = best({ alwaysCompareMed: true });
		expect(d.best).toBe('entry3');
		expect(d.trace.map((o) => [o.winner, o.step])).toEqual([
			['entry1', 'med'],
			['entry3', 'med'],
		]);
	});

	it('picks entry2 with deterministic-med, comparing the AS 500 group first', () => {
		const d = best({ deterministicMed: true });
		expect(d.best).toBe('entry2');
		expect(d.trace[0]).toMatchObject({ winner: 'entry3', step: 'med', detail: 'MED 100 against MED 150' });
		expect(d.trace.at(-1)).toMatchObject({ winner: 'entry2', step: 'peer-type' });
	});

	it('picks entry3 with both', () => {
		expect(best({ deterministicMed: true, alwaysCompareMed: true }).best).toBe('entry3');
	});

	it('says when another order of arrival would choose another path', () => {
		const d = best({});
		expect(d.status).toBe('decided');
		expect(d.candidates).toEqual(['entry1', 'entry2', 'entry3']);
		expect(best({ deterministicMed: true }).candidates).toEqual(['entry2']);
	});

	it('does not choose when the order of arrival is unknown and it matters', () => {
		const d = decide(
			entries.map((p) => ({ ...p, received: null })),
			settings('ios'),
		);
		expect(d.status).toBe('depends-on-order');
		expect(d.best).toBeNull();
		expect(d.candidates).toEqual(['entry1', 'entry2', 'entry3']);
	});

	it('chooses on NX-OS, which groups by default', () => {
		expect(decide(entries, settings('nxos')).best).toBe('entry2');
		// Without grouping NX-OS still settles entry1 against entry2 on router ID, so no order changes it.
		expect(decide(entries, settings('nxos', { deterministicMed: false })).candidates).toEqual(['entry2']);
	});
});

describe('each step', () => {
	it('prefers the higher weight', () => {
		for (const p of both) expect(cmp(path('1'), path('2', { weight: 1 }), p)).toMatchObject({ winner: '2', step: 'weight', detail: 'weight 1 against weight 0' });
	});

	it('prefers the higher local preference, with the default for a path without one on IOS-XE', () => {
		for (const p of both) expect(cmp(path('1', { localPref: 101 }), path('2'), p)).toMatchObject({ winner: '1', step: 'local-pref' });
		expect(cmp(path('1', { localPref: null }), path('2', { localPref: 101 }))).toMatchObject({ winner: '2', step: 'local-pref' });
		expect(cmp(path('1', { localPref: null }), path('2', { localPref: 101 }), 'ios', { defaultLocalPref: 150 })).toMatchObject({ winner: '1', step: 'local-pref' });
		expect(cmp(path('1', { localPref: null }), path('2', { localPref: 100 }))).not.toMatchObject({ step: 'local-pref' });
		expect(cmp(path('1', { localPref: null }), path('2'), 'nxos')).toMatchObject({ winner: null, step: 'local-pref' });
	});

	it('prefers a locally originated path, and on IOS-XE network or redistribute over aggregate', () => {
		const local = (id: string, source: 'sourced' | 'aggregate') => path(id, { kind: 'local', source, asPath: '', peer: null, routerId: null });
		for (const p of both) expect(cmp(path('1', { asPath: '' }), local('2', 'aggregate'), p)).toMatchObject({ winner: '2', step: 'local' });
		expect(cmp(local('1', 'aggregate'), local('2', 'sourced'))).toMatchObject({ winner: '2', step: 'local' });
		// NX-OS does not order the sources, so two local paths go on and end up equal.
		expect(cmp(local('1', 'aggregate'), local('2', 'sourced'), 'nxos')).toMatchObject({ winner: null, step: null });
	});

	it('prefers the shorter AS path, unless IOS-XE ignores it', () => {
		for (const p of both) {
			expect(cmp(path('1', { asPath: '65001 65002 65100' }), path('2'), p)).toMatchObject({ winner: '2', step: 'as-path', detail: 'AS path length 2 against AS path length 3' });
			expect(cmp(path('1', { asPath: '65001 {65002,65003,65004}' }), path('2', { asPath: '65001 65002 65100' }), p)).toMatchObject({ winner: '1', step: 'as-path' });
			expect(cmp(path('1', { asPath: '(65010 65011) 65001', kind: 'confed-ebgp' }), path('2', { kind: 'confed-ebgp' }), p)).toMatchObject({ winner: '1', step: 'as-path' });
		}
		expect(cmp(path('1', { asPath: '65001 65002 65100' }), path('2'), 'ios', { asPathIgnore: true }).step).not.toBe('as-path');
		expect(settingProblems(settings('nxos', { asPathIgnore: true }))).toHaveLength(1);
	});

	it('prefers IGP to EGP to incomplete', () => {
		for (const p of both) {
			expect(cmp(path('1', { origin: 'egp' }), path('2'), p)).toMatchObject({ winner: '2', step: 'origin' });
			expect(cmp(path('1', { origin: 'egp' }), path('2', { origin: 'incomplete' }), p)).toMatchObject({ winner: '1', step: 'origin', detail: 'origin EGP against origin incomplete' });
		}
	});

	it('compares MED only between paths from the same neighboring AS', () => {
		for (const p of both) {
			expect(cmp(path('1', { med: 10 }), path('2', { med: 5 }), p)).toMatchObject({ winner: '2', step: 'med' });
			expect(cmp(path('1', { med: 10 }), path('2', { med: 5, asPath: '65002 65100' }), p).step).not.toBe('med');
			expect(cmp(path('1', { med: 10 }), path('2', { med: 5, asPath: '65002 65100' }), p, { alwaysCompareMed: true })).toMatchObject({ winner: '2', step: 'med' });
		}
	});

	it('counts a missing MED as 0, or as the worst with missing-as-worst', () => {
		for (const p of both) {
			expect(cmp(path('1', { med: 5 }), path('2'), p)).toMatchObject({ winner: '2', step: 'med', detail: 'no MED (counted as 0) against MED 5' });
			expect(cmp(path('1', { med: 5 }), path('2'), p, { medMissingAsWorst: true })).toMatchObject({ winner: '1', step: 'med' });
		}
		// Cisco's IOS-XE document gives the worst MED as both 4,294,967,294 and 4,294,967,295.
		expect(cmp(path('1', { med: 4294967294 }), path('2'), 'ios', { medMissingAsWorst: true })).toMatchObject({ winner: null, step: 'med' });
		expect(cmp(path('1', { med: 4294967293 }), path('2'), 'ios', { medMissingAsWorst: true })).toMatchObject({ winner: '1', step: 'med' });
		expect(cmp(path('1', { med: 4294967295 }), path('2'), 'nxos', { medMissingAsWorst: true }).step).not.toBe('med');
	});

	it('reads the neighboring AS past confederation segments', () => {
		const s = settings('nxos');
		const comparable = (x: string, y: string, st: Settings = s) => medComparable(path('1', { asPath: x }), path('2', { asPath: y }), st);
		expect(comparable('(65010) 65001 65100', '65001 65200')).toBe(true);
		expect(comparable('(65010) 65001', '(65011) 65002')).toBe(false);
		// NX-OS a and c: no AS path, an AS_SET first, or only confederation segments: internal.
		expect(comparable('', '{65001,65002}')).toBe(true);
		expect(comparable('(65010)', '')).toBe(true);
		expect(comparable('(65010) {65001,65002}', '(65011)')).toBe(true);
		expect(typeof comparable('(65010)', '', settings('nxos', { medConfed: true }))).toBe('string');
		// IOS-XE: between paths from inside the confederation only with med-confed.
		expect(typeof comparable('(65010)', '(65011)', settings('ios'))).toBe('string');
		expect(comparable('(65010)', '(65011)', settings('ios', { medConfed: true }))).toBe(true);
		expect(comparable('(65010)', '65001', settings('ios'))).toBe(false);
		expect(comparable('', '{65001,65002}', settings('ios'))).toBe(true);
	});

	it('prefers eBGP to iBGP; IOS-XE counts confederation peers as internal', () => {
		for (const p of both) expect(cmp(path('1', { kind: 'ibgp' }), path('2'), p)).toMatchObject({ winner: '2', step: 'peer-type', detail: 'eBGP against iBGP' });
		expect(cmp(path('1', { kind: 'confed-ebgp' }), path('2'))).toMatchObject({ winner: '2', step: 'peer-type' });
		expect(cmp(path('1', { kind: 'confed-ebgp' }), path('2', { kind: 'ibgp' })).step).not.toBe('peer-type');
		expect(cmp(path('1', { kind: 'confed-ebgp' }), path('2', { kind: 'ibgp' }), 'nxos')).toMatchObject({ winner: null, step: 'peer-type' });
	});

	it('prefers the lower IGP metric, unless NX-OS ignores it', () => {
		for (const p of both) expect(cmp(path('1', { igpMetric: 20 }), path('2', { igpMetric: 10 }), p)).toMatchObject({ winner: '2', step: 'igp' });
		expect(cmp(path('1', { igpMetric: 20 }), path('2', { igpMetric: 10 }), 'nxos', { igpMetricIgnore: true }).step).not.toBe('igp');
		expect(settingProblems(settings('ios', { igpMetricIgnore: true }))).toHaveLength(1);
	});

	it('IOS-XE: prefers the older of two eBGP paths, with its exceptions', () => {
		// Path 2 has the higher router ID but arrived first.
		const older = path('2', { routerId: rid('192.0.2.99'), received: 0 });
		const newer = path('1', { received: 5 });
		expect(cmp(newer, older)).toMatchObject({ winner: '2', step: 'oldest', detail: 'received 1st against received 6th' });
		expect(cmp(newer, older, 'ios', { compareRouterId: true })).toMatchObject({ winner: '1', step: 'router-id' });
		expect(cmp(path('1', { kind: 'ibgp', received: 5 }), path('2', { kind: 'ibgp', routerId: rid('192.0.2.99'), received: 0 }))).toMatchObject({ winner: '1', step: 'router-id' });
		// From the same router: on to the neighbor address.
		expect(cmp(path('1', { routerId: rid('192.0.2.1'), received: 0 }), path('2', { routerId: rid('192.0.2.1'), received: 5 }))).toMatchObject({ winner: '1', step: 'neighbor' });
		expect(cmp(path('1', { received: null }), older)).toMatchObject({ winner: null, step: 'oldest' });
	});

	it('NX-OS: keeps the current best of two eBGP paths unless compare-routerid', () => {
		const current = path('2', { routerId: rid('192.0.2.99'), routerBest: true });
		expect(cmp(path('1'), current, 'nxos')).toMatchObject({ winner: '2', step: 'current-best' });
		expect(cmp(path('1'), current, 'nxos', { compareRouterId: true })).toMatchObject({ winner: '1', step: 'router-id' });
		expect(cmp(path('1', { kind: 'ibgp' }), { ...current, kind: 'ibgp' }, 'nxos')).toMatchObject({ winner: '1', step: 'router-id' });
	});

	it('compares the originator ID in place of the router ID', () => {
		for (const p of both) {
			const a = path('1', { kind: 'ibgp', routerId: rid('192.0.2.1'), originatorId: rid('192.0.2.50') });
			const b = path('2', { kind: 'ibgp', routerId: rid('192.0.2.2') });
			expect(cmp(a, b, p)).toMatchObject({ winner: '2', step: 'router-id', detail: 'router ID 192.0.2.2 against originator ID 192.0.2.50' });
		}
	});

	it('then the shorter cluster list, then the lower neighbor address', () => {
		for (const p of both) {
			const a = path('1', { kind: 'ibgp', originatorId: rid('192.0.2.50'), clusterListLength: 2 });
			const b = path('2', { kind: 'ibgp', originatorId: rid('192.0.2.50'), clusterListLength: 1 });
			expect(cmp(a, b, p)).toMatchObject({ winner: '2', step: 'cluster' });
			expect(cmp(a, { ...b, clusterListLength: 2 }, p)).toMatchObject({ winner: '1', step: 'neighbor', detail: 'neighbor 198.51.100.11 against neighbor 198.51.100.12' });
			expect(cmp(a, { ...b, clusterListLength: 2, peer: addr('2001:db8::1') }, p)).toMatchObject({ winner: null, step: 'neighbor' });
			expect(cmp(a, { ...b, id: '1', clusterListLength: 2, peer: a.peer }, p)).toMatchObject({ winner: null, step: null });
		}
	});
});

describe('decide', () => {
	it('leaves out invalid paths and checks the router’s marker', () => {
		const d = decide(
			[path('1', { invalid: 'next hop inaccessible', weight: 100 }), path('2', { routerBest: true }), path('3', { asPath: '65003 65004 65100' })],
			settings('ios'),
		);
		expect(d.best).toBe('2');
		expect(d.agreesWithRouter).toBe(true);
		expect(d.paths).toEqual([
			{ id: '1', state: 'invalid', invalid: 'next hop inaccessible' },
			{ id: '2', state: 'best' },
			expect.objectContaining({ id: '3', state: 'not-best', againstBest: expect.objectContaining({ winner: '2', step: 'as-path' }) }),
		]);
		expect(decide([path('1', { invalid: 'received only' })], settings('ios')).status).toBe('no-valid-path');
	});

	it('says when it disagrees with the router', () => {
		const d = decide([path('1', { routerBest: true }), path('2', { weight: 10 })], settings('nxos'));
		expect(d.best).toBe('2');
		expect(d.agreesWithRouter).toBe(false);
		expect(decide([path('1'), path('2')], settings('nxos')).agreesWithRouter).toBeNull();
	});

	it('says when NX-OS’s choice rests on the router’s current best', () => {
		const d = decide([path('1'), path('2', { routerBest: true })], settings('nxos'));
		expect(d.best).toBe('2');
		expect(d.usedRouterMarker).toBe(true);
	});

	it('does not decide when a path carries an attribute it does not compare', () => {
		const d = decide([path('1', { unmodelled: ['an AIGP metric'] }), path('2')], settings('ios'));
		expect(d.status).toBe('not-modelled');
		expect(d.reasons).toEqual(['Path 1 carries an AIGP metric, which this tool does not compare.']);
	});

	it('refuses options the platform does not document', () => {
		expect(decide([path('1')], settings('ios', { multipathRelax: true })).status).toBe('not-modelled');
		expect(settingProblems(settings('ios', { maximumPaths: 0 }))).toHaveLength(1);
	});
});

describe('multipath', () => {
	const pair = (over: Partial<BgpPath> = {}) => [path('1', { received: 0 }), path('2', { asPath: '65001 65100', received: 1, ...over })];

	it('installs equal eBGP paths up to maximum-paths', () => {
		for (const p of both) {
			expect(decide(pair(), settings(p, { maximumPaths: 2 })).multipath).toMatchObject({ status: 'decided', installed: ['1', '2'] });
			expect(decide(pair(), settings(p)).multipath).toMatchObject({ status: 'off', installed: ['1'] });
			expect(decide(pair({ igpMetric: 5 }), settings(p, { maximumPaths: 2 })).multipath?.left).toEqual([
				{ id: '2', reason: 'IGP metric 5, the best path has 0' },
			]);
		}
	});

	it('uses maximum-paths ibgp for an iBGP best path', () => {
		const ibgp = [path('1', { kind: 'ibgp' }), path('2', { kind: 'ibgp' })];
		for (const p of both) {
			expect(decide(ibgp, settings(p, { maximumPaths: 4 })).multipath?.status).toBe('off');
			expect(decide(ibgp, settings(p, { maximumPathsIbgp: 4 })).multipath?.installed).toEqual(['1', '2']);
		}
	});

	it('needs the same AS path, unless relaxed on NX-OS', () => {
		const other = pair({ asPath: '65002 65100' });
		expect(decide(other, settings('ios', { maximumPaths: 2 })).multipath?.left[0].reason).toBe('AS path "65002 65100", the best path has "65001 65100"');
		// The same neighboring AS is not enough: document 13753 asks for the same AS path since eiBGP multipath.
		expect(decide(pair({ asPath: '65001 65200' }), settings('ios', { maximumPaths: 2 })).multipath?.installed).toEqual(['1']);
		expect(decide(other, settings('nxos', { maximumPaths: 2 })).multipath?.left[0].reason).toBe('AS path "65002 65100", the best path has "65001 65100"');
		expect(decide(other, settings('nxos', { maximumPaths: 2, multipathRelax: true })).multipath?.installed).toEqual(['1', '2']);
	});

	it('IOS-XE installs the most recently received candidates; NX-OS does not say', () => {
		const paths = [path('1', { received: 0, routerBest: true }), path('2', { received: 1 }), path('3', { received: 2 })];
		const ios = decide(paths, settings('ios', { maximumPaths: 2 }));
		expect(ios.best).toBe('1');
		expect(ios.multipath?.installed).toEqual(['1', '3']);
		expect(decide(paths, settings('nxos', { maximumPaths: 2 })).multipath?.status).toBe('not-modelled');
	});
});

// --- Random cross-checks

// mulberry32: a seeded generator in 32-bit integer arithmetic, so the paths are the same on
// every run.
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
	return Array.from({ length: n }, (_, i) =>
		path(String(i + 1), {
			asPath: pick(['65001 65100', '65001 65009 65100', '65002 65100', '65002', '', '{65003,65004}']),
			origin: pick(['igp', 'igp', 'egp', 'incomplete'] as const),
			med: pick([null, 0, 10, 20]),
			localPref: pick([100, 100, 200]),
			weight: pick([0, 0, 0, 100]),
			kind: pick(['ebgp', 'ibgp'] as const),
			igpMetric: pick([0, 10, 20]),
			routerId: rid(`192.0.2.${pick([1, 2, 3, 4])}`),
			received: i,
			routerBest: i === 0,
		}),
	);
}

describe('random cross-checks', () => {
	it('with deterministic MED, the best path never depends on the order (IOS-XE with compare-routerid, NX-OS)', () => {
		const rand = random(7);
		let decided = 0;
		for (let i = 0; i < 300; i++) {
			const paths = randomPaths(rand, 2 + Math.floor(rand() * 4));
			for (const s of [settings('ios', { deterministicMed: true, compareRouterId: true }), settings('nxos')]) {
				const d = decide(paths, s);
				if (d.status !== 'decided') continue;
				decided++;
				expect(d.candidates).toEqual([d.best]);
			}
		}
		expect(decided).toBeGreaterThan(400);
	});

	it('with always-compare-med, neither does it without grouping', () => {
		const rand = random(11);
		for (let i = 0; i < 300; i++) {
			const d = decide(randomPaths(rand, 2 + Math.floor(rand() * 4)), settings('ios', { alwaysCompareMed: true, compareRouterId: true }));
			if (d.status === 'decided') expect(d.candidates).toEqual([d.best]);
		}
	});

	it('the best path wins its direct comparison with every path in its own MED group', () => {
		const rand = random(23);
		for (let i = 0; i < 300; i++) {
			const paths = randomPaths(rand, 2 + Math.floor(rand() * 4));
			const s = settings('nxos');
			const d = decide(paths, s);
			if (d.status !== 'decided') continue;
			const best = paths.find((p) => p.id === d.best) as BgpPath;
			for (const r of d.paths) {
				const other = paths.find((p) => p.id === r.id) as BgpPath;
				if (r.state === 'not-best' && medComparable(best, other, s) === true) expect(r.againstBest?.winner).toBe(best.id);
			}
		}
	});

	it('when the order matters, each candidate wins in some order of arrival', () => {
		const rand = random(5);
		let dependent = 0;
		for (let i = 0; i < 300; i++) {
			// Equal up to MED, so that MED and the order decide.
			const paths = randomPaths(rand, 3 + Math.floor(rand() * 2)).map((p, k) => ({
				...p,
				weight: 0,
				localPref: 100,
				origin: 'igp' as const,
				asPath: ['65001 65100', '65002 65100', '65001 65200'][Math.floor(rand() * 3)],
				received: k,
			}));
			const d = decide(paths, settings('ios'));
			if (d.status !== 'decided' || d.candidates.length < 2) continue;
			dependent++;
			for (const id of d.candidates) {
				// Put the candidate's own arrival order first and check some order of the rest picks it.
				const found = orders(paths).some((order) => decide(order.map((p, k) => ({ ...p, received: order.length - 1 - k })), settings('ios')).best === id);
				expect(found).toBe(true);
			}
		}
		expect(dependent).toBeGreaterThan(5);
	});
});

function orders<T>(items: T[]): T[][] {
	if (items.length <= 1) return [items];
	return items.flatMap((x, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [x, ...rest]));
}
