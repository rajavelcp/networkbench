// What the home page says and draws about an analyzed list: the findings worth showing, in the
// order of the lists and their entries.
import type { FilterList } from '../../lib/acl/cisco';
import type { AclResult } from '../../lib/acl/report';
import { seqWritten } from '../../lib/acl/words';

export type Analyzed = Extract<AclResult, { kind: 'analyzed' }>;

type Entry = FilterList['entries'][number];

export interface Shown {
	// The list's place in the configuration, as two lists can have the same name.
	at: number;
	list: FilterList;
	entry: Entry;
	finding: Analyzed['reports'][number]['findings'][number];
	tone: string;
}

const TONE: Record<string, string> = { shadowed: 'bad', rejected: 'bad', redundant: 'warn', unneeded: 'warn', unknown: 'none' };

// The deny at the end of every list, which no line of the configuration holds.
const implicit = (entry: Entry) => 'implicit' in entry && !!entry.implicit;

export const shownFindings = ({ parsed, reports }: Analyzed): Shown[] =>
	parsed.lists.flatMap((list, at) =>
		reports[at].findings.flatMap((finding, i) => {
			const entry = list.entries[i];
			return finding.status === 'ok' || implicit(entry) ? [] : [{ at, list, entry, finding, tone: TONE[finding.status] ?? 'none' }];
		}),
	);

// The lines written without a sequence number, with the one the router gives each.
export interface GivenNumber {
	line: number;
	seq: number;
}
export const givenNumbers = ({ parsed }: Analyzed): GivenNumber[] =>
	parsed.lists.flatMap((list) =>
		list.entries.filter((e) => !implicit(e) && e.line && !seqWritten(list, e.text, e.seq)).map((e) => ({ line: e.line, seq: e.seq })),
	);
