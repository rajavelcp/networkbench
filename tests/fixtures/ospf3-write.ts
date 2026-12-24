// Writes an OSPFv3 database in the form IOS-XE prints "show ipv6 ospf database" detail output,
// with the field labels of the Cisco IOS IPv6 Command Reference's samples: for the parser's
// round trip, and to write the page's sample.
import { formatAddress } from '../../src/lib/ip';
import { idText } from '../../src/lib/ospf/paths';
import type { ExternalLsa, SummaryLsa } from '../../src/lib/ospf/spf';
import type { Database3, Prefix3 } from '../../src/lib/ospf/spf3';

const v6 = (value: bigint) => formatAddress(value, 6).toUpperCase();
const options = (bits: { v6?: boolean; r?: boolean } = {}) =>
	`  Options: (${[bits.v6 === false ? '' : 'V6-Bit', 'E-Bit', bits.r === false ? '' : 'R-bit', 'DC-Bit'].filter(Boolean).join(', ')})`;
// A checksum that differs from LSA to LSA, as a router's do (not a real Fletcher checksum).
const checksum = (text: string) => {
	let h = 7;
	for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 0xfff1;
	return `0x${(h + 0x1000).toString(16).toUpperCase().slice(-4)}`;
};
const header = (age: number | undefined, type: string, lsid: string, adv: bigint, bits?: { v6?: boolean; r?: boolean }, length = 40) => [
	`  LS age: ${age ?? 0}`,
	options(bits),
	`  LS Type: ${type}`,
	`  Link State ID: ${lsid}`,
	`  Advertising Router: ${idText(adv)}`,
	'  LS Seq Number: 80000002',
	`  Checksum: ${checksum(`${type} ${lsid} ${adv}`)}`,
	`  Length: ${length}`,
];
const prefixOptions = (p: { nu?: boolean; la?: boolean; p?: boolean }) => [p.nu ? 'NU' : '', p.la ? 'LA' : '', p.p ? 'P' : ''].filter(Boolean).join(', ') || 'None';

// prompt: write each section as the output of its own command ("leaf1#show ipv6 ospf database
// router"), leaving out empty sections, as a sample pasted from a router reads.
export function writeIos3(areas: { name: string; db: Database3 }[], externals: ExternalLsa[] = [], routerId = '192.0.2.1', prompt?: string): string {
	const head = `            OSPFv3 Router with ID (${routerId}) (Process ID 1)`;
	const out = prompt ? [] : [head, ''];
	// A section's title, after its command when there is a prompt; false to leave it out.
	const section = (title: string, command: string, count: number) => {
		if (prompt && !count) return false;
		if (prompt) out.push(`${prompt}#show ipv6 ospf database ${command}`, '', head, '');
		out.push(`                ${title}`, '');
		return true;
	};
	for (const { name, db } of areas) {
		section(`Router Link States (Area ${name})`, 'router', db.routers.length);
		for (const r of db.routers) {
			out.push(...header(r.age, 'Router Links', String(r.lsid), r.id, r, 24 + 16 * r.links.length));
			if (r.abr) out.push('  Area Border Router');
			if (r.asbr) out.push('  AS Boundary Router');
			out.push(`  Number of Links: ${r.links.length}`, '');
			for (const l of r.links) {
				const dr = l.kind === 'transit' ? ' (DR)' : '';
				out.push(
					`    Link connected to: ${l.kind === 'p2p' ? 'another Router (point-to-point)' : l.kind === 'transit' ? 'a Transit Network' : 'a Virtual Link'}`,
					`      Link Metric: ${l.metric}`,
					`      Local Interface ID: ${l.iface}`,
					`      Neighbor${dr} Interface ID: ${l.neighborIface}`,
					`      Neighbor${dr} Router ID: ${idText(l.neighbor)}`,
					'',
				);
			}
		}
		section(`Net Link States (Area ${name})`, 'network', db.networks.length);
		for (const n of db.networks) {
			out.push(...header(n.age, 'Network Links', `${n.iface} (Interface ID of Designated Router)`, n.dr), '');
			for (const a of n.attached) out.push(`        Attached Router: ${idText(a)}`);
			out.push('');
		}
		section(`Link (Type-8) Link States (Area ${name})`, 'link', db.links.length);
		for (const l of db.links) {
			out.push(...header(l.age, `Link-LSA (Interface: Ethernet1/${l.iface})`, `${l.iface} (Interface ID)`, l.adv), '  Router Priority: 1', `  Link Local Address: ${v6(l.linkLocal)}`, '  Number of Prefixes: 0', '');
		}
		section(`Intra Area Prefix Link States (Area ${name})`, 'prefix', db.prefixes.length);
		for (const p of db.prefixes) {
			out.push('  Routing Bit Set on this LSA', ...header(p.age, 'Intra-Area-Prefix-LSA', String(p.lsid), p.adv));
			out.push(
				`  Referenced LSA Type: ${p.ref.kind === 'router' ? '2001' : '2002'}`,
				`  Referenced Link State ID: ${p.ref.kind === 'router' ? 0 : p.ref.iface}`,
				`  Referenced Advertising Router: ${idText(p.ref.kind === 'router' ? p.ref.id : p.ref.dr)}`,
				`  Number of Prefixes: ${p.prefixes.length}`,
			);
			for (const x of p.prefixes as Prefix3[]) out.push(`  Prefix Address: ${v6(x.network)}`, `  Prefix Length: ${x.length}, Options: ${prefixOptions(x)}, Metric: ${x.metric}`);
			out.push('');
		}
		section(`Inter Area Prefix Link States (Area ${name})`, 'inter-area prefix', (db.summaries ?? []).length);
		(db.summaries ?? []).forEach((s: SummaryLsa, i) => {
			out.push('  Routing Bit Set on this LSA', ...header(s.age, 'Inter Area Prefix Links', String(i + 1), s.adv), `  Metric: ${s.metric}`, `  Prefix Address: ${v6(s.id)}`, `  Prefix Length: ${s.length}, Options: ${prefixOptions(s)}`, '');
		});
		section(`Inter Area Router Link States (Area ${name})`, 'inter-area router', (db.asbrSummaries ?? []).length);
		(db.asbrSummaries ?? []).forEach((s, i) => {
			out.push('  Routing Bit Set on this LSA', ...header(s.age, 'Inter Area Router Links', String(i + 1), s.adv), `  Metric: ${s.metric}`, `  Destination Router ID: ${idText(s.id)}`, '');
		});
		if ((db.nssa ?? []).length) {
			section(`Type-7 AS External Link States (Area ${name})`, 'nssa-external', (db.nssa ?? []).length);
			(db.nssa ?? []).forEach((e, i) => out.push(...external(e, i, 'NSSA External Link')));
		}
	}
	if (externals.length) {
		section('Type-5 AS External Link States', 'external', externals.length);
		externals.forEach((e, i) => out.push(...external(e, i, 'AS External Link')));
	}
	return out.join('\n');
}

function external(e: ExternalLsa, i: number, type: string): string[] {
	return [
		'  Routing Bit Set on this LSA',
		...header(e.age, type, String(i + 1), e.adv),
		`  Prefix Address: ${v6(e.network)}`,
		`  Prefix Length: ${e.length}, Options: ${prefixOptions({ nu: e.nu, p: e.translate })}`,
		`  Metric Type: ${e.type} (${e.type === 1 ? 'Comparable directly to link state metric' : 'Larger than any link state path'})`,
		`  Metric: ${e.metric}`,
		...(e.forward !== 0n ? [`  Forward Address: ${v6(e.forward)}`] : []),
		`  External Route Tag: ${e.tag}`,
		'',
	];
}
