// How a line and a list are named on the ACL analyzer's page.

import type { AclEntry, FilterList, PrefixListEntry } from '../../lib/acl/cisco';

// The line as shown in the table: without "access-list 10", "ip prefix-list NAME" or a leading
// sequence number, which have their own column.
export function shortText(list: FilterList, entry: AclEntry | PrefixListEntry): string {
	return list.kind === 'prefix-list'
		? entry.text.replace(/^ip(v6)?\s+prefix-list\s+\S+\s+/i, '').replace(/^seq\s+\d+\s+/i, '')
		: entry.text.replace(/^access-list\s+\d+\s+/i, '').replace(/^(sequence\s+)?\d+\s+/i, '');
}

export function kindLabel(list: FilterList): string {
	if (list.kind === 'prefix-list') return `IPv${list.family} prefix-list`;
	return list.family === 6 ? 'IPv6 ACL' : `IPv4 ${list.type} ACL`;
}
