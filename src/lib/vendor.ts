// Configurations of other vendors and platforms. The config tools read Cisco IOS-XE and NX-OS, and
// much of another vendor's syntax passes for one of them: a Junos "set" line became "no set …" in
// the config remediation, with nothing said. So with the Platform field on Detect, a paste that
// carries another platform's own syntax is refused, with the line that gave it away.
//
// Only lines that IOS-XE and NX-OS never have count, at the indent their platform writes them
// with: wrongly refusing a Cisco configuration is a fault too. When nothing tells, nothing is
// said. Choosing a platform by hand skips the check.
import type { PlatformChoice } from './platform';

interface Vendor {
	name: string;
	signs: RegExp[];
}

const VENDORS: Vendor[] = [
	{
		name: 'Cisco IOS-XR',
		signs: [
			/^!! IOS XR Configuration/,
			/^RP\/\d+\/\w+\/CPU\d+:/,
			/^(end-policy|end-set)$/,
			/^router static$/,
			/^ipv4 access-list \S+$/,
			/^interface (Bundle-Ether|MgmtEth|TenGigE)\d/,
			/^\s+ipv4 address \d/,
		],
	},
	{
		name: 'Cisco ASA or FTD',
		signs: [
			/^ASA Version /,
			/^\s+nameif \S/,
			/^\s+security-level \d+$/,
			/^access-list \S+ (line \d+ )?(extended|ethertype|webtype|advanced) /,
			/^access-group \S+ (global|(in|out) interface \S+)/,
		],
	},
	{
		name: 'Cisco AireOS',
		signs: [/^config (radius (auth|acct) add|wlan (create|security|enable|interface)|mgmtuser add|sysname|interface (create|address)) \S/],
	},
	{
		name: 'Arista EOS',
		signs: [/^! device: .*\bEOS\b/, /^vrf instance \S/, /^management api http-commands$/, /^mlag configuration$/, /^daemon TerminAttr$/, /^\s+vxlan source-interface /],
	},
	{
		name: 'VyOS',
		signs: [/^set interfaces (ethernet eth|bonding bond|loopback lo\b)/, /^set (protocols static route|service ssh|firewall ipv4 name) /],
	},
	{
		name: 'Juniper Junos',
		signs: [
			/^(set|delete|deactivate) (system|interfaces|protocols|policy-options|firewall|routing-options|routing-instances|security|vlans|chassis|class-of-service|forwarding-options|groups|apply-groups) \S/,
			/^(system|interfaces|protocols|policy-options|firewall|routing-options|routing-instances|security|vlans|chassis|class-of-service|forwarding-options) \{$/,
		],
	},
	{
		name: 'Palo Alto PAN-OS',
		signs: [/^set (deviceconfig|rulebase|mgt-config|network (interface|virtual-router|profiles)) \S/],
	},
	{
		name: 'Fortinet FortiOS',
		signs: [/^#config-version=/, /^config (system|firewall|router|vpn|user|log|webfilter|antivirus) \S/],
	},
	{
		name: 'Huawei or H3C',
		signs: [/^sysname \S/, /^acl (number|name|basic|advanced) \S/],
	},
	{
		name: 'MikroTik RouterOS',
		signs: [/^\/(ip|ipv6|interface|system|routing)( [a-z][a-z0-9 -]*)?$/],
	},
];

export interface OtherVendor {
	name: string;
	// The first line that only this platform writes, counted from 1.
	line: number;
	text: string;
}

// The text of a banner is free, so its lines say nothing about the platform.
function* outsideBanners(text: string): Generator<[number, string]> {
	let end: string | null = null;
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trimEnd();
		if (end !== null) {
			if (line.includes(end)) end = null;
			continue;
		}
		const banner = /^banner \S+ (\^C|\S)(.*)$/.exec(line);
		if (banner) {
			// Only when the closing mark does come later: otherwise the rest would go unread.
			if (!banner[2].includes(banner[1]) && lines.slice(i + 1).some((l) => l.includes(banner[1]))) end = banner[1];
			continue;
		}
		yield [i + 1, line];
	}
}

export function otherVendor(text: string): OtherVendor | null {
	for (const [line, content] of outsideBanners(text)) {
		const vendor = VENDORS.find((v) => v.signs.some((sign) => sign.test(content)));
		if (vendor) return { name: vendor.name, line, text: content.trim() };
	}
	return null;
}

const MAX_SHOWN = 80;

// Why a paste is not read, or nothing when it may be. `what` names the paste when a tool has two.
export function refusal(text: string, choice: PlatformChoice, what = 'This'): string {
	const other = choice === 'auto' ? otherVendor(text) : null;
	if (!other) return '';
	const shown = other.text.length > MAX_SHOWN ? `${other.text.slice(0, MAX_SHOWN)}…` : other.text;
	return `${what} looks like ${other.name}, from line ${other.line}: “${shown}”. Only Cisco IOS-XE and NX-OS are read here, so nothing was analyzed.`;
}

// Added on the pages with a Platform field.
export const CHOOSE_PLATFORM = 'If it is one of those two, choose it under Platform.';
