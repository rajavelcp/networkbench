// The settings of the BGP best path tool: a box or a number for each command that changes the
// comparison, under its name on the router's platform.

import { $, checkbox, make } from '../../lib/dom';
import { type Settings, defaultSettings } from '../../lib/bestpath/decide';
import { settingsFromConfig } from '../../lib/bestpath/parse';
import type { Platform } from '../../lib/platform';

type BoolKey = 'alwaysCompareMed' | 'deterministicMed' | 'medMissingAsWorst' | 'medConfed' | 'asPathIgnore' | 'compareRouterId' | 'igpMetricIgnore' | 'multipathRelax';
type NumberKey = 'maximumPaths' | 'maximumPathsIbgp' | 'defaultLocalPref';

// Each setting under its command on each platform that documents it. NX-OS turns grouping by
// MED off with a command, so its box is the setting's opposite.
const CHECKS: { key: BoolKey; ios?: string; nxos?: string; invert?: Platform }[] = [
	{ key: 'alwaysCompareMed', ios: 'bgp always-compare-med', nxos: 'bestpath always-compare-med' },
	{ key: 'deterministicMed', ios: 'bgp deterministic-med', nxos: 'bestpath med non-deterministic', invert: 'nxos' },
	{ key: 'medMissingAsWorst', ios: 'bgp bestpath med missing-as-worst', nxos: 'bestpath med missing-as-worst' },
	{ key: 'medConfed', ios: 'bgp bestpath med confed', nxos: 'bestpath med confed' },
	{ key: 'asPathIgnore', ios: 'bgp bestpath as-path ignore' },
	{ key: 'compareRouterId', ios: 'bgp bestpath compare-routerid', nxos: 'bestpath compare-routerid' },
	{ key: 'igpMetricIgnore', nxos: 'bestpath igp-metric ignore' },
	{ key: 'multipathRelax', nxos: 'bestpath as-path multipath-relax' },
];
const NUMBERS: { key: NumberKey; label: string; only?: Platform }[] = [
	{ key: 'maximumPaths', label: 'maximum-paths' },
	{ key: 'maximumPathsIbgp', label: 'maximum-paths ibgp' },
	{ key: 'defaultLocalPref', label: 'bgp default local-preference', only: 'ios' },
];
const checksOf = (platform: Platform) => CHECKS.flatMap((c) => (c[platform] ? [{ key: c.key, command: c[platform], inverted: c.invert === platform }] : []));
const numbersOf = (platform: Platform) => NUMBERS.filter((n) => !n.only || n.only === platform);

// `onChange`: a setting was changed by hand.
export function settingsForm(onChange: () => void) {
	const bgp = $<HTMLTextAreaElement>('#bgp');
	let settings = defaultSettings('ios');
	// What of the router bgp section was not taken over.
	let notes: string[] = [];

	const change = (changed: Partial<Settings>) => {
		settings = { ...settings, ...changed };
		drawSummary();
		onChange();
	};

	// The settings that differ from the platform's defaults, as commands, beside the fold's title.
	function drawSummary() {
		const { platform } = settings;
		const base = defaultSettings(platform);
		const changed = [
			...checksOf(platform).flatMap((c) => (settings[c.key] === base[c.key] ? [] : [c.command])),
			...numbersOf(platform).flatMap((n) => (settings[n.key] === base[n.key] ? [] : [`${n.label} ${settings[n.key]}`])),
		];
		$('#settings-summary').textContent = `: ${changed.join(', ') || 'the defaults'}`;
	}

	function draw() {
		const { platform } = settings;
		$('#checks').replaceChildren(
			...checksOf(platform).map(({ key, command, inverted }) => {
				const { box, label } = checkbox(make('code', '', command));
				box.checked = settings[key] !== inverted;
				box.addEventListener('change', () => change({ [key]: box.checked !== inverted }));
				return label;
			}),
		);
		$('#numbers').replaceChildren(
			...numbersOf(platform).map(({ key, label }) => {
				const input = make('input', 'mono-input narrow');
				input.inputMode = 'numeric';
				input.value = String(settings[key]);
				input.addEventListener('input', () => {
					const value = Number(input.value);
					// A local preference can be 0; a number of paths cannot.
					if (/^\d+$/.test(input.value.trim()) && (key === 'defaultLocalPref' || value >= 1)) change({ [key]: value });
				});
				return make('label', 'field', make('span', '', make('code', '', label)), input);
			}),
		);
		$('#bgp-notes').replaceChildren(...notes.map((n) => make('p', 'hint', n)));
		drawSummary();
	}
	draw();

	return {
		get settings() {
			return settings;
		},
		get notes() {
			return notes;
		},
		// The settings for a platform: its defaults, then what the router bgp section says, then
		// those a sample's try sets.
		reset(platform: Platform, tried: Partial<Settings> = {}) {
			const read = settingsFromConfig(bgp.value, platform);
			notes = read.notes;
			settings = { ...defaultSettings(platform), ...read.settings, ...tried };
			draw();
		},
	};
}
