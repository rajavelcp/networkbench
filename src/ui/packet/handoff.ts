// The packet decoder's links to the other tools. They open a new tab, so the capture here stays as
// it is.

import { make, newTabLink } from '../../lib/dom';
import type { Packet } from '../../lib/packet';
import type { Node as FilterNode, Result as FilterResult } from '../../lib/packet-filter';
import { capital, pluralCount } from '../../lib/format';
import { aclLink, captureLink, filterFlows, packetFlows, qosLink } from '../../lib/packet-handoff';

// A packet's links to the capture builder, the ACL analyzer's packet test and the QoS analyzer's:
// for its packet, or for the outer and the inner one of a tunnel, never choosing between them; and
// what each cannot say.
export function toolLinks(packet: Packet): Node[] {
	const flows = packetFlows(packet).map((f) => ({ ...f, which: f.role || 'outer' }));
	if (!flows.length) return [];
	const tunnel = flows.length > 1;
	const links = [
		...flows.map((f) => newTabLink(tunnel ? `Capture the ${f.which} conversation` : 'Capture this conversation', captureLink([f.flow]))),
		...flows.flatMap((f) => (f.acl ? [newTabLink(tunnel ? `Test the ${f.which} packet against an ACL` : 'Test against an ACL', aclLink(f.acl))] : [])),
		...flows.flatMap((f) => (f.acl ? [newTabLink(tunnel ? `Classify the ${f.which} packet with a QoS policy` : 'Classify with a QoS policy', qosLink(f.acl))] : [])),
	];
	const notes = flows.flatMap((f) =>
		[...f.notes, ...(f.aclReason ? [f.aclReason] : [])].map((note) => make('p', 'hint handoff-note', tunnel ? `${capital(f.which)}: ${note}` : note)),
	);
	return [make('p', 'handoff', ...links), ...notes];
}

// Fills the line under the display filter: a link to capture what it shows on a device, or why
// there is none. `results`: what the filter said of each packet here.
export function showFilterCapture(line: HTMLElement, filter: FilterNode | null, results: (FilterResult | null)[]) {
	line.replaceChildren();
	line.hidden = !filter;
	if (!filter) return;
	const flows = filterFlows(filter);
	line.className = flows.ok ? 'filter-capture' : 'filter-capture hint';
	if (!flows.ok) {
		line.textContent = `No capture commands for this filter: ${flows.reason}`;
		return;
	}
	line.append(newTabLink('Capture what this filter shows', captureLink(flows.flows)), ` as ${pluralCount(flows.flows.length, 'flow')} in the capture builder.`);
	// A capture filter on a device reads the outer header; the display filter reads them all.
	const deeper = results.filter((r) => r?.match && r.hits.some((h) => h.role === 'inner' || h.role === 'quoted')).length;
	if (deeper)
		line.append(
			` ${deeper === 1 ? 'One packet here matches' : `${deeper} packets here match`} in an inner or quoted header; a capture filter on a device reads the outer header, so it may not catch ${deeper === 1 ? 'it' : 'them'}.`,
		);
}
