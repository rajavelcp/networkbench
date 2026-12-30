// One list of the ACL analyzer: its lines with what was found, its clean-up and its test.

import type { AclEntry, FilterList, PrefixListEntry } from '../../lib/acl/cisco';
import type { SampleTry } from '../../lib/acl/examples';
import type { ListReport } from '../../lib/acl/report';
import { EMPTY_LIST, blocksDiscovery, explain, seqList } from '../../lib/acl/words';
import { checkbox, copyButton, make, makeButton, scrollRegion, tableFrame } from '../../lib/dom';
import { findingBadge } from '../../lib/findings';
import { curly } from '../../lib/quotes';
import { packetTester, routeTester } from './testers';
import { kindLabel, shortText } from './words';

type Entry = AclEntry | PrefixListEntry;
const isImplicit = (entry: Entry) => 'implicit' in entry && !!entry.implicit;

// Cisco's Nexus guides do not agree on which neighbor discovery messages pass unasked.
const nexusDiscovery = (list: FilterList, entry: Entry) =>
	list.kind === 'acl' && list.platform === 'nxos' && list.family === 6 && entry.action === 'permit'
		? ' Cisco’s Nexus guides differ on this line: the 7000 guide has it, the Nexus 9000 6.x guide does not. Write it in the list if you need it.'
		: '';

// What was found about a line, then what else there is to know of it.
function findingCell(list: FilterList, entry: Entry, finding: ListReport['findings'][number], blocked: string | undefined) {
	const what = make('td', 'what');
	if (finding.status !== 'ok') what.append(findingBadge(finding.status), ' ');
	else if ('conditions' in entry && entry.conditions.length) what.append(make('span', 'badge', 'Conditional'), ' ');
	const added = `Added by the router without showing it${list.kind === 'acl' && entry.action === 'permit' ? ': lets neighbor discovery through' : ''}.${
		list.family === 6 && entry.action === 'deny' ? ' It also drops router solicitations and advertisements that no line above permits.' : ''
	}`;
	what.append(isImplicit(entry) ? ('empty' in entry && entry.empty ? EMPTY_LIST : added + nexusDiscovery(list, entry)) : explain(list, entry, finding));
	for (const note of entry.notes) what.append(make('span', `line-note ${note.level === 'note' ? 'aside' : note.level}`, curly(note.message)));
	if (blocked) what.append(make('span', 'line-note bad', curly(blocked)));
	if (list.kind === 'prefix-list') {
		const { lo, hi, problem } = entry as PrefixListEntry;
		if (!problem) what.append(make('span', 'line-note', lo === hi ? `Matches /${lo} only.` : `Matches /${lo} to /${hi}.`));
	}
	return what;
}

// `cleanUp`: works out the list without its redundant and unneeded lines, or why it cannot;
// undefined when another list's clean-up took its place.
export function listSection(
	list: FilterList,
	report: ListReport,
	index: number,
	tries: SampleTry[],
	cleanUp: (index: number) => Promise<{ removed: number[]; text: string } | string | undefined>,
) {
	const neighborDiscovery = new Map(report.neighborDiscovery);
	const body: HTMLTableRowElement[] = [];
	const rows = list.entries.map((entry, i) => {
		const finding = report.findings[i];
		const blocked = neighborDiscovery.get(i);
		const hasFinding = String(finding.status !== 'ok' || entry.notes.length > 0 || !!blocked);
		if ('remark' in entry && entry.remark !== undefined) {
			for (const text of entry.remark.split('\n')) {
				const remark = make('tr', 'remark', make('td', ''), make('td', 'mono', `remark ${text}`), make('td', ''));
				remark.dataset.finding = hasFinding;
				body.push(remark);
			}
		}
		const implicit = isImplicit(entry);
		const row = make(
			'tr',
			`${finding.status}${implicit ? ' implicit' : ''}`,
			make('td', 'num', implicit ? '' : String(entry.seq)),
			make('td', 'mono', shortText(list, entry)),
			findingCell(list, entry, finding, blocked && blocksDiscovery(blocked)),
		);
		row.dataset.finding = hasFinding;
		body.push(row);
		return row;
	});

	const { box: toggle, label: onlyFindings } = checkbox('Only lines with findings');
	toggle.addEventListener('change', () => {
		for (const row of body) row.hidden = toggle.checked && row.dataset.finding !== 'true';
	});

	const cleanArea = make('div', 'clean-area');
	const cleanButton = makeButton('btn-quiet', 'Clean up', async () => {
		cleanButton.disabled = true;
		cleanButton.textContent = 'Working…';
		const cleaned = await cleanUp(index);
		cleanButton.disabled = false;
		cleanButton.textContent = 'Clean up';
		if (cleaned === undefined) return;
		cleanArea.replaceChildren(typeof cleaned === 'string' ? make('p', 'note bad', cleaned) : cleanedList(list, cleaned));
	});
	cleanButton.title = 'Remove the redundant and unneeded lines, keeping every result the same';
	const removable = report.findings.some((f) => f.status === 'redundant' || f.status === 'unneeded');

	const section = make(
		'section',
		'list-report',
		make(
			'div',
			'list-head',
			make('h2', '', list.name),
			make('span', 'badge', kindLabel(list)),
			make('span', 'muted', `from line ${list.line}`),
			make('span', 'list-tools', onlyFindings, removable && cleanButton),
		),
		tableFrame('entries', [make('th', 'num', 'Seq'), 'Line', 'Finding'], body),
		cleanArea,
		list.kind === 'acl' ? packetTester(list, rows, tries) : routeTester(list, rows, tries),
	);
	section.id = `list-${index}`;
	return section;
}

function cleanedList(list: FilterList, { removed, text }: { removed: number[]; text: string }) {
	return make(
		'div',
		'cleaned',
		make(
			'div',
			'head-row',
			make('p', 'muted', `Without ${seqList(list, removed)}, every packet or route gets the same answer as before. Shadowed lines are kept for you to look at.${list.entries.some((e) => e.rejected) ? ' Lines the router rejects are left out too.' : ''}`),
			copyButton(() => text),
		),
		scrollRegion(make('pre', 'output', text), `${list.name}, cleaned up`),
	);
}
