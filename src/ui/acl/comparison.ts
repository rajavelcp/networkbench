// The comparison of two versions of the ACL analyzer's lists: for each list, the traffic that is
// newly permitted or denied, with the line that decides it in each version.
import { type AclComparison, type Change, type ListPairs, changeWords, comparisonText, leftOutWords, lineWords, verdict } from '../../lib/acl/compare';
import { copyButton, make } from '../../lib/dom';
import { names } from '../../lib/qos/words';

// Traffic lines shown before the rest goes behind "Show all".
const SHOWN = 6;

function trafficList(c: AclComparison, change: Change) {
	const { traffic, except } = changeWords(change, c.after.family);
	const lines = [...traffic.map((t) => make('li', '', make('code', '', t))), ...except.map((t) => make('li', '', 'except ', make('code', '', t)))];
	const list = make('ul', 'traffic', ...lines.slice(0, SHOWN));
	if (lines.length <= SHOWN) return [list];
	return [list, make('details', 'more', make('summary', '', `Show the other ${(lines.length - SHOWN).toLocaleString('en')}`), make('ul', 'traffic', ...lines.slice(SHOWN)))];
}

function changeRow(c: AclComparison, change: Change) {
	const permitted = change.now === 'permit';
	return make(
		'li',
		'change',
		make('p', '', make('span', `badge ${permitted ? 'warn' : 'bad'}`, permitted ? 'Now permitted' : 'Now denied')),
		...trafficList(c, change),
		make('p', 'by', `Before, ${permitted ? 'denied' : 'permitted'} by ${lineWords(c.before.entries[change.before])}. Now, ${permitted ? 'permitted' : 'denied'} by ${lineWords(c.after.entries[change.after])}.`),
	);
}

function comparisonSection(c: AclComparison) {
	const title = c.before.name === c.after.name ? c.after.name : `${c.before.name} and ${c.after.name}`;
	return make(
		'section',
		'compared',
		make('div', 'head-row', make('h2', '', title), copyButton(() => comparisonText(c), 'Copy as text')),
		make('p', c.changes.length || c.leftOut.length ? 'note' : 'note ok', verdict(c)),
		c.changes.length ? make('ul', 'changes', ...c.changes.map((change) => changeRow(c, change))) : null,
		c.leftOut.length ? make('ul', 'left-out', ...c.leftOut.map((l) => make('li', '', leftOutWords(c, l)))) : null,
	);
}

export function comparisonView(comparisons: AclComparison[], { removed, added, prefixLists }: Omit<ListPairs, 'pairs'>): HTMLElement[] {
	return [
		!comparisons.length && make('p', 'note', 'No access list is in both versions under the same name.'),
		...comparisons.map(comparisonSection),
		removed.length > 0 && make('p', 'note warn', `Only in the current version, so not compared: ${names(removed)}.`),
		added.length > 0 && make('p', 'note warn', `Only in the new version, so not compared: ${names(added)}.`),
		prefixLists && make('p', 'note', 'Prefix-lists are not compared.'),
	].filter((x) => x !== false);
}
