// The Cisco platforms the config tools read (ACL analyzer, route policy simulator, config
// reference audit, config remediation), and how their pages name them.

export type Platform = 'ios' | 'nxos';

// What the visitor picks in the Platform field: a platform, or Detect.
export type PlatformChoice = Platform | 'auto';

export const PLATFORM_NAMES: Record<Platform, string> = { ios: 'Cisco IOS-XE', nxos: 'Cisco NX-OS' };

// What tells the two apart. Every config tool reads the platform here, so that one paste is never
// one platform in one tool and the other in the next (until 2026-12-24 the ACL analyzer and the
// reference audit each had their own signs, and a Nexus snippet became IOS tasks in remediation).
// Each sign counts once however many lines carry it. The clear ones are lines the other platform
// does not have; the faint ones are a habit of one that the other also takes, and count only
// where no clear sign decides.
type Signs = Record<Platform, RegExp[]>;

const ADDRESS = String.raw`\d+\.\d+\.\d+\.\d+`;

const CLEAR: Signs = {
	ios: [
		/^access-list \d+ /,
		/^ip access-list (standard|extended|role-based|fqdn) /,
		/^sequence \d+ (permit|deny) /,
		/^object-group (network|service|v6-network|v6-service) /,
		/^vrf definition /,
		/^(ip )?vrf forwarding /,
		/^interface (fast|gigabit|twogigabit|fivegigabit|tengigabit|twentyfivegig|fortygigabit|hundredgig|appgigabit)/,
		/^ip ospf \d+ area /,
		new RegExp(`^network ${ADDRESS} ${ADDRESS} area `),
		/^bgp (router-id|log-neighbor-changes)\b/,
		/^aaa new-model$/,
		/^line (vty|con) \d/,
		/^service (timestamps|password-encryption)\b/,
		/^username \S+ .*\bprivilege \d/,
	],
	nxos: [
		/^feature \S/,
		/^vrf context /,
		/^vrf member /,
		/^ip access-list (?!(standard|extended|role-based|fqdn|logging|log-update|resequence|persistent|match-local-traffic|helper)$)\S+$/,
		/^statistics per-entry$/,
		new RegExp(`^(\\d+ )?(permit|deny) \\S+ (.* )?${ADDRESS}/\\d`),
		new RegExp(`^ip address ${ADDRESS}/\\d`),
		new RegExp(`^ip route ${ADDRESS}/\\d`),
		/^object-group ip (address|port) /,
		/^interface (mgmt0|nve\d)/,
		/^ip router ospf /,
		/^vn-segment \d/,
		/^vpc domain \d/,
		/^(class-map|policy-map) type (network-)?qos\b/,
		/^system qos$/,
		/^ip (as-path access-list|community-list (standard|expanded)) \S+ seq \d/,
		/^ip as-path access-list \S+ (permit|deny) "/,
		/^username \S+ .*\brole \S/,
	],
};

const FAINT: Signs = {
	ios: [
		new RegExp(`^ip (address|route) (vrf \\S+ )?${ADDRESS} \\d+\\.`),
		/^interface ethernet(0\/|\d+\/0$)/,
		// NX-OS shows these with "seq", and an AS-path expression in quotes.
		/^ip as-path access-list \S+ (permit|deny) [^"]/,
		/^ip community-list (standard|expanded) \S+ (permit|deny) /,
	],
	nxos: [/^interface ethernet[1-9]\d*\/[1-9]/],
};

export interface DetectedPlatform {
	platform: Platform;
	// Whether the syntax decided it: with no sign, or as many on each side, IOS-XE is only assumed.
	sure: boolean;
}

export function readPlatform(text: string): DetectedPlatform {
	const lines = [...new Set(text.toLowerCase().split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, ' ')))];
	const count = (signs: RegExp[]) => signs.filter((sign) => lines.some((line) => sign.test(line))).length;
	for (const signs of [CLEAR, FAINT]) {
		const [ios, nxos] = [count(signs.ios), count(signs.nxos)];
		if (ios !== nxos) return { platform: ios > nxos ? 'ios' : 'nxos', sure: true };
		if (ios) break;
	}
	return { platform: 'ios', sure: false };
}

export const detectPlatform = (text: string): Platform => readPlatform(text).platform;

// The hint beside the Platform field when it is on Detect: which platform the syntax was read as,
// or that nothing in it tells. `whose` is "their" when two configurations were read.
export const detectedText = (choice: string, platform: Platform, { whose = 'its', sure = true } = {}) => {
	if (choice !== 'auto') return '';
	return sure ? `Read as ${PLATFORM_NAMES[platform]}, from ${whose} syntax.` : `No line here tells IOS-XE from NX-OS. Read as ${PLATFORM_NAMES[platform]}; choose the platform if it is not.`;
};
