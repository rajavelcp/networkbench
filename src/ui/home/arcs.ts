// The arcs beside the home page's code: from each line that never matches back to the lines that
// take its traffic.
import { svg } from '../../lib/svg';
import type { Shown } from './findings';

const dot = (x: number, y: number, tone: string) => svg('circle', { cx: x, cy: y, r: '2.5', class: tone });

// An arc for each line that takes traffic from each line that loses it.
function arcs(shown: Shown[], middle: (line: number) => number, end: number): SVGElement[] {
	return shown.flatMap(({ list, entry, finding, tone }) =>
		finding.by.flatMap((b, k) => {
			const to = list.entries[b];
			if (!to?.line) return [];
			const y = middle(entry.line);
			const y2 = middle(to.line);
			const x = Math.max(end - 6 - (k + 1) * 12 - Math.min(Math.abs(entry.line - to.line), 6) * 6, 2);
			return [svg('path', { d: `M ${end} ${y} C ${x} ${y}, ${x} ${y2}, ${end} ${y2}`, class: tone }), dot(end, y2, tone)];
		}),
	);
}

// With many findings, one bracket per line that takes traffic, with a tick at each line it takes
// it from, in place of an arc each.
function brackets(shown: Shown[], middle: (line: number) => number, end: number): SVGElement[] {
	const found = new Map<string, { tone: string; to: number; from: number[] }>();
	for (const { at, list, entry, finding, tone } of shown) {
		for (const b of finding.by) {
			const to = list.entries[b];
			if (!to?.line) continue;
			const id = `${at} ${to.line} ${tone}`;
			const bracket = found.get(id) ?? { tone, to: middle(to.line), from: [] };
			bracket.from.push(middle(entry.line));
			found.set(id, bracket);
		}
	}
	return [...found.values()].flatMap(({ tone, to, from }, n) => {
		const ys = [to, ...from];
		const x = Math.max(end - 10 - (n % 4) * 5, 2);
		const ticks = ys.map((y) => `M ${x} ${y} H ${end}`).join(' ');
		return [svg('path', { d: `M ${x} ${Math.min(...ys)} V ${Math.max(...ys)} ${ticks}`, class: tone }), dot(end, to, tone)];
	});
}

// `row` is the height of a line of the code.
export function drawArcs(layer: Element, shown: Shown[], row: number, many: boolean) {
	// Arcs end a little left of the code, so the dots stay clear of its first character.
	const end = layer.getBoundingClientRect().width - 7;
	const middle = (line: number) => (line - 0.5) * row;
	layer.classList.toggle('many', many);
	layer.replaceChildren(...(many ? brackets : arcs)(shown, middle, end));
}
