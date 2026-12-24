// The registration section of IP WHOIS: who holds an address block or AS number, from the regional
// registry over RDAP.

import { facts, make, outsideLink, rawResponse, retryButton } from '../../lib/dom';
import type { Family } from '../../lib/ip';
import { type Entity, type RdapEvent, type Remark, asnServer, day, findRole, holderOf, ipServer, rdap, redacted, registryName, relative, remarkLines, vcard, vcardText } from '../../lib/rdap';
import { describeFailure } from '../../lib/service';
import { prefixLines, regionName } from './shared';

interface Registration {
	handle?: string;
	name?: string;
	type?: string;
	country?: string;
	startAddress?: string;
	endAddress?: string;
	startAutnum?: number;
	endAutnum?: number;
	cidr0_cidrs?: { v4prefix?: string; v6prefix?: string; length: number }[];
	events?: RdapEvent[];
	entities?: Entity[];
	remarks?: Remark[];
}

const countryName = (code: string) => {
	const name = regionName(code.toUpperCase());
	return name ? `${name} (${code.toUpperCase()})` : code;
};

// Who an address block or AS number is registered to: IP and AS WHOIS, from the regional
// registry over RDAP. Failures stay inside the section so the routing data still shows.
// "Try again" fills the same section, which the filter chips already hold.
export async function registrationSection(resource: { address: bigint; family: Family; path: string } | { asn: number }, section = make('section')): Promise<HTMLElement> {
	section.replaceChildren(make('h2', '', 'Registration'));
	section.dataset.filter = 'registration';
	try {
		const [server, path] =
			'asn' in resource
				? [await asnServer(resource.asn), `autnum/${resource.asn}`]
				: [await ipServer(resource.address, resource.family), resource.path];
		const data = server ? await rdap<Registration>(`${server}${path}`) : null;
		if (!server || !data) {
			section.append(make('p', 'note', 'None of the regional registries has a record of it.'));
			return section;
		}

		const event = (action: string) => data.events?.find((e) => e.eventAction === action)?.eventDate;
		const holder = holderOf(data.entities);
		const owner = vcardText(holder, 'fn');
		const published = owner && !redacted(owner);
		const abuse = vcardText(findRole(data.entities, 'abuse'), 'email');
		const country = data.country || ((vcard(holder, 'adr')?.[1]?.cc as string | undefined) ?? '');

		const rows: [string, string | Node, string?][] = [];
		// LACNIC names a network by its range or number, and RIPE uses the range as the handle,
		// which repeat what the Range row says.
		const repeats = (value?: string) => !value || value.includes(' ') || /^\d+$/.test(value);
		if (!repeats(data.name)) rows.push(['Name', data.name!]);
		if (!repeats(data.handle) && data.handle !== data.name) rows.push(['Handle', data.handle!]);
		if (data.startAddress && data.endAddress) {
			const blocks = (data.cidr0_cidrs ?? []).map((c) => `${c.v4prefix ?? c.v6prefix}/${c.length}`);
			rows.push(['Range', make('span', '', `${data.startAddress} – ${data.endAddress}`, blocks.length ? '\n' : '', blocks.length ? prefixLines(blocks) : '')]);
		}
		if (data.startAutnum !== undefined && data.endAutnum !== undefined && data.startAutnum !== data.endAutnum)
			rows.push(['Block', `AS${data.startAutnum} – AS${data.endAutnum}`]);
		if (data.type) rows.push(['Type', data.type, 'plain']);
		rows.push(['Holder', published ? owner : make('span', 'muted', 'Not published'), 'plain']);
		// Without a holder, the record's description often names the network's operator (a RIPE
		// descr line); it is shown as the registry gives it, not as the holder.
		const remarks = published ? [] : remarkLines(data.remarks);
		if (remarks.length) rows.push(['Remarks', remarks.join('\n'), 'plain']);
		if (country) rows.push(['Country', countryName(country), 'plain']);
		const registered = event('registration');
		const changed = event('last changed');
		if (registered) rows.push(['Registered', make('span', '', day(registered), make('small', 'muted', `  ${relative(registered)}`))]);
		if (changed) rows.push(['Last changed', day(changed)]);
		if (abuse) rows.push(['Abuse contact', abuse]);

		rows.push(['Registry', make('span', '', registryName(server), '  ', outsideLink('raw RDAP', `${server}${path}`)), 'plain']);
		section.append(facts(rows), rawResponse(data));
	} catch (error) {
		console.error('RDAP lookup failed', error);
		section.append(make('p', 'note warn', `The registration details are missing. ${describeFailure(error)} `, retryButton(() => registrationSection(resource, section))));
	}
	return section;
}
