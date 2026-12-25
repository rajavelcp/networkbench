// What the link config checker's page asks its worker for, and what it gets back. Kept apart from
// the worker so the tests can call it directly.
import type { Platform, PlatformChoice } from '../platform';
import { refusal } from '../vendor';
import { interfaceName } from '../config/references';
import { type Comparison, compareLink } from './compare';
import { guessPair, ports } from './pair';
import { type Device, bundleOf, readDevice, strayLine } from './read';
import { masked } from './secret';

export interface LinkRequest {
	a: string;
	b: string;
	platformA: PlatformChoice;
	platformB: PlatformChoice;
	// The interfaces the visitor chose, or '' to have them found.
	portA: string;
	portB: string;
}

export interface Port {
	id: string;
	label: string;
}

export interface EndReport {
	name: string;
	platform: Platform;
	sure: boolean;
	ports: Port[];
	// The interface compared, or '' when none was chosen or found.
	port: string;
	portName: string;
}

export type LinkResult =
	| { kind: 'compared'; a: EndReport; b: EndReport; found: string; comparison: Comparison | null }
	| { kind: 'refused'; message: string }
	| { kind: 'error'; message: string };

function portList(d: Device): Port[] {
	return ports(d).map((i) => {
		const bundle = i.kind === 'physical' ? bundleOf(i) : null;
		return { id: i.id, label: bundle ? `${i.name} (in port-channel ${bundle.group})` : i.name };
	});
}

export function handle(request: LinkRequest): LinkResult {
	const refused = refusal(request.a, request.platformA, 'End A') || refusal(request.b, request.platformB, 'End B');
	if (refused) return { kind: 'refused', message: refused };
	for (const [text, end] of [[request.a, 'End A'], [request.b, 'End B']]) {
		const stray = strayLine(text);
		if (stray) return { kind: 'error', message: `${end} has “${masked(stray.text)}” on line ${stray.line} without the spaces that put it under its interface, so this tool cannot tell which lines belong together. Paste the output of “show running-config” as the device prints it.` };
	}
	const [da, db] = [readDevice(request.a, request.platformA, 'a'), readDevice(request.b, request.platformB, 'b')];
	// Two devices with one name, or one paste twice, would make every sentence unclear.
	if (da.name === db.name) {
		da.name = `${da.name} (end A)`;
		db.name = `${db.name} (end B)`;
	}
	const valid = (d: Device, port: string) => (port && d.interfaces.has(interfaceName(port)) ? interfaceName(port) : '');
	let [a, b] = [valid(da, request.portA), valid(db, request.portB)];
	let found = '';
	if (!a && !b) {
		const guess = guessPair(da, db);
		if (guess) ({ a, b, why: found } = guess);
	}
	const end = (d: Device, port: string): EndReport => ({ name: d.name, platform: d.platform, sure: d.sure, ports: portList(d), port, portName: d.interfaces.get(port)?.name ?? '' });
	return { kind: 'compared', a: end(da, a), b: end(db, b), found, comparison: a && b ? compareLink(da, a, db, b) : null };
}
