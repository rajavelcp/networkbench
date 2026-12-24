// What the config reference audit page asks its worker for, and what it gets back. Kept apart
// from the worker so the tests can call it directly.
import type { PlatformChoice } from '../platform';
import { refusal } from '../vendor';
import { type Audit, audit } from './references';
import { type RemovalPlan, planRemoval } from './removal';

export interface AuditRequest {
	text: string;
	platform: PlatformChoice;
}

export type AuditResult = { kind: 'audited'; audit: Audit; removal: RemovalPlan } | { kind: 'refused'; message: string } | { kind: 'error'; message: string };

export function handle(request: AuditRequest): AuditResult {
	const refused = refusal(request.text, request.platform);
	if (refused) return { kind: 'refused', message: refused };
	const result = audit(request.text, request.platform);
	return { kind: 'audited', audit: result, removal: planRemoval(request.text, result) };
}
