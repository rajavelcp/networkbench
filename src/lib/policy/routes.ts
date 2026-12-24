// One route per line, for testing several at once:
//
//   198.51.100.0/24 path 65010 65020 community 65010:1 no-export med 10 tag 2
//
// The prefix comes first; each keyword takes the words up to the next keyword.
import type { RouteInput } from './evaluate';

const KEYWORDS: Record<string, keyof RouteInput> = {
	path: 'asPath',
	'as-path': 'asPath',
	community: 'communities',
	communities: 'communities',
	lp: 'localPref',
	'local-preference': 'localPref',
	med: 'med',
	metric: 'med',
	weight: 'weight',
	origin: 'origin',
	tag: 'tag',
	nh: 'nextHop',
	'next-hop': 'nextHop',
	peer: 'peer',
	neighbor: 'peer',
};

export const ROUTE_KEYWORDS = Object.keys(KEYWORDS);

export function parseRouteLine(line: string): RouteInput | string {
	const words = line.trim().split(/\s+/).filter(Boolean);
	if (!words.length) return 'The line is empty.';
	const input: RouteInput = { prefix: words[0] };
	let key: keyof RouteInput | null = null;
	const values: Partial<Record<keyof RouteInput, string[]>> = {};
	for (const word of words.slice(1)) {
		const k = KEYWORDS[word.toLowerCase()];
		if (k) {
			if (values[k]) return `"${word}" is given twice.`;
			key = k;
			values[k] = [];
		} else if (key) values[key]!.push(word);
		else return `"${word}" comes before any keyword; start with the prefix, then use ${ROUTE_KEYWORDS.slice(0, 4).join(', ')} and so on.`;
	}
	for (const [k, v] of Object.entries(values) as [keyof RouteInput, string[]][]) {
		if (k !== 'asPath' && k !== 'communities' && v.length !== 1) return `${k === 'localPref' ? 'lp' : k} takes one value.`;
		input[k] = v.join(' ');
	}
	return input;
}

// The other way: a route's fields as one line, for the "add to the list" button.
export function routeLine(input: RouteInput): string {
	const parts = [input.prefix.trim()];
	const add = (keyword: string, value?: string) => {
		if (value?.trim()) parts.push(keyword, value.trim());
	};
	add('path', input.asPath);
	add('community', input.communities);
	add('lp', input.localPref);
	add('med', input.med);
	add('weight', input.weight);
	if (input.origin && input.origin !== 'igp') add('origin', input.origin);
	add('tag', input.tag);
	add('nh', input.nextHop);
	add('peer', input.peer);
	return parts.join(' ');
}
