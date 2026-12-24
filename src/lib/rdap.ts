// RDAP, the JSON successor to WHOIS, shared by the WHOIS and ASN lookups. IANA's bootstrap files
// say which server holds each TLD, address block and AS number range.

import { type Family, parseSubnet } from './ip';
import { ServiceError, fetchJson } from './service';

export type VcardProperty = [string, Record<string, unknown>, string, unknown];

export interface Entity {
	handle?: string;
	roles?: string[];
	vcardArray?: [string, VcardProperty[]];
	publicIds?: { type: string; identifier: string }[];
	entities?: Entity[];
}

export interface RdapEvent {
	eventAction: string;
	eventDate: string;
}

// A record from a registry's RDAP server, or null when it has none (404). A failure is a
// ServiceError named after the server's host, so the page can say which server failed and how.
export async function rdap<T>(url: string): Promise<T | null> {
	try {
		return await fetchJson<T>(new URL(url).hostname, url, 10000, { headers: { accept: 'application/rdap+json' } });
	} catch (error) {
		if (error instanceof ServiceError && error.kind === 'http' && error.status === 404) return null;
		throw error;
	}
}

type Registry = 'dns' | 'ipv4' | 'ipv6' | 'asn';
const cache = new Map<Registry, Promise<[string[], string][]>>();

// Each service is a list of keys (TLDs, prefixes or AS ranges) and the server's base URL.
export function bootstrap(registry: Registry): Promise<[string[], string][]> {
	let services = cache.get(registry);
	if (!services) {
		// IANA by name, so a failure here is not blamed on the registry that was being looked for.
		services = fetchJson<{ services: [string[], string[]][] }>("IANA's list of RDAP servers", `https://data.iana.org/rdap/${registry}.json`, 10000)
			.then((data) =>
				data.services.map(([keys, urls]): [string[], string] => {
					const url = urls.find((u) => u.startsWith('https:')) ?? urls[0];
					return [keys, url.endsWith('/') ? url : `${url}/`];
				}),
			);
		cache.set(registry, services);
		// A failed download is not kept, so the next lookup tries again.
		services.catch(() => cache.delete(registry));
	}
	return services;
}

// Registries that run RDAP without listing it in IANA's bootstrap file, which ccTLDs need not do.
// Each is the registry's own server (Identity Digital runs the .me and .io registries, SWITCH
// runs .ch and .li), answers browsers (CORS) and returns 404 for names it does not hold. Checked
// 2026-11-16; the weekly host check looks each one up. IANA's list wins if it ever names one.
export const UNLISTED_DOMAIN_RDAP: Record<string, string> = {
	me: 'https://rdap.identitydigital.services/rdap/',
	io: 'https://rdap.identitydigital.services/rdap/',
	ch: 'https://rdap.nic.ch/',
	li: 'https://rdap.nic.ch/',
};

// The RDAP server for a TLD, or undefined when its registry offers none.
export async function domainServer(tld: string): Promise<string | undefined> {
	const name = tld.toLowerCase();
	for (const [tlds, url] of await bootstrap('dns')) if (tlds.some((t) => t.toLowerCase() === name)) return url;
	return UNLISTED_DOMAIN_RDAP[name];
}

// The server for the most specific block that holds an address.
export async function ipServer(address: bigint, family: Family): Promise<string | null> {
	let best = -1;
	let server: string | null = null;
	for (const [prefixes, url] of await bootstrap(family === 4 ? 'ipv4' : 'ipv6')) {
		for (const text of prefixes) {
			const block = parseSubnet(text);
			if (block && block.family === family && block.prefix > best && (address & block.netmask) === block.network) {
				best = block.prefix;
				server = url;
			}
		}
	}
	return server;
}

export async function asnServer(asn: number): Promise<string | null> {
	for (const [ranges, url] of await bootstrap('asn')) {
		for (const range of ranges) {
			const [start, end = start] = range.split('-').map(Number);
			if (asn >= start && asn <= end) return url;
		}
	}
	return null;
}

// The five regional registries, named from their RDAP server.
export function registryName(url: string): string {
	const host = new URL(url).hostname;
	const known: Record<string, string> = { arin: 'ARIN', ripe: 'RIPE NCC', apnic: 'APNIC', lacnic: 'LACNIC', afrinic: 'AFRINIC' };
	return Object.entries(known).find(([key]) => host.includes(key))?.[1] ?? host;
}

export const vcard = (entity: Entity | undefined, field: string) => entity?.vcardArray?.[1]?.find((p) => p[0] === field);

export const vcardText = (entity: Entity | undefined, field: string) => {
	const value = vcard(entity, field)?.[3];
	return typeof value === 'string' ? value.replace(/^mailto:|^tel:/, '').trim() : '';
};

// The first entity with a role, looking at the top level before nested contacts.
export function findRole(entities: Entity[] = [], role: string): Entity | undefined {
	return entities.find((e) => e.roles?.includes(role)) ?? entities.map((e) => findRole(e.entities, role)).find(Boolean);
}

// RIPE's RDAP lists an object's maintainers (mnt-by) with the registrant role, alongside the
// organization when there is one (often after it) and on their own when there is not. A maintainer
// is a handle, not a holder: its vCard name repeats the handle, which ends in -MNT by convention.
export function isMaintainer(entity: Entity): boolean {
	const handle = entity.handle?.toUpperCase() ?? '';
	return /-MNT$/.test(handle) || (!!handle && vcardText(entity, 'fn').toUpperCase() === handle);
}

// The holder of an address block or AS number: the first registrant that is not a maintainer.
export function holderOf(entities: Entity[] = []): Entity | undefined {
	const registrant = (list: Entity[]): Entity | undefined =>
		list.find((e) => e.roles?.includes('registrant') && !isMaintainer(e)) ?? list.map((e) => registrant(e.entities ?? [])).find(Boolean);
	return registrant(entities);
}

export interface Remark {
	title?: string;
	description?: string[];
}

// The lines of a record's untitled remarks, at most `max` of them, with "…" when some are left
// out. RIPE puts the descr and remarks attributes there as one list, without saying which is which.
export function remarkLines(remarks: Remark[] = [], max = 5): string[] {
	const lines = remarks.filter((r) => !r.title).flatMap((r) => r.description ?? []).map((l) => l.trim()).filter(Boolean);
	return lines.length > max ? [...lines.slice(0, max), '…'] : lines;
}

export const redacted =(value: string) => !value || /redact|privacy|not disclosed|withheld|data protected/i.test(value);

export const day = (iso?: string) => iso?.slice(0, 10) ?? '';

export function relative(iso: string, now = Date.now()): string {
	const days = Math.round((Date.parse(iso) - now) / 86400000);
	const span = Math.abs(days);
	const words = span >= 730 ? `${Math.floor(span / 365)} years` : span >= 60 ? `${Math.floor(span / 30)} months` : `${span} days`;
	return days >= 0 ? `in ${words}` : `${words} ago`;
}
