// What the config remediation page asks its worker for, and what it gets back. Kept apart from
// the worker so the tests can call it directly.
import { type PlatformChoice, readPlatform } from '../platform';
import { strayLine } from '../link/read';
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
	// Without the indentation the lines of a section would be read as gone from it, and removed.
	for (const [text, side] of [[request.running, 'running'], [request.intended, 'intended']]) {
		const stray = strayLine(text);
		if (stray) return { kind: 'error', message: `The ${side} configuration has “${stray.text}” on line ${stray.line} without the spaces that put it under its interface, so this tool cannot tell which lines belong together. Paste the output of “show running-config” as the device prints it.` };
	}
	const fix = remediate(request.running, request.intended, request.platform);
	if (request.platform === 'auto' && fix.text && !readPlatform(`${request.running}\n${request.intended}`).sure) {
		return { kind: 'choose', message: 'No line here tells IOS-XE from NX-OS, and the commands differ. Which platform is it?' };
	}
	const undo = remediate(request.intended, request.running, fix.platform);
	return { kind: 'done', fix, lines: rows(fix.blocks, fix.platform), undo, undoLines: rows(undo.blocks, undo.platform) };
}
