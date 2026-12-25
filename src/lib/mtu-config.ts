// Config to paste for the MTU calculator's result: Cisco IOS-XE, Cisco NX-OS, and WireGuard on
// Linux. Commands and ranges follow the vendors' documentation; where a platform documents no
// way to do something, the section says so instead of guessing.
//
// IOS-XE: ip tcp adjust-mss 500-1460 and ipv6 tcp adjust-mss (40-1940 in the IOS XE 17 guide,
// 40-1440 in the Catalyst guides: the stricter range is used). adjust-mss acts on SYN packets in
// both directions through the interface, and Cisco recommends it on tunnel interfaces; for
// PPPoE, Cisco puts ip mtu on the dialer and adjust-mss on the LAN interface.
// An interface takes an MTU of up to 9216 (Catalyst 9000 MTU guide).
// NX-OS: tunnel mtu 64-9192; only the RFC 2784 GRE header (no keys or sequence numbers); no
// IPsec; no MSS adjustment for traffic through the switch (ip tcp mss is for its own sessions).
// VXLAN underlays use mtu 9216 on every interface between the VTEPs.
// Linux: wg-quick's MTU setting; iptables TCPMSS --set-mss on SYN packets; nftables
// "tcp flags syn tcp option maxseg size set N".

import { type MtuResult, type MtuSettings, mssFor } from './mtu';

export const NAMES = {
	iosTunnel: 'Tunnel0',
	iosDialer: 'Dialer1',
	iosWan: 'GigabitEthernet0/0/0',
	iosLan: 'GigabitEthernet0/0/1',
	nxTunnel: 'tunnel1',
	nxUplink: 'Ethernet1/1',
	wg: 'wg0',
};

export interface ConfigBlock {
	title: string;
	text: string;
}

export interface PlatformConfig {
	platform: 'Cisco IOS-XE' | 'Cisco NX-OS' | 'WireGuard on Linux';
	blocks: ConfigBlock[]; // empty when nothing applies
	notes: string[];
}

const IPV6_MIN_MTU = 1280;
const IOS_MSS4 = [500, 1460] as const;
const IOS_MSS6 = [40, 1440] as const;
const IOS_MAX_MTU = 9216;
const NX_TUNNEL_MTU = [64, 9192] as const;
const NX_MAX_MTU = 9216;

const block = (title: string, lines: string[]): ConfigBlock => ({ title, text: lines.join('\n') });

export function configFor(s: MtuSettings, r: MtuResult): PlatformConfig[] {
	if (r.error) return [];
	return [ios(s, r), nxos(s, r), ...(s.tunnel === 'wireguard' ? [linux(r)] : [])];
}

// The lines setting the MTU and MSS of packets inside an interface, for both IP versions.
function iosInner(s: MtuSettings, mtu: number, notes: string[], setMtu: boolean): string[] {
	const lines: string[] = [];
	const mss4 = mssFor(s, mtu, 4);
	const mss6 = mssFor(s, mtu, 6);
	if (setMtu) lines.push(` ip mtu ${mtu}`);
	if (mss4 > IOS_MSS4[1]) notes.push(`An IPv4 MSS of ${mss4} is above ${IOS_MSS4[1]}, the highest ip tcp adjust-mss takes, so that line is left out.`);
	else if (mss4 < IOS_MSS4[0]) notes.push(`An IPv4 MSS of ${mss4} is below ${IOS_MSS4[0]}, the lowest ip tcp adjust-mss takes, so that line is left out.`);
	else lines.push(` ip tcp adjust-mss ${mss4}`);
	if (mtu < IPV6_MIN_MTU) {
		notes.push(`${mtu} is below 1280, the smallest MTU IPv6 allows, so the IPv6 lines are left out.`);
		return lines;
	}
	if (setMtu) lines.push(` ipv6 mtu ${mtu}`);
	if (mss6 > IOS_MSS6[1]) notes.push(`An IPv6 MSS of ${mss6} is above ${IOS_MSS6[1]}, the highest ipv6 tcp adjust-mss takes on every platform, so that line is left out.`);
	else lines.push(` ipv6 tcp adjust-mss ${mss6}`);
	return lines;
}

const isTunnelInterface = (s: MtuSettings) => s.tunnel === 'gre' || s.tunnel === 'ipip' || (s.tunnel === 'none' && s.ipsec === 'tunnel');

function ios(s: MtuSettings, r: MtuResult): PlatformConfig {
	const blocks: ConfigBlock[] = [];
	const notes: string[] = [];
	const solveInner = s.mode === 'inner';
	const tunnel = isTunnelInterface(s);

	const tooLarge = r.outer > IOS_MAX_MTU || r.inner > IOS_MAX_MTU;
	if (tooLarge) notes.push(`${r.outer} is above ${IOS_MAX_MTU}, the most an IOS-XE interface takes, so no config is given.`);
	else if (tunnel) {
		const title = s.tunnel === 'none' ? 'IPsec virtual tunnel interface' : s.ipsec === 'none' ? 'Tunnel interface' : 'Tunnel interface, with tunnel protection';
		blocks.push(block(title, [`interface ${NAMES.iosTunnel}`, ...iosInner(s, r.inner, notes, true)]));
		if (s.tunnel === 'none') notes.push('This is for a virtual tunnel interface. With a crypto map instead, put the adjust-mss lines on the LAN interface.');
	}

	if (tooLarge) return { platform: 'Cisco IOS-XE', blocks, notes };
	if (s.pppoe && r.ppp !== undefined) {
		const dialer = [`interface ${NAMES.iosDialer}`, ` ip mtu ${r.ppp}`];
		if (r.ppp >= IPV6_MIN_MTU) dialer.push(` ipv6 mtu ${r.ppp}`);
		blocks.push(block('PPPoE dialer', dialer));
		if (r.ppp > 1500) notes.push(`The dialer’s own MTU is 1500 until it is raised, and ip mtu cannot be above it: raise it to ${r.ppp} first.`);
		if (!solveInner && r.outer > 1500) blocks.push(block('PPPoE access link (RFC 4638)', [`interface ${NAMES.iosWan}`, ` mtu ${r.outer}`]));
		if (s.tunnel === 'none' && s.ipsec === 'none')
			blocks.push(block('LAN interface, as Cisco documents for PPPoE', [`interface ${NAMES.iosLan}`, ...iosInner(s, r.inner, notes, false)]));
	} else if (!solveInner && (tunnel || s.mpls) && r.outer > 1500) {
		blocks.push(block('Underlay interface', [`interface ${NAMES.iosWan}`, ` mtu ${r.outer}`]));
	}
	if (!solveInner && !s.pppoe && (tunnel || s.mpls) && r.outer <= 1500)
		notes.push(`The underlay needs ${r.outer}, which a standard 1500-byte interface already carries.`);
	if (s.mpls && !solveInner && r.outer > 1500)
		notes.push('Labeled packets use the interface MTU unless mpls mtu is set. Some platforms need platform mpls mtu-enable first; check the platform guide.');

	if (s.tunnel === 'vxlan' || s.tunnel === 'geneve')
		notes.push(`${s.tunnel === 'vxlan' ? 'VXLAN' : 'GENEVE'} config is not offered for IOS-XE: Catalyst switches set their MTU differently from routers.`);
	if (s.tunnel === 'wireguard') notes.push('WireGuard is not a Cisco feature: see WireGuard on Linux.');
	if (s.ipsec === 'transport' && s.tunnel === 'none') notes.push('Transport mode without a tunnel has no interface of its own to set.');
	if (!blocks.length && !notes.length) notes.push(solveInner ? 'Nothing to set for a path with no tunnel. To size the underlay, solve for the underlay MTU.' : 'Nothing to set: no tunnel or MPLS on this path.');
	return { platform: 'Cisco IOS-XE', blocks, notes };
}

function nxos(s: MtuSettings, r: MtuResult): PlatformConfig {
	const blocks: ConfigBlock[] = [];
	const notes: string[] = [];
	const solveInner = s.mode === 'inner';
	const done = (...why: string[]): PlatformConfig => ({ platform: 'Cisco NX-OS', blocks: [], notes: why });

	if (s.pppoe) return done('Not offered: NX-OS has no PPPoE client.');
	if (s.ipsec !== 'none') return done('Not offered: NX-OS does not do IPsec.');
	if (s.tunnel === 'geneve' || s.tunnel === 'wireguard') return done(`Not offered: NX-OS has no ${s.tunnel === 'geneve' ? 'GENEVE' : 'WireGuard'}.`);

	if (s.tunnel === 'gre' || s.tunnel === 'ipip') {
		if (s.tunnel === 'gre' && (s.grekey || s.greseq)) return done('Not offered: NX-OS supports only the basic GRE header (RFC 2784), without keys or sequence numbers.');
		if (r.inner > NX_TUNNEL_MTU[1]) notes.push(`An MTU of ${r.inner} is above ${NX_TUNNEL_MTU[1]}, the highest a tunnel takes.`);
		else blocks.push(block('Tunnel interface', [`interface ${NAMES.nxTunnel}`, `  mtu ${r.inner}`]));
		notes.push('NX-OS cannot adjust the MSS of traffic passing through it: ip tcp mss sets only its own sessions. Hosts need a matching MTU, or working path MTU discovery.');
	}

	if (s.tunnel === 'vxlan') {
		if (solveInner) notes.push('To get the fabric interfaces’ MTU, solve for the underlay MTU.');
		else if (r.outer > NX_MAX_MTU) notes.push(`The underlay would need ${r.outer}, above ${NX_MAX_MTU}, the most an NX-OS interface takes.`);
		else {
			blocks.push(block('Every interface between the VTEPs', [`interface ${NAMES.nxUplink}`, `  mtu ${NX_MAX_MTU}`]));
			notes.push(`The underlay needs at least ${r.outer}. Cisco’s VXLAN guide sets ${NX_MAX_MTU} on every interface between the VTEPs.`);
		}
	} else if (!solveInner && (s.tunnel !== 'none' || s.mpls)) {
		if (r.outer > NX_MAX_MTU) notes.push(`The underlay would need ${r.outer}, above ${NX_MAX_MTU}, the most an NX-OS interface takes.`);
		else if (r.outer > 1500) blocks.push(block('Underlay interface', [`interface ${NAMES.nxUplink}`, `  mtu ${r.outer}`]));
		else notes.push(`The underlay needs ${r.outer}, which a standard 1500-byte interface already carries.`);
	}

	if (!blocks.length && !notes.length) notes.push(solveInner ? 'Nothing to set for a path with no tunnel. To size the underlay, solve for the underlay MTU.' : 'Nothing to set: no tunnel or MPLS on this path.');
	return { platform: 'Cisco NX-OS', blocks, notes };
}

function linux(r: MtuResult): PlatformConfig {
	const notes: string[] = [];
	const mss4 = r.inner - 40;
	const mss6 = r.inner - 60;
	const v6 = r.inner >= IPV6_MIN_MTU;
	if (!v6) notes.push(`${r.inner} is below 1280, the smallest MTU IPv6 allows, so the IPv6 rules are left out.`);
	const rule = (cmd: string, dir: string, mss: number) => `${cmd} -t mangle -A FORWARD ${dir} ${NAMES.wg} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss ${mss}`;
	const iptables = [rule('iptables', '-o', mss4), rule('iptables', '-i', mss4)];
	if (v6) iptables.push(rule('ip6tables', '-o', mss6), rule('ip6tables', '-i', mss6));
	const nft = (dir: string, family: string, mss: number) => `\t\t${dir} "${NAMES.wg}" meta nfproto ${family} tcp flags syn tcp option maxseg size set ${mss}`;
	const nftables = [
		'table inet mss-clamp {',
		'\tchain forward {',
		'\t\ttype filter hook forward priority mangle; policy accept;',
		nft('oifname', 'ipv4', mss4),
		nft('iifname', 'ipv4', mss4),
		...(v6 ? [nft('oifname', 'ipv6', mss6), nft('iifname', 'ipv6', mss6)] : []),
		'\t}',
		'}',
	];
	notes.push('Set the same MTU on both peers. The MSS rules are for a peer that routes traffic for other hosts; a host that only sends its own traffic needs just the MTU.');
	return {
		platform: 'WireGuard on Linux',
		blocks: [
			block(`wg-quick, in ${NAMES.wg}.conf`, ['[Interface]', `MTU = ${r.inner}`]),
			block('MSS clamp with iptables', iptables),
			block('Or with nftables', nftables),
		],
		notes,
	};
}
