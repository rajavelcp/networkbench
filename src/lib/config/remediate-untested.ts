// The parts of a configuration that config remediation covers only with its general rules. The others
// are compared in the tests on a model of the device, with random configurations both ways
// (tests/remediate-*.test.ts). A part goes off this list when such a model covers it.
import type { Platform } from '../platform';
import type { ConfigLine } from './tree';

interface Part {
	name: string;
	line: RegExp;
	platform?: Platform;
	// The section the line is under, at the top.
	in?: RegExp;
}

const PARTS: Part[] = [
	{ name: 'IPsec and other crypto commands', line: /^(crypto (?!pki certificate chain)|tunnel protection )/i },
	{ name: 'NAT', line: /^ip nat /i },
	{ name: 'VRRP', line: /^(vrrp|vrrpv3|fhrp version vrrp)\b/i },
	{ name: 'GLBP', line: /^glbp\b/i },
	{ name: 'HSRP for IPv6', line: /^(hsrp \d+ ipv6|standby \d+ ipv6)\b/i },
	{ name: 'MSDP', line: /^ip msdp /i },
	{ name: 'IPv6 multicast', line: /^ipv6 (pim|mld|multicast-routing)\b/i },
	{ name: 'BFD', line: /^(bfd\b|bfd-template |(ip|ipv6|hsrp|standby|neighbor \S+|isis|ospfv3|fall-over) (.* )?bfd\b)/i },
	{ name: 'MPLS and segment routing', line: /^(mpls |segment-routing\b|l2vpn |xconnect )/i },
	{ name: 'RIP', line: /^(router rip\b|ip rip |ipv6 rip )/i },
	{ name: 'BGP peer groups', line: /^neighbor \S+ peer-group\b/i, platform: 'ios', in: /^router bgp /i },
	{ name: 'LISP', line: /^(router lisp|ip lisp|lisp )/i },
	{ name: 'TrustSec', line: /^cts /i },
	{ name: 'IP SLA', line: /^ip sla /i },
	{ name: 'event manager', line: /^event manager /i },
	{ name: 'zone-based firewall', line: /^(zone security|zone-pair |zone-member |(class|policy)-map type inspect )/i },
	{ name: 'NetFlow and flow monitors', line: /^(flow (record|exporter|monitor)|ip flow |(ip|ipv6) flow monitor )/i },
	{ name: '802.1X', line: /^(dot1x |mab$|mab |access-session |authentication (port-control|host-mode|order|priority|periodic|event|violation))/i, platform: 'ios' },
	{ name: 'port security', line: /^switchport port-security\b/i },
	{ name: 'DHCP servers and snooping', line: /^ip dhcp (pool|snooping|excluded-address)\b/i },
	{ name: 'fabric extenders', line: /^fex /i, platform: 'nxos' },
	{ name: 'FabricPath, OTV and storage', line: /^(fabricpath |otv |vsan |zoneset |fcdomain |device-alias |interface (vfc|overlay))/i, platform: 'nxos' },
	{ name: 'telemetry', line: /^telemetry\b/i },
];

// The names of the parts either configuration uses.
export function untestedParts(platform: Platform, ...configs: ConfigLine[][]): string[] {
	const found = new Set<string>();
	const walk = (nodes: ConfigLine[], top: string) => {
		for (const n of nodes) {
			const text = n.text.replace(/^no /i, '');
			for (const p of PARTS) if ((!p.platform || p.platform === platform) && (!p.in || p.in.test(top)) && p.line.test(text)) found.add(p.name);
			walk(n.children, top || text);
		}
	};
	for (const c of configs) walk(c, '');
	return PARTS.map((p) => p.name).filter((name) => found.has(name));
}

export const untestedWarning = (parts: string[]) =>
	`Less tested here: ${parts.join(', ')}. For ${parts.length > 1 ? 'these parts' : 'this part'} the tool uses its general rules, which have not been checked as thoroughly as the rest. Read ${parts.length > 1 ? 'their' : 'its'} commands with extra care, and compare the running configuration with the intended one after the change.`;
