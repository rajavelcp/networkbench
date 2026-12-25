// Awkward but realistic input for the two BGP tools, from the bug search of 2026-12-25. Each case
// once gave a wrong answer, or a sure answer to something the paste did not settle.
import { describe, expect, it } from 'vitest';
import { analyzePolicy } from '../src/lib/policy/analyze';
import { parsePolicy } from '../src/lib/policy/cisco';
import { type RouteInput, evaluate, formatCommunity, makeRoute } from '../src/lib/policy/evaluate';
import { type Settings, decide, defaultSettings } from '../src/lib/bestpath/decide';
import { parseBgpOutput, settingsFromConfig, withArrival } from '../src/lib/bestpath/parse';
import { explain } from '../src/lib/bestpath/view';

const run = (config: string, input: Partial<RouteInput> = {}, platform: 'ios' | 'nxos' = 'ios') => {
	const policy = parsePolicy(config, platform);
	const route = makeRoute({ prefix: '198.51.100.0/24', ...input });
	if (typeof route === 'string') throw new Error(route);
	return evaluate(policy, policy.routeMaps.get('RM')!, route);
};
const notes = (config: string, platform: 'ios' | 'nxos' = 'ios') => analyzePolicy(parsePolicy(config, platform), config);

describe('route-maps as people paste them', () => {
	it('keeps the lines after a comment inside a sequence', () => {
		const r = run('route-map RM permit 10\n match tag 5\n ! prefer this one\n set local-preference 200\n!\n set weight 7', { tag: '5' });
		expect(r.after).toMatchObject({ localPref: 200, weight: 7 });
		// The match after the comment counts too: without it the sequence took every route.
		expect(run('route-map RM permit 10\n ! customers only\n match tag 5').permitted).toBe(false);
	});

	it('does not guess past a line inside a sequence that it cannot read', () => {
		const r = run('route-map RM permit 10\n mtch tag 5\n set local-preference 200');
		expect(r.permitted).toBeNull();
		expect(r.reason).toContain('mtch tag 5');
		expect(notes('route-map RM permit 10\n mtch tag 5\nroute-map RM permit 20').sequences.map((s) => s.status)).toEqual(['not analyzed', 'ok']);
	});

	it('cannot tell when a route-map line is not read, as a sequence is then missing', () => {
		for (const bad of ['route-map RM deny ten', 'route-map RM 10 deny', 'route-map RM deny 10 extra']) {
			const r = run(`${bad}\n match tag 5\nroute-map RM permit 20`, { tag: '5' });
			expect(r.permitted, bad).toBeNull();
			expect(r.reason).toContain(bad);
		}
	});

	it('does not take a route-map applied to an NX-OS neighbor for a sequence', () => {
		const p = parsePolicy('route-map RM permit 10\nrouter bgp 65000\n  neighbor 192.0.2.1\n    address-family ipv4 unicast\n      route-map RM in\n      route-map OTHER out\nroute-map RM pbr-statistics', 'nxos');
		expect([...p.routeMaps.keys()]).toEqual(['RM']);
		expect(p.routeMaps.get('RM')!.unread).toEqual([]);
	});

	it('enters the only sequence again when the number is left out, as IOS-XE does', () => {
		const p = parsePolicy('route-map RM permit 20\n match tag 5\nroute-map RM\n set weight 9', 'ios');
		expect(p.routeMaps.get('RM')!.sequences.map((s) => [s.seq, s.sets.length])).toEqual([[20, 1]]);
		expect(run('route-map RM permit 10\nroute-map RM permit 20\nroute-map RM deny').permitted).toBeNull();
	});

	it('applies "no" lines', () => {
		expect(run('route-map RM permit 10\n match tag 5\n no match tag 5').permitted).toBe(true);
		expect(run('route-map RM permit 10\n set weight 5\n no set weight 5').after?.weight).toBe(0);
		expect(run('route-map RM permit 10\n no match tag 5').permitted).toBeNull();
		expect(run('route-map RM deny 10\nroute-map RM permit 20\nno route-map RM deny 10').permitted).toBe(true);
		expect(run('route-map RM deny 10\nno route-map RM\nroute-map RM permit 10').permitted).toBe(true);
	});

	it('applies "no" lines to lists', () => {
		const map = '\nroute-map RM permit 10\n match ip address prefix-list P';
		expect(run(`ip prefix-list P seq 5 deny 198.51.100.0/24\nip prefix-list P seq 10 permit 0.0.0.0/0 le 32\nno ip prefix-list P seq 5${map}`).permitted).toBe(true);
		expect(run(`ip prefix-list P seq 50 deny 0.0.0.0/0 le 32\nno ip prefix-list P seq 5\nip prefix-list P2 permit 0.0.0.0/0${map}`).permitted).toBe(false);
		expect(run(`ip prefix-list P deny 0.0.0.0/0 le 32\nno ip prefix-list P\nip prefix-list P permit 0.0.0.0/0 le 32${map}`).permitted).toBe(true);
		expect(notes(`ip prefix-list P seq 5 permit 10.0.0.0/8\nno ip prefix-list P seq 15${map}`).notes[0].message).toContain('matches no line above it');
		// The usual start of a script, before anything is defined.
		expect(notes(`no ip prefix-list P\nip prefix-list P seq 5 permit 10.0.0.0/8${map}`).notes).toEqual([]);
	});

	it('runs AS-path and community lists in the order of their numbers', () => {
		const path = 'ip as-path access-list A seq 20 permit ".*"\nip as-path access-list A seq 10 deny "_65010_"\nroute-map RM permit 10\n match as-path A';
		expect(run(path, { asPath: '65010' }, 'nxos').permitted).toBe(false);
		expect(run(path, { asPath: '65011' }, 'nxos').permitted).toBe(true);
		const comm = 'ip community-list standard C seq 20 permit 65000:1\nip community-list standard C seq 10 deny 65000:1 65000:2\nroute-map RM permit 10\n match community C';
		expect(run(comm, { communities: '65000:1 65000:2' }, 'nxos').permitted).toBe(false);
		expect(run(comm.replace('seq 20', 'seq 10'), { communities: '65000:1 65000:2' }, 'nxos').permitted).toBeNull();
	});
});

describe('what set and continue do', () => {
	it('deletes communities before it sets them, whatever the order of the lines', () => {
		const list = 'ip community-list standard DEL permit 65000:1\nroute-map RM permit 10\n';
		const [set, del] = [' set community 65000:1 additive\n', ' set comm-list DEL delete\n'];
		for (const platform of ['ios', 'nxos'] as const) {
			for (const lines of [set + del, del + set]) {
				expect(run(list + lines, { communities: '65000:1 65000:9' }, platform).after?.communities.map(formatCommunity)).toEqual(['65000:9', '65000:1']);
			}
		}
	});

	it('does not choose between adding and replacing when a set line comes twice', () => {
		expect(run('route-map RM permit 10\n set community 65000:1\n set community 65000:2').unsure).toEqual(['communities']);
		expect(run('route-map RM permit 10\n set as-path prepend 65000\n set as-path prepend 65000').unsure).toEqual(['AS path']);
		expect(run('route-map RM permit 10\n set metric 10\n set metric +5').unsure).toEqual(['MED']);
		expect(run('route-map RM permit 10\n set metric 10\n set metric 20')).toMatchObject({ unsure: [], after: { med: 20 } });
		expect(run('route-map RM permit 10\n set metric 10\n continue\nroute-map RM permit 20\n set metric +5').unsure).toEqual(['MED']);
	});

	it('cannot tell a later match on an attribute whose new value it could not work out', () => {
		const r = run('route-map RM permit 10\n set metric 1 2 3 4 5\n continue 20\nroute-map RM deny 20\n match metric 0');
		expect(r.permitted).toBeNull();
	});

	it('does not settle a deny sequence with continue', () => {
		expect(run('route-map RM deny 10\n continue 20\nroute-map RM permit 20').permitted).toBeNull();
	});
});

describe('findings', () => {
	it('does not call a line needless in a list used with exact-match or to delete', () => {
		const list = 'ip community-list standard C permit 65000:1\nip community-list standard C permit 65000:1 65000:2\n';
		expect(notes(`${list}route-map RM permit 10\n match community C`).listLines).toHaveLength(1);
		expect(notes(`${list}route-map RM permit 10\n match community C exact-match`).listLines).toEqual([]);
		expect(notes(`${list}route-map RM permit 10\n set comm-list C delete`).listLines).toEqual([]);
	});

	it('sees lists used by lines it does not model', () => {
		const lists = ['A', 'B', 'C'].map((n) => `ip prefix-list ${n} permit 10.0.0.0/8`).join('\n');
		const text = `${lists}\nroute-map RM permit 10\n match ip route-source prefix-list A\nrouter ospf 1\n area 1 filter-list prefix B in\n distribute-list prefix C in`;
		expect(notes(text).unused).toEqual([]);
	});
});

const s = (platform: 'ios' | 'nxos', over: Partial<Settings> = {}): Settings => ({ ...defaultSettings(platform), ...over });
const path = (as: string, from: string, rest: string, hop = from) => `  ${as}\n    ${hop} from ${from} (${from.replace(/^\*/, '')})\n      Origin IGP, ${rest}\n`;
const ios = (best: number, ...paths: string[]) => `BGP routing table entry for 203.0.113.0/24, version 9\nPaths: (${paths.length} available, best #${best}, table default)\n${paths.join('')}`;
const chosen = (text: string, settings = s('ios')) => {
	const parsed = parseBgpOutput(text);
	return { parsed, d: decide(withArrival(parsed, settings), settings), view: explain(parsed, settings) };
};

describe('IOS-XE output from busier routers', () => {
	const plain = path('64500 64510', '192.0.2.1', 'localpref 100, valid, external, best');

	it('does not choose a dampened, historic or not synchronized path', () => {
		for (const flag of [', (suppressed due to dampening)', ' (history entry)']) {
			const { d, parsed } = chosen(ios(2, path(`64501${flag}`, '192.0.2.9', 'localpref 100, valid, external'), plain));
			expect(d).toMatchObject({ best: '2', agreesWithRouter: true });
			expect(parsed.notes).toEqual([]);
		}
		expect(chosen(ios(2, path('64501', '192.0.2.9', 'localpref 200, valid, internal, not synchronized'), plain)).d.best).toBe('2');
	});

	it('reads next hops in a VRF, starred neighbors and the oldest multipath mark', () => {
		const vrf = path('64500, imported path from 64500:1:203.0.113.0/24 (global)', '192.0.2.1', 'localpref 100, valid, internal, best', '192.0.2.8 (metric 11) (via default)');
		const star = path('64500', '*192.0.2.2', 'localpref 100, valid, internal, multipath(oldest)', '192.0.2.2 (metric 21) (via vrf RED)');
		const { d, parsed } = chosen(ios(1, vrf, star));
		expect(parsed.notes).toEqual([]);
		expect(parsed.paths.map((p) => [p.path.igpMetric, p.multipath])).toEqual([[11, false], [21, true]]);
		expect(d).toMatchObject({ best: '1', agreesWithRouter: true });
	});

	it('reads a paste with an empty line after every line', () => {
		expect(chosen(ios(1, plain).replace(/\n/g, '\n\n')).d).toMatchObject({ best: '1', agreesWithRouter: true });
	});

	it('reads AS numbers in dot form', () => {
		expect(chosen(ios(1, path('1.10 64510', '192.0.2.1', 'valid, external, best'))).parsed.paths[0].path.asPath).toBe('65546 64510');
	});

	it('does not decide between paths with different RPKI states', () => {
		const state = (x: string) => `      path 079ECBD0 RPKI State ${x}\n`;
		const long = path('64501 64502 64503', '192.0.2.9', 'localpref 50, valid, external, best');
		expect(chosen(ios(2, plain.replace(', best', '') + state('not found'), long + state('valid'))).d.status).toBe('not-modelled');
		expect(chosen(ios(1, plain + state('valid'), long.replace(', best', '') + state('valid'))).d.best).toBe('1');
	});

	it('says so when a path was not read, and does not move the router’s mark to another', () => {
		const broken = path('64500 oops', '192.0.2.9', 'localpref 900, valid, external');
		const { parsed, view } = chosen(ios(1, broken, path('64500', '192.0.2.1', 'localpref 100, valid, external')));
		expect(parsed.unreadPaths).toBe(1);
		expect(parsed.paths.map((p) => p.path.routerBest)).toEqual([false]);
		expect(view.headline.tone).toBe('warn');
		expect(view.messages.map((m) => m.text)).toContain('The router chose path 1, which was not read.');
	});
});

describe('NX-OS output from busier switches', () => {
	const nx = (type: string, hop: string, lp = 100) => `  Path type: ${type}\n  AS-Path: 64500 , path sourced external to AS\n    ${hop} from 192.0.2.1 (192.0.2.1)\n      Origin IGP, MED not set, localpref ${lp}, weight 0\n`;

	it('reads an inaccessible next hop and a reason with more marks after it', () => {
		const text = nx('external, path is valid, is best path, no labeled nexthop, in rib', '192.0.2.1 (metric 0)') + nx('internal, path is invalid(inaccessible nexthop), not best reason: AS Path, no labeled nexthop', '192.0.2.7 (inaccessible, metric max)', 300);
		const { parsed, d } = chosen(text, s('nxos'));
		expect(parsed.notes).toEqual([]);
		expect(parsed.paths[1]).toMatchObject({ routerReason: 'AS Path', path: { invalid: 'next hop inaccessible' } });
		expect(d).toMatchObject({ best: '1', agreesWithRouter: true });
	});

	it('names the multipath settings it does not model', () => {
		expect(settingsFromConfig('router bgp 64500\n  address-family ipv4 unicast\n    maximum-paths mixed 4', 'nxos').notes).toEqual(['"maximum-paths mixed" is not modelled.']);
	});
});
