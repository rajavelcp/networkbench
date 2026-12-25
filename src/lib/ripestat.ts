// RIPEstat's data API, for the tools that show routing data.

import { cidr, parseSubnet, relatedPrefixes } from './ip';
import { ServiceError, fetchJson } from './service';

export const ripestatUrl = (call: string, resource: string, extra = '') =>
	`https://stat.ripe.net/data/${call}/data.json?resource=${encodeURIComponent(resource)}${extra}&sourceapp=networkbench`;

// The data of one call. RIPEstat answers most calls in well under a second, but now and then
// takes half a minute on data it has not cached. It carries on and caches the answer, so a call
// that gives up is tried once more, which then usually comes back at once.
export async function ripestat<T = any>(call: string, resource: string, { extra = '', timeout = 12000, retry = true } = {}): Promise<T> {
	try {
		return (await fetchJson('RIPEstat', ripestatUrl(call, resource, extra), timeout)).data;
	} catch (error) {
		if (retry && error instanceof ServiceError && error.kind === 'timeout') return ripestat(call, resource, { extra, timeout, retry: false });
		throw error;
	}
}

export interface PrefixOverview {
	resource?: string;
	announced?: boolean;
	is_less_specific?: boolean;
	asns?: { asn: number; holder: string }[];
	related_prefixes?: string[];
}

// What `prefix-overview` says about the prefix asked for. For one that is not announced but sits
// inside one that is, RIPEstat answers about the larger prefix (`is_less_specific`, with its name
// in `resource`), so its "announced" and its origins are not those of the prefix asked for.
// more: announced prefixes inside the one asked for. less: those covering the one described,
// which is the larger prefix where there is one.
export function readOverview(asked: string, data: PrefixOverview): { announced: boolean; covering: string | null; more: string[]; less: string[] } {
	const base = parseSubnet(asked);
	const answered = parseSubnet(data.resource ?? '');
	const larger = !!data.is_less_specific && !!base && !!answered && cidr(answered) !== cidr(base);
	const covering = larger ? cidr(answered!) : null;
	const related = data.related_prefixes ?? [];
	return {
		announced: !larger && !!(data.announced || data.asns?.length),
		covering,
		more: relatedPrefixes(asked, related).more,
		less: relatedPrefixes(covering ?? asked, related).less,
	};
}

// The RIS peers with a route to exactly this prefix, and the origins they see, from `bgp-state`.
// `prefix-overview` leaves out a prefix that only a few peers see and can be hours old, so this is
// asked before a prefix is called not announced.
export function readSightings(data: { bgp_state?: { source_id: string; path: unknown[] }[] }): { peers: number; origins: number[] } {
	const routes = data.bgp_state ?? [];
	const origins = routes.map((r) => r.path.at(-1)).filter((as): as is number => typeof as === 'number');
	return { peers: new Set(routes.map((r) => r.source_id)).size, origins: [...new Set(origins)] };
}
