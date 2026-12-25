// What the route policy page asks its worker for, and what it gets back. Kept apart from the
// worker so the tests can call it directly.
import { type PolicyAnalysis, analyzePolicy } from './analyze';
import type { Platform, PlatformChoice } from '../platform';
import { refusal } from '../vendor';
import { parsePolicy } from './cisco';
import { type Evaluation, type RouteInput, evaluate, makeRoute } from './evaluate';

export interface PolicyRequest {
	text: string;
	platform: PlatformChoice;
	// The route-map to run; the first one in the paste when empty or missing.
	map: string;
	routes: RouteInput[];
}

export interface MapSummary {
	name: string;
	line: number;
	sequences: number;
	// Sequences with a line this tool does not model.
	unmodelled: number;
}

export type PolicyResult =
	| {
			kind: 'evaluated';
			platform: Platform;
			maps: MapSummary[];
			map: string | null;
			counts: { prefixLists: number; asPathLists: number; communityLists: number };
			analysis: PolicyAnalysis;
			// One for each route asked about: the evaluation, or why the route could not be read.
			results: (Evaluation | string)[];
	  }
	| { kind: 'refused'; message: string }
	| { kind: 'error'; message: string };

export function handle(request: PolicyRequest): PolicyResult {
	const refused = refusal(request.text, request.platform);
	if (refused) return { kind: 'refused', message: refused };
	const policy = parsePolicy(request.text, request.platform);
	const maps = [...policy.routeMaps.values()].map((m) => ({
		name: m.name,
		line: m.line,
		sequences: m.sequences.length,
		unmodelled: m.sequences.filter((s) => s.problems.length || s.unread.length || s.matches.some((x) => x.kind === 'unknown') || s.sets.some((x) => x.kind === 'unknown')).length,
	}));
	const map = policy.routeMaps.get(request.map) ?? policy.routeMaps.values().next().value ?? null;
	const results = request.routes.map((input) => {
		const route = makeRoute(input);
		if (typeof route === 'string') return route;
		return map ? evaluate(policy, map, route) : 'No route-map to run.';
	});
	return {
		kind: 'evaluated',
		platform: policy.platform,
		maps,
		map: map?.name ?? null,
		counts: { prefixLists: policy.prefixLists.size, asPathLists: policy.asPathLists.size, communityLists: policy.communityLists.size },
		analysis: analyzePolicy(policy, request.text),
		results,
	};
}
