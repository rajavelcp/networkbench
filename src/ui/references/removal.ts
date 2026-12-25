// "Remove unused objects" on the config reference audit: commands in steps, the objects nothing uses
// first, then those only they used, and the original lines to put them back.

import { KIND_NAMES } from '../../lib/config/references';
import type { RemovalItem, RemovalPlan } from '../../lib/config/removal';
import { checkbox, make, outputBlock } from '../../lib/dom';
import { plural } from '../../lib/format';

// One step, and what to do for each of its objects.
function stepBlock(step: RemovalItem[], index: number) {
	const commands = step.flatMap((i) => i.commands ?? []).join('\n');
	const byCommand = step.some((i) => i.commands);
	const rollback = [...step].reverse().flatMap((i) => [...i.rollback, '!']).join('\n');
	const title = index === 0 ? 'Step 1: nothing uses these' : `Step ${index + 1}: only the objects of step ${index} use these`;
	return make(
		'div',
		'step',
		make('h3', '', title),
		make(
			'ul',
			'step-items',
			...step.map((i) =>
				make(
					'li',
					'',
					make('span', 'badge', KIND_NAMES[i.kind]),
					' ',
					make('code', '', i.name),
					make('span', 'muted', ` line ${i.line}${i.after.length ? `, used only by ${i.after.join(', ')}` : ''}`),
					!i.commands && make('span', 'line-note', `Remove by hand: ${i.reason}`),
				),
			),
		),
		...(byCommand ? outputBlock('Commands', commands, `Commands, step ${index + 1}`) : [make('p', 'muted', 'Every object in this step is to be removed by hand.')]),
		make('details', 'rollback', make('summary', '', 'Put them back'), ...outputBlock('The original lines', rollback, `The original lines, step ${index + 1}`)),
	);
}

export function removalPanel() {
	// That the paste is a whole configuration, kept while it is being edited.
	let confirmed = false;

	return {
		// A new configuration needs confirming again before removal commands are shown.
		reset() {
			confirmed = false;
		},
		section(plan: RemovalPlan) {
			const section = make('section', 'block removal', make('h2', '', 'Remove unused objects'));
			const count = plan.steps.flat().length;
			if (!count && !plan.held.length) {
				section.append(make('p', 'muted', 'Nothing to remove: every object is used, or its name appears on another line.'));
				return section;
			}
			if (count) {
				const { box, label } = checkbox('This is the whole running-config of one device');
				const body = make('div', 'removal-body');
				const render = () => body.replaceChildren(...(confirmed ? plan.steps.map(stepBlock) : []));
				box.checked = confirmed;
				box.addEventListener('change', () => {
					confirmed = box.checked;
					render();
				});
				render();
				section.append(
					make('p', '', `${plural(count, 'object')} can be removed${plan.steps.length > 1 ? ` in ${plan.steps.length} steps` : ''}.`, plan.held.length ? ` ${plural(plan.held.length, 'object')} held back, listed below.` : ''),
					label,
					make('p', 'hint', 'In a partial paste, objects used outside it look unused, so the commands appear only once you confirm.'),
					body,
				);
			}
			if (plan.held.length) {
				section.append(
					make('h3', '', 'Held back'),
					make('ul', 'held', ...plan.held.map((h) => make('li', '', make('span', 'badge', KIND_NAMES[h.kind]), ' ', make('code', '', h.name), make('span', 'muted', ` line ${h.line}. `), h.reason))),
				);
			}
			return section;
		},
	};
}
