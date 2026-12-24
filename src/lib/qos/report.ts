// What the QoS policy analyzer page asks its worker for, and what it gets back. Kept apart from
// the worker so the tests can call it directly. The configuration comes back whole, so the page
// can classify packets itself: one packet is quick, and the tester follows typing.
import type { PlatformChoice } from '../platform';
import { refusal } from '../vendor';
import { type QosAnalysis, analyzeQos } from './analyze';
import { type CheckReport, type HardwareChoice, checkPolicies } from './checks';
import { type QosConfig, parseQos } from './cisco';

export interface QosRequest {
	text: string;
	platform: PlatformChoice;
	// For IOS-XE, the platform family whose document the checks follow; not known until chosen.
	hardware?: HardwareChoice | null;
}

export type QosResult = { kind: 'analyzed'; config: QosConfig; analysis: QosAnalysis; checks: CheckReport } | { kind: 'refused'; message: string } | { kind: 'error'; message: string };

export function handle(request: QosRequest): QosResult {
	const refused = refusal(request.text, request.platform);
	if (refused) return { kind: 'refused', message: refused };
	const config = parseQos(request.text, request.platform);
	return { kind: 'analyzed', config, analysis: analyzeQos(config), checks: checkPolicies(config, request.hardware ?? null) };
}
