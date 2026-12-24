// What the parts of IP WHOIS share: links that look themselves up, the names and countries of
// AS holders, and the IPv4 and IPv6 tabs.

import { link, make, makeButton, toolHref, wireTabs } from '../../lib/dom';
import { ripestat } from '../../lib/ripestat';


// A prefix looks itself up here, as AS numbers do: someone clicking a prefix on a routing tool
// wants who announces it, not its host range. It is a real link, so it also opens in a new tab;
// the announced prefix keeps a link to the subnet calculator beside it.
export const prefixLink = (prefix: string) => {
	const a = link(prefix, toolHref('ip-whois', prefix));
	a.dataset.q = prefix;
	return a;
};

// Prefixes in a row in a sentence, or one per line.
export const prefixesInline = (prefixes: string[]) => make('span', '', ...prefixes.flatMap((p, i) => [i ? ', ' : '', prefixLink(p)]));
export const prefixLines = (prefixes: string[]) => make('span', '', ...prefixes.flatMap((p, i) => [i ? '\n' : '', prefixLink(p)]));

// A clickable AS number that looks itself up.
export const asLink = (asn: string | number) => {
	const button = makeButton('link-btn as-link', `AS${asn}`);
	button.dataset.asn = String(asn);
	return button;
};

// One fact about an AS, asked for once per page. It is a nicety: a call that fails or is slow
// comes back empty, and is asked for again next time.
function askOnce(call: string, read: (data: any) => string) {
	const answers = new Map<number, Promise<string>>();
	return {
		ask: (asn: number): Promise<string> => {
			const known = answers.get(asn);
			if (known) return known;
			const answer = ripestat(call, `AS${asn}`, { timeout: 6000, retry: false })
				.then(read)
				.catch(() => {
					answers.delete(asn);
					return '';
				});
			answers.set(asn, answer);
			return answer;
		},
		// An answer that came with another call.
		know: (asn: number, answer: string) => {
			if (answer && !answers.has(asn)) answers.set(asn, Promise.resolve(answer));
		},
	};
}

const holders = askOnce('as-overview', (data) => data.holder || '');
export const holderOfAs = holders.ask;
export const knowHolder = holders.know;

// The country the regional registry has on record for an AS's holder (its delegation file). Empty
// when there is none: "ZZ" is the files' code for that.
export const countryOfAs = askOnce('rir-stats-country', (data) => {
	const code = String(data.located_resources?.[0]?.location ?? '').toUpperCase();
	return /^[A-Z]{2}$/.test(code) && code !== 'ZZ' ? code : '';
}).ask;

// A country's name in English, or '' for a code that is not one.
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
export const regionName = (code: string) => {
	try {
		return regions.of(code) ?? '';
	} catch {
		return '';
	}
};

let tabCount = 0;
export function familyTabs(panels: [label: string, panel: HTMLElement][], onChoose?: (index: number) => void) {
	const id = ++tabCount;
	const tabs = panels.map(([label, panel], i) => {
		const tab = makeButton('chip', label);
		tab.id = `graph-tab-${id}-${i}`;
		panel.id = `graph-panel-${id}-${i}`;
		tab.setAttribute('role', 'tab');
		tab.setAttribute('aria-controls', panel.id);
		panel.setAttribute('role', 'tabpanel');
		panel.setAttribute('aria-labelledby', tab.id);
		return tab;
	});
	const choose = wireTabs(tabs, (index) => {
		panels.forEach(([, panel], i) => (panel.hidden = i !== index));
		onChoose?.(index);
	});
	choose(tabs[0]);
	const list = make('div', 'chips', ...tabs);
	list.setAttribute('role', 'tablist');
	list.setAttribute('aria-label', 'Address family');
	return list;
}
