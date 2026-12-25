// What the config remediation page asks its worker for, and what it gets back. Kept apart from
// the worker so the tests can call it directly.
import { type PlatformChoice, readPlatform } from '../platform';
import { WHY_BROKEN, brokenLine } from '../link/read';
import { refusal } from '../vendor';
import { type Remediation, type ScriptLine, remediate, rows } from './remediate';

export interface RemediationRequest {
	running: string;
	intended: string;
	platform: PlatformChoice;
}

export type RemediationResult =
	| { kind: 'done'; fix: Remediation; lines: ScriptLine[]; undo: Remediation; undoLines: ScriptLine[] }
	| { kind: 'refused'; message: string }
	// Nothing in the paste tells the platform, and the commands depend on it: the visitor chooses.
	| { kind: 'choose'; message: string }
	| { kind: 'error'; message: string };

export function handle(request: RemediationRequest): RemediationResult {
	const refused =
		refusal(request.running, request.platform, 'The running configuration') || refusal(request.intended, request.platform, 'The intended configuration');
	if (refused) return { kind: 'refused', message: refused };
	// A line that lost its section, or a list that was cut, would be read as gone, and removed.
	for (const [text, side] of [[request.running, 'running'], [request.intended, 'intended']]) {
		const broken = brokenLine(text);
		if (broken) return { kind: 'error', message: `The ${side} configuration has “${broken.text}” on line ${broken.line} ${WHY_BROKEN[broken.why]}` };
	}
	const fix = remediate(request.running, request.intended, request.platform);
	if (request.platform === 'auto' && fix.text && !readPlatform(`${request.running}\n${request.intended}`).sure) {
		return { kind: 'choose', message: 'No line here tells IOS-XE from NX-OS, and the commands differ. Which platform is it?' };
	}
	const undo = remediate(request.intended, request.running, fix.platform);
	return { kind: 'done', fix, lines: rows(fix.blocks, fix.platform), undo, undoLines: rows(undo.blocks, undo.platform) };
}
