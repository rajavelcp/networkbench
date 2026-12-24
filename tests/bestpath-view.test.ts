import { describe, expect, it } from 'vitest';
import { type Settings, defaultSettings } from '../src/lib/bestpath/decide';
import { BEST_PATH_SAMPLES } from '../src/lib/bestpath/examples';
import { parseBgpOutput, settingsFromConfig } from '../src/lib/bestpath/parse';
import { type Edits, explain, parseEdit, withSuggestion } from '../src/lib/bestpath/view';
import { whatIf } from '../src/lib/bestpath/whatif';

// What the page shows for each sample and each of its tries, as the page builds it: the
// platform from the output, the settings from the sample's router bgp section, then the try.
function show(id: string, extra: Partial<Settings> = {}, edits: Edits = {}) {
	const sample = BEST_PATH_SAMPLES.find((s) => s.id === id);
	if (!sample) throw new Error(id);
	const parsed = parseBgpOutput(sample.config);
	const config = settingsFromConfig(sample.bgp, parsed.platform);
	const settings = { ...defaultSettings(parsed.platform), ...config.settings, ...extra };
	return explain(parsed, settings, config.notes, edits);
}

describe('changing values in the table', () => {
	it('reads typed values, and says what is wrong with the rest', () => {
		expect(parseEdit('weight', ' 200 ')).toEqual({ weight: 200 });
		expect(parseEdit('weight', '65536')).toBe('The weight is a whole number from 0 to 65,535.');
		expect(parseEdit('localPref', '')).toEqual({ localPref: null });
		expect(parseEdit('med', '')).toEqual({ med: null });
		expect(parseEdit('med', '-1')).toBe('The MED is a whole number from 0 to 4,294,967,295.');
		expect(parseEdit('origin', 'EGP')).toEqual({ origin: 'egp' });
		expect(parseEdit('origin', 'bgp')).toBe('The origin is IGP, EGP or incomplete.');
		expect(parseEdit('asPath', '64500  {1, 2}')).toEqual({ asPath: '64500 {1,2}' });
		expect(typeof parseEdit('asPath', '64500 x')).toBe('string');
	});

	it('decides again, marks the changed cells and lists the changes', () => {
		const v = show('simple', {}, { '6': { localPref: 201 } });
		expect(v.headline.text).toBe('Path 6 is the best path.');
		expect(v.changes).toEqual(['Path 6: local preference 80 to 201']);
		const row = v.rows.find((r) => r.label === 'Local preference');
		expect(row?.field).toBe('localPref');
		expect(row?.cells.map((c) => !!c.changed)).toEqual([false, false, false, false, false, true, false]);
		expect(row?.cells[5].raw).toBe('201');
		// The router's mark belongs to the real values, so it is no longer a check.
		expect(v.messages[0]).toEqual({ tone: 'warn', text: 'These are your changed values. On the real ones, the router chose path 4.' });
	});

	it('lists no change for a value typed back to the output’s', () => {
		const v = show('simple', {}, { '6': { localPref: 80 } });
		expect(v.changes).toEqual([]);
		expect(v.headline.detail).toBe('The router chose path 4 too.');
	});

	it('turns a what-if suggestion into changes, which then make the path best', () => {
		const base = show('simple');
		const sample = BEST_PATH_SAMPLES[0];
		const parsed = parseBgpOutput(sample.config);
		const settings = { ...defaultSettings('ios'), ...settingsFromConfig(sample.bgp, 'ios').settings };
		const w = whatIf(base.paths, settings, '1', parsed.prefix);
		const prepend = w.suggestions.find((x) => x.lever === 'prepend');
		if (!prepend) throw new Error('no prepend');
		const edits = withSuggestion({}, base.paths, prepend.paths);
		expect(edits).toEqual({ '2': { asPath: '64500 64500 64510' }, '4': { asPath: '64500 64500 64510' } });
		const v = show('simple', {}, edits);
		expect(v.headline.text).toBe('Path 1 is the best path.');
		expect(v.changes).toEqual(['Path 2: AS path 64500 64510 to 64500 64500 64510', 'Path 4: AS path 64500 64510 to 64500 64500 64510']);
	});
});

describe('the simple sample (IOS-XE)', () => {
	it('reads the settings and the output without notes', () => {
		const sample = BEST_PATH_SAMPLES[0];
		expect(settingsFromConfig(sample.bgp, 'ios')).toEqual({ settings: { deterministicMed: true, compareRouterId: true }, notes: [] });
		expect(show('simple').notes).toEqual([]);
	});

	it('has path 4 best, with each other path losing at a different step', () => {
		const v = show('simple');
		expect(v.headline).toEqual({ tone: 'ok', text: 'Path 4 is the best path.', detail: 'The router chose path 4 too.' });
		expect(v.messages).toEqual([]);
		expect(v.columns.map((c) => c.result)).toEqual(['router ID', 'MED', 'AS path length', 'best', 'eBGP over iBGP', 'local preference', 'origin']);
		expect(v.sentences).toEqual([
			'Path 1 loses to path 4 at router ID: router ID 192.0.2.2 against router ID 192.0.2.13.',
			'Path 2 loses to path 4 at MED: MED 10 against MED 50.',
			'Path 3 loses to path 4 at AS path length: AS path length 2 against AS path length 3.',
			'Path 5 loses to path 4 at eBGP over iBGP: eBGP against iBGP.',
			'Path 6 loses to path 4 at local preference: local preference 100 against local preference 80.',
			'Path 7 loses to path 4 at origin: origin IGP against origin incomplete.',
		]);
	});

	it('marks the cell each path loses at', () => {
		const v = show('simple');
		const marked = v.rows.flatMap((r) => r.cells.map((c, i) => (c.mark ? `${v.columns[i].id}:${r.label}` : null)).filter(Boolean));
		expect(marked).toEqual(['6:Local preference', '5:Learned from', '3:AS path', '7:Origin', '2:MED', '1:Router ID']);
		expect(v.rows.find((r) => r.label === 'Arrival')?.cells.map((c) => c.text)).toEqual(Array(7).fill('not shown'));
	});

	it('try: always-compare-med picks path 1, and the router disagrees', () => {
		const v = show('simple', BEST_PATH_SAMPLES[0].tries[0].settings);
		expect(v.headline.text).toBe('Path 1 is the best path.');
		expect(v.messages[0].tone).toBe('bad');
		expect(v.messages[0].text).toMatch(/^The router chose path 4\./);
		expect(v.sentences[2]).toBe('Path 4 loses to path 1 at MED: no MED (counted as 0) against MED 10.');
	});

	it('try: without deterministic-med the list gives the order of arrival, and the comparisons show', () => {
		const v = show('simple', BEST_PATH_SAMPLES[0].tries[1].settings);
		expect(v.headline.text).toBe('Path 4 is the best path.');
		expect(v.rows.find((r) => r.label === 'Arrival')?.cells.map((c) => c.text)).toEqual(['newest', '2nd newest', '3rd newest', '4th newest', '5th newest', '6th newest', 'oldest']);
		expect(v.trace).toEqual([
			'Path 2 beats path 1 at router ID: router ID 192.0.2.6 against router ID 192.0.2.13.',
			'Path 2 beats path 3 at AS path length: AS path length 2 against AS path length 3.',
			'Path 4 beats path 2 at MED: MED 10 against MED 50.',
			'Path 4 beats path 5 at eBGP over iBGP: eBGP against iBGP.',
			'Path 4 beats path 6 at local preference: local preference 100 against local preference 80.',
			'Path 4 beats path 7 at origin: origin IGP against origin incomplete.',
		]);
	});

	it('try: without compare-routerid the order of arrival decides, and it is not shown', () => {
		const v = show('simple', BEST_PATH_SAMPLES[0].tries[2].settings);
		expect(v.headline).toEqual({
			tone: 'warn',
			text: 'The best path depends on the order the paths arrived in, which the output does not show: path 1 and path 4 could each be best.',
		});
		expect(v.messages).toEqual([{ tone: '', text: 'The router chose path 4.' }]);
	});
});

describe('the complex sample (NX-OS)', () => {
	it('has path 1 best and path 2 as its multipath, as the router says', () => {
		const v = show('complex');
		expect(v.notes).toEqual([]);
		expect(v.headline).toEqual({ tone: 'ok', text: 'Path 1 is the best path.', detail: 'The router chose path 1 too.' });
		expect(v.messages).toEqual([
			{ tone: 'ok', text: 'Multipath installs paths 1 and 2, path 1 first.' },
		]);
		expect(v.sentences).toEqual([
			'Path 2 loses to path 1 at router ID: originator ID 198.51.100.11 against originator ID 198.51.100.12.',
			'Path 3 loses to path 1 at MED: MED 0 against MED 50.',
			'Path 4 is not used: the router marks it as not valid.',
			'Path 5 loses to path 1 at local preference: local preference 100 against local preference 50.',
			'Path 6 loses to path 1 at IGP metric: IGP metric 41 against IGP metric 61.',
			'Path 3 is not a multipath: MED 50, the best path has 0.',
			'Path 5 is not a multipath: local preference 50, the best path has 100.',
			'Path 6 is not a multipath: IGP metric 61, the best path has 41.',
		]);
		expect(v.rows.find((r) => r.label === 'Router says')?.cells.map((c) => c.text)).toEqual(['best', 'multipath', 'MED', 'Invalid path', 'Local Preference', 'IGP metric']);
	});

	it('try: without multipath-relax, the router’s multipath mark disagrees', () => {
		const v = show('complex', BEST_PATH_SAMPLES[1].tries[0].settings);
		expect(v.messages).toEqual([
			{ tone: '', text: 'Multipath installs only the best path: no other path is equal to it.' },
			{ tone: 'bad', text: 'The router marks paths 1 and 2 as multipath. Check maximum-paths and the other settings below.' },
		]);
		expect(v.sentences).toContain('Path 2 is not a multipath: AS path "64501 64510", the best path has "64500 64510".');
	});

	it('try: maximum-paths ibgp 1 turns multipath off', () => {
		const v = show('complex', BEST_PATH_SAMPLES[1].tries[1].settings);
		expect(v.decision?.multipath).toMatchObject({ status: 'off', installed: ['1'] });
		expect(v.messages[0]).toEqual({ tone: '', text: 'Multipath installs only the best path: maximum-paths ibgp is 1.' });
	});
});

describe('the view', () => {
	it('passes a problem through without deciding', () => {
		const v = explain(parseBgpOutput('nothing to read'), defaultSettings('ios'));
		expect(v.problems).toHaveLength(1);
		expect(v.decision).toBeNull();
	});

	it('warns when another order of arrival could choose another path', () => {
		const v = show('simple', { deterministicMed: false, compareRouterId: false });
		expect(v.decision?.candidates.length).toBeGreaterThan(1);
		expect(v.messages.some((m) => m.tone === 'warn' && m.text.startsWith('Had the paths arrived in another order'))).toBe(true);
	});
});
