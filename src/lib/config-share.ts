// "Open this configuration in": the config tools read the same running-config, so one paste can go
// from one to the others. The other tool opens in a new tab, and the two tabs hand the text over
// directly (postMessage, this site's pages only), in memory: it is not sent anywhere, not stored
// on the device and not in the address bar. The page that opens asks for it once, and the first
// one answers only a tab it opened itself, once, so a reload brings nothing back.
import { make } from './dom';
import type { PlatformChoice } from './platform';
import { otherVendor } from './vendor';

export interface SharedConfig {
	text: string;
	platform: PlatformChoice;
}

export type ConfigTool = 'acl-analyzer' | 'qos' | 'route-policy' | 'config-references' | 'config-remediation' | 'link-check';

// The tools, by their titles in src/data/tools.ts (tests/config-share.test.ts holds them to it),
// with the lines each needs. The reference audit and remediation read a whole configuration.
export const CONFIG_TOOLS: { id: ConfigTool; title: string; as?: string; needs?: RegExp }[] = [
	{ id: 'acl-analyzer', title: 'ACL and prefix-list analyzer', needs: /^\s*(ip access-list (?!log)|access-list \d+ |ipv6 access-list |ip(v6)? prefix-list )/im },
	{ id: 'qos', title: 'QoS policy analyzer', needs: /^\s*policy-map /im },
	{ id: 'route-policy', title: 'BGP route policy simulator', needs: /^\s*route-map \S/im },
	{ id: 'config-references', title: 'Config reference audit' },
	{ id: 'config-remediation', title: 'Config remediation', as: 'as the running configuration' },
	{ id: 'link-check', title: 'Link config checker', as: 'as end A', needs: /^\s*interface (\S*(ethernet|gige)|port-channel)/im },
];

// A line that starts a section or an object, so that a stray word offers nothing.
const CONFIG = /^\s*(hostname|interface|router|vlan|vrf|feature|class-map|policy-map|route-map|access-list|object-group|ip|ipv6) \S/im;

// The other tools that have something to read in this text.
export function toolsFor(text: string, platform: PlatformChoice, here: ConfigTool) {
	if (!CONFIG.test(text) || (platform === 'auto' && otherVendor(text))) return [];
	return CONFIG_TOOLS.filter((tool) => tool.id !== here && (!tool.needs || tool.needs.test(text)));
}

const ASK = 'networkbench:config?';
const ANSWER = 'networkbench:config';

const CHOICES: PlatformChoice[] = ['auto', 'ios', 'nxos'];

// What a message holds, when it is a configuration.
export function readShared(data: unknown): SharedConfig | null {
	if (typeof data !== 'object' || data === null) return null;
	const { type, text, platform } = data as Record<string, unknown>;
	if (type !== ANSWER || typeof text !== 'string' || !text) return null;
	return { text, platform: CHOICES.includes(platform as PlatformChoice) ? (platform as PlatformChoice) : 'auto' };
}

// Tabs this page opened that have not asked yet, with the text as it was at the click.
const waiting = new Map<MessageEventSource, SharedConfig>();

function answer(event: MessageEvent) {
	if (event.origin !== location.origin || event.data !== ASK || !event.source) return;
	const config = waiting.get(event.source);
	if (!config) return;
	waiting.delete(event.source);
	(event.source as Window).postMessage({ type: ANSWER, ...config }, location.origin);
}

// Fills the line with a button for each other tool that can read the box's text; call `update`
// after each change. `what` is what the text is called on this page.
export function shareLine(line: HTMLElement, here: ConfigTool, get: () => SharedConfig, what = 'this configuration') {
	addEventListener('message', answer);
	let shown = '';
	return function update() {
		const { text, platform } = get();
		const tools = toolsFor(text, platform, here);
		// Left alone while the same tools are offered, so typing does not take the focus away.
		const key = tools.map((tool) => tool.id).join();
		line.hidden = !tools.length;
		if (key === shown) return;
		shown = key;
		line.replaceChildren(
			make('span', '', `Open ${what} in`),
			...tools.map(({ id, title, as }) => {
				const button = make('button', 'link-btn', title, as && `, ${as}`, make('span', 'sr-only', ' (opens in a new tab)'));
				button.type = 'button';
				button.addEventListener('click', () => {
					const tab = open(`/tools/${id}/`, '_blank');
					if (tab) waiting.set(tab, get());
				});
				return button;
			}),
		);
	};
}

// On a page another tool opened: asks that tab for its configuration, once.
export function receiveConfig(use: (config: SharedConfig) => void) {
	const from = window.opener as Window | null;
	if (!from) return;
	const listen = (event: MessageEvent) => {
		if (event.origin !== location.origin || event.source !== from) return;
		const config = readShared(event.data);
		if (!config) return;
		removeEventListener('message', listen);
		use(config);
	};
	addEventListener('message', listen);
	from.postMessage(ASK, location.origin);
}
