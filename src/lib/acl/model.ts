// An access list or prefix-list as the reader (cisco.ts) gives it to the analysis.
import type { Platform } from '../platform';
import type { Box, Family, Interval } from './space';

export type Action = 'permit' | 'deny';

export interface Note {
	level: 'warning' | 'note';
	message: string;
}

export interface AclEntry {
	// 1-based line in the pasted text; 0 for the lines every ACL has without showing them.
	line: number;
	text: string;
	seq: number;
	action: Action;
	// What the line matches, or null when it could not be analyzed (see problem).
	boxes: Box[] | null;
	problem?: string;
	// The router would refuse this line, so it is not part of the list at all.
	rejected?: boolean;
	// For a line that could not be analyzed: its protocol, when that much was read, so it can
	// still be ruled out for packets of other protocols.
	protocols?: Interval;
	// Options that narrow the match and are not modelled: the line matches at most its boxes.
	conditions: string[];
	// The DSCP or precedence option as written ("dscp ef"), when it is modelled in the boxes.
	dscp?: string;
	// Whether the line looks past the addresses and the protocol: ports, an ICMP type, established
	// or a service group. A fragment after the first carries none of these.
	layer4: boolean;
	// The line is not a permit or deny this tool can tell, so its action is not known either.
	unclear?: boolean;
	// log and log-input: the line is kept for its log messages even where it changes nothing else.
	logs: boolean;
	notes: Note[];
	// The remarks written before the line, one per row.
	remark?: string;
	implicit?: boolean;
	// The implicit line of a list without lines: it permits everything.
	empty?: boolean;
}

export interface Acl {
	kind: 'acl';
	name: string;
	family: Family;
	type: 'standard' | 'extended';
	line: number;
	// The line that opens a named ACL, as written; numbered ACLs have none.
	header?: string;
	platform: Platform;
	// Lines that set something for the whole list, such as "statistics per-entry", as written.
	settings: string[];
	// Remarks after the last line.
	endRemark?: string;
	// No line the router accepts. Applied to an interface, such a list permits everything (IOS-XE:
	// "IP Access List Overview"; Nexus 9000: "Configuring IP ACLs"), so there is no hidden deny.
	empty?: boolean;
	entries: AclEntry[];
}

export interface PrefixListEntry {
	line: number;
	text: string;
	seq: number;
	action: Action;
	network: bigint;
	length: number;
	// The prefix lengths matched: length alone, or the ge and le range.
	lo: number;
	hi: number;
	problem?: string;
	// The router would refuse this line, so it is not part of the list at all.
	rejected?: boolean;
	notes: Note[];
}

export interface PrefixList {
	kind: 'prefix-list';
	name: string;
	family: Family;
	line: number;
	entries: PrefixListEntry[];
}

export type FilterList = Acl | PrefixList;

export interface Parsed {
	platform: Platform;
	lists: FilterList[];
}
