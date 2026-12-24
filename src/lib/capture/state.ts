// The capture builder's flows, as the page keeps them in the address bar and as its examples.
//
// In the address bar a flow is its fields with a space between them (a "+" in the link) and
// flows have "_" between them: "tcp 192.0.2.10 - 198.51.100.20 443". An end without ports has
// "-", several ports have "." between them, and a one-way flow ends with " 1".

import { type CaptureSettings, DEFAULTS, type FlowInput, type Protocol } from './build';

export const MAX_FLOWS = 8;
const PROTOCOLS: Protocol[] = ['ip', 'tcp', 'udp', 'icmp'];

const clean = (text: string) => text.replace(/[\s_]+/g, '');
const addressField = (text: string) => clean(text) || 'any';
const portsField = (text = '') => clean(text).replace(/,/g, '.') || '-';

export function encodeFlows(flows: FlowInput[]): string {
	return flows
		.map((flow) =>
			[flow.protocol, addressField(flow.a.address), portsField(flow.a.ports), addressField(flow.b.address), portsField(flow.b.ports), ...(flow.oneWay ? ['1'] : [])].join(
				' ',
			),
		)
		.join('_');
}

export function decodeFlows(text: string): FlowInput[] {
	const flows: FlowInput[] = [];
	for (const part of text.split('_').slice(0, MAX_FLOWS)) {
		const [protocol, a, aPorts, b, bPorts, oneWay] = part.trim().split(/\s+/);
		if (bPorts === undefined || !PROTOCOLS.includes(protocol as Protocol)) continue;
		const ports = (field: string) => (field === '-' ? '' : field.replace(/\./g, ','));
		flows.push({ protocol: protocol as Protocol, a: { address: a, ports: ports(aPorts) }, b: { address: b, ports: ports(bPorts) }, oneWay: oneWay === '1' });
	}
	return flows;
}

export interface CaptureExample {
	id: 'simple' | 'complex';
	label: string;
	about: string;
	settings: CaptureSettings;
}

const flow = (protocol: Protocol, a: string, aPorts: string, b: string, bPorts: string, oneWay = false): FlowInput => ({
	protocol,
	a: { address: a, ports: aPorts },
	b: { address: b, ports: bPorts },
	oneWay,
});

export const EXAMPLES: CaptureExample[] = [
	{
		id: 'simple',
		label: 'One HTTPS session',
		about: 'A client and a web server, both directions.',
		settings: { ...DEFAULTS, flows: [flow('tcp', '192.0.2.10', '', '198.51.100.20', '443')] },
	},
	{
		id: 'complex',
		label: 'Dual-stack web and DNS',
		about: 'A client subnet to a web server over IPv4 and IPv6, its DNS queries one way, and ping.',
		settings: {
			...DEFAULTS,
			name: 'WEB',
			packets: 5000,
			seconds: 300,
			bufferMb: 20,
			flows: [
				flow('tcp', '192.0.2.0/24', '', '198.51.100.20', '80,443'),
				flow('tcp', '2001:db8:10::/64', '', '2001:db8:20::20', '443'),
				flow('udp', 'any', '', '198.51.100.53', '53', true),
				flow('icmp', '192.0.2.10', '', '198.51.100.20', ''),
			],
		},
	},
];
