// The result of the route lookup: the answer in a sentence, where the packet leaves, why, and
// every route that holds the address.
import { focusableTable, make } from '../../lib/dom';
import { capital } from '../../lib/format';
import type { Answer, Path, Row, Verdict } from '../../lib/route/lookup';

const BADGES: Record<Verdict, [string, string]> = {
	forward: ['Forwarded', 'ok'],
	connected: ['Connected', 'ok'],
	own: ['The device itself', 'ok'],
	drop: ['Dropped', 'bad'],
	none: ['No route', 'bad'],
	unknown: ['Cannot tell', 'warn'],
};

const badge = ({ verdict, sure }: Answer) =>
	sure || verdict === 'unknown' ? make('span', `badge ${BADGES[verdict][1]}`, BADGES[verdict][0]) : make('span', 'badge warn', 'Not certain');

const lineText = (line: number) => `line ${line}`;

function pathRow({ end, nextHop, port, through, reason }: Path) {
	const cells: [string, string][] = [
		['Next hop', nextHop ?? 'none'],
		['Interface', port ?? 'not known'],
		['Found by', end === 'unknown' ? reason : through.length ? through.join(', then ') : 'named in the route'],
	];
	return make('tr', '', ...cells.map(([label, text], i) => {
		const td = make('td', i < 2 ? 'mono' : '', text);
		td.dataset.label = label;
		return td;
	}));
}

function routeRow({ prefix, source, hops, used, result, line }: Row) {
	const cell = (label: string, className: string, ...content: (string | Node)[]) => {
		const td = make('td', className, make('span', '', ...content));
		td.dataset.label = label;
		return td;
	};
	return make(
		'tr',
		used ? 'current' : '',
		cell('Route', 'mono', prefix),
		cell('Source', '', source),
		cell('Next hop', 'mono', ...hops.flatMap((hop, i) => (i ? [make('br'), hop] : [hop]))),
		cell('Result', '', result, make('span', 'at', ` ${lineText(line)}`)),
	);
}

export function answerSections(answer: Answer): Node[] {
	const { headline, paths, doubts, notes, why, rows, verdict } = answer;
	const shown = verdict === 'forward' || (verdict === 'unknown' && paths.length > 1);
	return [
		make('section', 'block', make('h2', 'verdict', badge(answer), ` ${headline}`), ...doubts.map((doubt) => make('p', 'note warn', doubt)), ...notes.map((note) => make('p', 'note', note))),
		shown && paths.length ? make('section', 'block', make('h2', '', 'Where it leaves'), focusableTable('Where it leaves', 'stack paths', ['Next hop', 'Interface', 'Found by'], paths.map(pathRow))) : '',
		why.length ? make('section', 'block', make('h2', '', 'Why'), make('ul', 'why', ...why.map((each) => make('li', '', capital(each))))) : '',
		rows.length ? make('section', 'block', make('h2', '', 'Routes that hold this address, longest first'), focusableTable('Routes that hold this address', 'stack holds', ['Route', 'Source', 'Next hop', 'Result'], rows.map(routeRow))) : '',
	].filter((node): node is HTMLElement => node !== '');
}
