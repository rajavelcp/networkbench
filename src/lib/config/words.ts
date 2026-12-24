// The words the config reference audit's page prints for its findings, and the same findings as
// plain text. Kept out of the page's script so the tests can check them.
import type { Audit, FindingKind } from './references';

export const TYPE_LABELS: Record<FindingKind, string> = {
	missing: 'Missing',
	case: 'Different case',
	'wrong-kind': 'Wrong kind',
	vxlan: 'VXLAN',
	unused: 'Unused',
	'possibly-used': 'Possibly used',
};

export const NO_FINDINGS = 'Every reference this tool reads points at an object that exists, every object is used, and nothing else was found.';

// Every finding as plain text, a line each, for a change ticket or a review.
export function findingsText(audit: Audit, text: string): string {
	const lines = text.split(/\r?\n/);
	return audit.findings.length
		? audit.findings.map((f) => `Line ${f.line} (${TYPE_LABELS[f.type]}): “${lines[f.line - 1]?.trim() ?? f.text}”: ${f.message}`).join('\n')
		: NO_FINDINGS;
}
