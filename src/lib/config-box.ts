// The script side of ConfigInput.astro, the configuration box of the ACL analyzer, the route
// policy simulator and the config reference audit: its example buttons, Open a file, Clear and its undo, a file
// dropped on the box, and ?example= in the address while a sample is shown unchanged. Pasted text
// never goes in the address. Also the list of things a sample suggests trying.
import { $, make, makeButton, onDrop, onPick, params, setParams } from './dom';
import { type ConfigTool, receiveConfig, shareLine } from './config-share';
import { CLEARED, keepText } from './keep-text';
import { type Outcome, outcomeLine } from './outcome';
import type { PlatformChoice } from './platform';

// A configuration larger than this is not a configuration.
const MAX_FILE = 10_000_000;

// The message for a file over the limit; the remediation page, with two boxes, uses it too.
export const tooLarge = (file: File) =>
	file.size > MAX_FILE ? `${file.name} is over 10 MB, which is more than a configuration should be.` : '';

export interface Sample {
	id: string;
	config: string;
}

interface Options<S extends Sample> {
	// Which config tool the page is, for "Open this configuration in" (config-share.ts); left out
	// where the box holds show output.
	tool?: ConfigTool;
	samples: readonly S[];
	// Where the result starts, as a selector, for the outcome line.
	result: string;
	// Other fields a sample fills in, to be given back with the visitor's text.
	// Whether leaving the page would lose the text (keepText); a page with its own question says no.
	lost?: () => boolean;
	filled?: Iterable<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>;
	// Old sample names that links may still use, to the sample's id.
	aliases?: Record<string, string>;
	// After the box's text was replaced: by a sample, which is given, or by a file or Clear.
	replaced: (sample?: S) => void;
	// After each change typed or pasted into the box.
	typed: () => void;
	// A file that was not read in, and why.
	refused: (message: string) => void;
}

export interface ConfigBox {
	box: HTMLTextAreaElement;
	platform: HTMLSelectElement;
	// The Platform field's value.
	choice: () => PlatformChoice;
	// The hint beside the Platform field.
	detected: HTMLElement;
	// The outcome beside it (outcome.ts).
	outcome: Outcome;
	// Loads the sample the address names, for the end of the page's script, once everything
	// `replaced` uses is set up. Says whether there was one.
	openLinked: () => boolean;
}

function hiddenPlatform() {
	const select = make('select');
	select.append(new Option('auto', 'auto'));
	return select;
}

export function configBox<S extends Sample>({ tool, samples, result, filled = [], lost, aliases = {}, replaced, typed, refused }: Options<S>): ConfigBox {
	const box = $<HTMLTextAreaElement>('#config');
	// A page without the Platform field (ConfigInput's `platform={false}`) gets one that is never
	// shown, set to "auto", so the rest reads it as every other page does.
	const platform = document.querySelector<HTMLSelectElement>('#platform') ?? hiddenPlatform();
	const picker = $<HTMLInputElement>('#file');
	const choice = () => platform.value as PlatformChoice;
	const share = tool ? shareLine($('#others'), tool, () => ({ text: box.value, platform: choice() })) : () => {};
	platform.addEventListener('change', share);

	const outcome = outcomeLine(result);
	const isSample = () => samples.some((s) => s.config === box.value);
	const kept = keepText({
		fields: [box, platform, ...filled],
		clear: $<HTMLButtonElement>('#clear'),
		undo: $<HTMLButtonElement>('#undo'),
		own: () => !!box.value.trim() && !isSample(),
		lost,
		restored: () => {
			setParams({ example: '' });
			share();
			replaced();
		},
	});

	const loadSample = (id: string) => {
		const sample = samples.find((s) => s.id === (aliases[id] ?? id));
		if (!sample) return false;
		kept.save();
		box.value = sample.config;
		platform.value = 'auto';
		setParams({ example: sample.id });
		share();
		replaced(sample);
		return true;
	};
	const loadText = (text: string) => {
		box.value = text;
		kept.guard();
		setParams({ example: '' });
		share();
		replaced();
	};
	const loadFile = async (file: File) => {
		const problem = tooLarge(file);
		if (problem) return refused(problem);
		const text = await file.text();
		kept.save();
		outcome.expect();
		loadText(text);
	};
	if (tool) {
		receiveConfig((config) => {
			platform.value = config.platform;
			loadText(config.text);
		});
	}

	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-sample]')) {
		button.addEventListener('click', () => {
			outcome.expect();
			loadSample(button.dataset.sample!);
		});
	}
	$('#clear').addEventListener('click', () => {
		kept.save(CLEARED);
		loadText('');
		box.focus();
	});
	$('#open').addEventListener('click', () => picker.click());
	onPick(picker, loadFile);
	onDrop(box, loadFile);
	box.addEventListener('input', () => {
		kept.edited();
		if (!isSample()) setParams({ example: '' });
		share();
		typed();
	});

	return {
		box,
		platform,
		choice,
		detected: $('#detected'),
		outcome,
		openLinked: () => loadSample(params().get('example') ?? ''),
	};
}

export interface Try {
	label: string;
	// Shown after the button, muted: which list or route-map the try is for.
	note?: string;
	run: () => void;
}

// "From the sample, try:" and a button for each thing to try, or nothing when there are none.
export function tryList(tries: Try[], heading = 'From the example, try:'): HTMLElement[] {
	if (!tries.length) return [];
	const items = tries.map(({ label, note, run }) => {
		return make('li', '', makeButton('link-btn try', label, () => run()), note && make('span', 'muted', ` ${note}`));
	});
	return [make('p', 'muted', heading), make('ul', '', ...items)];
}
