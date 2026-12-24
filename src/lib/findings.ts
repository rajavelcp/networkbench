// The badges the ACL analyzer and the route policy simulator put beside a line or a sequence
// with a finding. The analyzer calls a line it could not read "unknown", the simulator "not
// analyzed"; both show "Not analyzed".
import type { Status as LineStatus } from './acl/analyze';
import { make } from './dom';
import type { ListLineFinding, SequenceStatus } from './policy/analyze';

export type FindingStatus = Exclude<LineStatus | SequenceStatus | ListLineFinding['status'], 'ok'>;

// The label and the badge's class (tools.css).
export const FINDING_BADGES: Record<FindingStatus, [label: string, cls: string]> = {
	never: ['Never matches', 'bad'],
	shadowed: ['Shadowed', 'bad'],
	redundant: ['Redundant', 'warn'],
	unneeded: ['Unneeded', 'warn'],
	unknown: ['Not analyzed', ''],
	'not analyzed': ['Not analyzed', ''],
	rejected: ['Rejected by the router', 'bad'],
};

// The badge for a finding; `label` replaces its usual label, to add the address family, say.
export function findingBadge(status: FindingStatus, label = FINDING_BADGES[status][0]) {
	return make('span', `badge ${FINDING_BADGES[status][1]}`, label);
}
