// The cloud row of IP WHOIS: the cloud, service and region an address is listed under, from
// the providers' own lists. The lists are on this site, so the address is compared in the browser.

import { make } from '../../lib/dom';
import { CLOUDS, type CloudId, type CloudList, describeMatch, findRange, isHost, parseList, rangesInside } from '../../lib/cloud-ranges';
import type { Subnet } from '../../lib/ip';
import { fetchText } from '../../lib/service';

const lists = new Map<CloudId, Promise<CloudList>>();

// Each list is loaded once a page; one that failed is asked for again with the next lookup.
function listOf(cloud: CloudId): Promise<CloudList> {
	const known = lists.get(cloud);
	if (known) return known;
	const list = fetchText('This site', CLOUDS[cloud].path, 10000).then(parseList);
	lists.set(cloud, list);
	list.catch(() => lists.delete(cloud));
	return list;
}

async function answer(cloud: CloudId, subnet: Subnet): Promise<Node | null> {
	const { name, noun } = CLOUDS[cloud];
	const list = await listOf(cloud);
	const detail = (text: string) => make('small', 'muted', `\n${text} (${name}’s list of ${list.published})`);
	const match = findRange(list, subnet);
	if (match) return make('span', '', describeMatch(cloud, match), detail(`Listed as ${match.prefix}`));
	const inside = isHost(subnet) ? 0 : rangesInside(list, subnet);
	if (!inside) return null;
	const ranges = inside === 1 ? 'One listed range' : `${inside.toLocaleString('en')} listed ranges`;
	return make('span', '', `Partly ${name}`, detail(`${ranges} inside it. Look up a single address for its ${noun ? 'service and ' : ''}region`));
}

// The row, or none when no provider lists the address. A list that did not load is said, as
// no row would otherwise read as "not in a cloud".
export async function cloudRow(subnet: Subnet): Promise<[string, Node, string][]> {
	const clouds = Object.keys(CLOUDS) as CloudId[];
	const failed: string[] = [];
	const answers = await Promise.all(
		clouds.map((cloud) =>
			answer(cloud, subnet).catch((error) => {
				console.error(`The ${cloud} ranges failed to load`, error);
				failed.push(CLOUDS[cloud].name);
				return null;
			}),
		),
	);
	const found = answers.filter((node) => node !== null);
	if (!found.length && failed.length) found.push(make('span', 'muted', `Not checked: the list for ${new Intl.ListFormat('en').format(failed)} did not load`));
	return found.length ? [['Cloud', make('span', '', ...found.flatMap((node, i) => [i ? '\n' : '', node])), 'plain']] : [];
}
