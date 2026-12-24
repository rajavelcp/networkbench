// The prefix calculator's summary as Cisco config: a prefix-list, or an object group for an ACL.
// Tests: tests/prefix-config.test.ts, which read the lines back with the ACL analyzer.
//
// Prefix-list: "ip prefix-list NAME seq N permit PREFIX [le N]" (ipv6 for IPv6), the same on IOS-XE
// and NX-OS. Without le a line matches that exact prefix only.
// IOS-XE groups: "object-group network" takes a netmask, not a wildcard; "object-group v6-network"
// (from 16.11.1) takes a prefix. Group names must be unique across both.
// NX-OS groups: "object-group ip address" and "object-group ipv6 address" take prefixes.
// Names: NX-OS allows 63 characters for a prefix-list and 64 for a group.

import { type Prefix, cidr, formatAddress, maskFromPrefix } from './ip';

export const CONFIG_FORMATS = ['prefix-list', 'ios-group', 'nxos-group'] as const;
export type ConfigFormat = (typeof CONFIG_FORMATS)[number];

export const isConfigFormat = (value: string): value is ConfigFormat => (CONFIG_FORMATS as readonly string[]).includes(value);

export const DEFAULT_NAME = 'PREFIXES';
// Room for V6_SUFFIX within the 63 characters.
export const MAX_NAME = 60;
const V6_SUFFIX = '-V6';

// What is wrong with a name, or '' when it can be used.
export function nameFault(name: string): string {
	if (/^[a-z][\w.-]*$/i.test(name) && name.length <= MAX_NAME) return '';
	return `A name here is up to ${MAX_NAME} letters, digits, hyphens, underscores and dots, and starts with a letter.`;
}

const SEQ_STEP = 5;
const bitsOf = (p: Prefix) => (p.family === 4 ? 32 : 128);

function prefixList(prefixes: Prefix[], name: string, longer: boolean): string[] {
	const command = prefixes[0].family === 4 ? 'ip' : 'ipv6';
	return prefixes.map((p, i) => {
		// le has to be more than the prefix length, so a single address has none.
		const le = longer && p.prefix < bitsOf(p) ? ` le ${bitsOf(p)}` : '';
		return `${command} prefix-list ${name} seq ${(i + 1) * SEQ_STEP} permit ${cidr(p)}${le}`;
	});
}

function objectGroup(prefixes: Prefix[], name: string, format: 'ios-group' | 'nxos-group'): string[] {
	const v4 = prefixes[0].family === 4;
	const ios = format === 'ios-group';
	const member = (p: Prefix) => {
		const address = formatAddress(p.network, p.family);
		if (p.prefix === bitsOf(p)) return `host ${address}`;
		return ios && v4 ? `${address} ${formatAddress(maskFromPrefix(p.prefix, 32), 4)}` : cidr(p);
	};
	const kind = ios ? (v4 ? 'network' : 'v6-network') : v4 ? 'ip address' : 'ipv6 address';
	return [`object-group ${kind} ${name}`, ...prefixes.map((p) => `${ios ? ' ' : '  '}${member(p)}`)];
}

export interface PrefixConfig {
	text: string;
	notes: string[];
}

// `longer`: a prefix-list also matches the longer prefixes inside each one.
export function prefixConfig(prefixes: Prefix[], format: ConfigFormat, name: string, longer = false): PrefixConfig {
	const v4 = prefixes.filter((p) => p.family === 4);
	const v6 = prefixes.filter((p) => p.family === 6);
	const both = v4.length > 0 && v6.length > 0;
	const lines = [v4, v6].flatMap((family, i) => {
		if (!family.length) return [];
		const own = i === 1 && both ? name + V6_SUFFIX : name;
		return format === 'prefix-list' ? prefixList(family, own, longer) : objectGroup(family, own, format);
	});

	const notes: string[] = [];
	const list = format === 'prefix-list';
	if (list && !longer) notes.push('Each line matches a route for exactly that prefix. A smaller prefix the summary joined into it does not match, unless you turn on longer prefixes.');
	if (list && longer) notes.push('Each line also matches every longer prefix inside it, down to single addresses, whether or not it is in your list.');
	if (both) notes.push(`IPv4 and IPv6 need a ${list ? 'list' : 'group'} each, so the IPv6 one is named ${name}${V6_SUFFIX}.`);
	if (format === 'ios-group' && v6.length) notes.push('IPv6 object groups need IOS XE 16.11.1 or later.');
	notes.push(`Use a name that is not on the device yet: these lines would join a ${list ? 'list' : 'group'} that already has it.`);
	return { text: lines.join('\n'), notes };
}
