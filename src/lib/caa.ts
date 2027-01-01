// The CAA cross-check for the domain health check: do the certificates in the Certificate
// Transparency logs (from crt.sh) come from certificate authorities the domain's CAA records
// allow (RFC 8659)? Lookups are passed in, as for the rest of the health check, so
// tests/caa.test.ts runs it against a made-up zone and made-up certificates.

import { type Query, answersOf } from './dns';
import { toolHref } from './dom';
import { listed, pluralCount } from './format';
import type { Check } from './health';

// The CAA identifiers each CA owner recognizes, from CCADB's "CAA Identifiers" report
// (ccadb.my.salesforce-sites.com/mozilla/CAAIdentifiersReport) as of 2026-11-15. A CA checks
// CAA against its owner's whole list, so DigiCert, for one, also accepts Amazon's identifiers.
// The first identifier is the one to suggest in a new record. `issuers` matches the O= field
// of a certificate's issuer, which is how a CT log names it. An issuer that matches no entry
// is reported as "cannot tell", never as not allowed, so only CAs whose issuing names are
// known are listed.
export interface Authority {
	name: string;
	issuers: RegExp;
	ids: string[];
}

export const AUTHORITIES: Authority[] = [
	{ name: 'Let’s Encrypt', issuers: /^Let's Encrypt$/i, ids: ['letsencrypt.org'] },
	{ name: 'Google Trust Services', issuers: /^Google Trust Services( LLC)?$/i, ids: ['pki.goog'] },
	{
		name: 'DigiCert',
		issuers: /^(DigiCert,? Inc\.?|Thawte,? Inc\.?|GeoTrust,? Inc\.?|RapidSSL|Symantec Corporation|QuoVadis Limited)$/i,
		ids: [
			'digicert.com', 'www.digicert.com', 'digicert.ne.jp', 'cybertrust.ne.jp', 'thawte.com', 'geotrust.com', 'rapidssl.com', 'symantec.com',
			'volusion.digitalcertvalidation.com', 'stratossl.digitalcertvalidation.com', 'intermediatecertificate.digitalcertvalidation.com',
			'1and1.digitalcertvalidation.com', 'amazon.com', 'amazontrust.com', 'awstrust.com', 'amazonaws.com', 'digitalcertvalidation.com', 'quovadisglobal.com',
		],
	},
	{
		name: 'Sectigo',
		// ZeroSSL's issuing CAs are Sectigo's, and Entrust's public TLS business is now Sectigo's.
		issuers: /^(Sectigo Limited|COMODO CA Limited|ZeroSSL|Entrust,? Inc\.?)$/i,
		ids: ['sectigo.com', 'comodo.com', 'comodoca.com', 'usertrust.com', 'trust-provider.com', 'entrust.net', 'affirmtrust.com'],
	},
	{ name: 'GlobalSign', issuers: /^GlobalSign( nv-sa)?$/i, ids: ['globalsign.com'] },
	{
		name: 'Amazon',
		issuers: /^Amazon$/i,
		ids: ['amazon.com', 'amazontrust.com', 'awstrust.com', 'amazonaws.com', 'aws.amazon.com', 'amazontrustservices.eu', 'amazonaws.eu', 'amznts.eu'],
	},
	{ name: 'Microsoft', issuers: /^Microsoft Corporation$/i, ids: ['microsoft.com'] },
	{ name: 'GoDaddy', issuers: /^(GoDaddy\.com,? Inc\.?|Starfield Technologies,? Inc\.?)$/i, ids: ['godaddy.com', 'starfieldtech.com'] },
	{ name: 'SSL.com', issuers: /^SSL Corporation$/i, ids: ['ssl.com'] },
	{ name: 'Buypass', issuers: /^Buypass AS(-\d+)?$/i, ids: ['buypass.com', 'buypass.no'] },
	{ name: 'HARICA', issuers: /^Hellenic Academic and Research Institutions CA$/i, ids: ['harica.gr'] },
	{ name: 'Certum', issuers: /^(Asseco Data Systems S\.A\.|Unizeto Technologies S\.A\.)$/i, ids: ['certum.pl', 'certum.eu'] },
	{ name: 'IdenTrust', issuers: /^IdenTrust$/i, ids: ['identrust.com', 'www.identrust.com'] },
	{ name: 'Certainly', issuers: /^Certainly$/i, ids: ['certainly.com'] },
	{ name: 'TrustAsia', issuers: /^TrustAsia Technologies,? Inc\.?$/i, ids: ['trustasia.com'] },
	{ name: 'SwissSign', issuers: /^SwissSign AG$/i, ids: ['swisssign.com'] },
];

// What crt.sh returns for each certificate (output=json). Times are UTC without a zone.
export interface CrtShEntry {
	id: number;
	issuer_name: string;
	name_value: string;
	not_before: string;
	not_after: string;
}

export interface Certificate {
	id: number;
	issuer: string;
	names: string[];
	from: number;
	until: number;
}

export function parseCrtSh(entries: CrtShEntry[]): Certificate[] {
	return entries.map((e) => ({
		id: e.id,
		issuer: e.issuer_name,
		names: [...new Set(e.name_value.split('\n').map((n) => n.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean))],
		from: Date.parse(`${e.not_before}Z`),
		until: Date.parse(`${e.not_after}Z`),
	}));
}

// The O= field of an issuer's name: "C=US, O=Let's Encrypt, CN=R11" gives "Let's Encrypt".
export function issuerOrg(dn: string): string {
	const match = dn.match(/(?:^|,\s*)O=("([^"]*)"|[^,]*)/);
	return (match?.[2] ?? match?.[1] ?? '').trim();
}

export const authorityOf = (dn: string) => AUTHORITIES.find((a) => a.issuers.test(issuerOrg(dn))) ?? null;

// A CAA record set as RFC 8659 reads it. `issue` and `issuewild` hold the issuer domain of each
// property, '' for one that allows no CA (";"). `critical` is set by a critical flag on a tag
// this check does not know, which forbids every CA from issuing.
export interface CaaSet {
	issue: string[];
	issuewild: string[];
	critical: boolean;
}

export function parseCaa(records: string[]): CaaSet {
	const set: CaaSet = { issue: [], issuewild: [], critical: false };
	for (const record of records) {
		const match = record.match(/^\s*(\d+)\s+(\S+)\s+"?(.*?)"?\s*$/);
		if (!match) continue;
		const [, flags, tag, value] = match;
		const name = tag.toLowerCase();
		if (name === 'issue' || name === 'issuewild') set[name].push(value.split(';')[0].trim().toLowerCase());
		else if (Number(flags) & 128 && !['iodef', 'contactemail', 'contactphone', 'issuemail', 'issuevmc'].includes(name)) set.critical = true;
	}
	return set;
}

// The issuer domains allowed for a name, or null when any CA may issue: a set with no issue
// property (and, for a wildcard, no issuewild either) restricts nothing.
export function allowedBy(set: CaaSet, wildcard: boolean): string[] | null {
	const props = wildcard && set.issuewild.length ? set.issuewild : set.issue;
	return props.length ? props.filter(Boolean) : null;
}

const day = (time: number) => new Date(time).toISOString().slice(0, 10);
// DNS queries the check may make for names below the domain. Each name needs at least one; a
// large site can have hundreds, and the rest are reported as not checked.
export const QUERY_BUDGET = 40;

export async function caaCrossCheck(domain: string, apexCaa: string[], certs: Certificate[], query: Query, now: number): Promise<Check[]> {
	const href = toolHref('dns', domain, '&t=CAA');
	const valid = certs.filter((c) => c.from <= now && now < c.until);
	if (!valid.length) {
		return [{ area: 'Certificates', level: 'info', title: 'No valid certificates in the CT logs', detail: `No certificate for ${domain} or its subdomains is valid now, so there is nothing to compare with CAA.` }];
	}

	// The relevant CAA set for a name (RFC 8659, 3): its own records, which the resolver takes
	// from a CNAME target, or else the nearest parent's. Each name's answer is kept, so the
	// tree is queried once. Climbing stops below the top-level domain.
	const records = new Map<string, string[] | Error>([[domain, apexCaa]]);
	let queries = 0;
	async function relevant(name: string): Promise<{ at: string; set: CaaSet } | 'error' | 'budget'> {
		const labels = name.split('.');
		for (let i = 0; i < labels.length - 1; i++) {
			const at = labels.slice(i).join('.');
			let found = records.get(at);
			if (!found) {
				if (queries >= QUERY_BUDGET) return 'budget';
				queries++;
				found = await query(at, 'CAA').then(
					(reply) => answersOf(reply, 'CAA'),
					(error: unknown) => (error instanceof Error ? error : new Error(String(error))),
				);
				records.set(at, found);
			}
			if (found instanceof Error) return 'error';
			if (found.length) return { at, set: parseCaa(found) };
		}
		return { at: '', set: parseCaa([]) };
	}

	// Names under the domain, those whose CA the apex does not allow first, as they are the
	// ones that may be findings.
	const apexSet = parseCaa(apexCaa);
	const inDomain = (name: string) => {
		const base = name.replace(/^\*\./, '');
		return base === domain || base.endsWith(`.${domain}`);
	};
	const pairs = valid.flatMap((cert) => cert.names.filter(inDomain).map((name) => ({ cert, name, authority: authorityOf(cert.issuer) })));
	const suspicious = (p: (typeof pairs)[number]) => {
		const allowed = allowedBy(apexSet, p.name.startsWith('*.'));
		return !!allowed && !!p.authority && !p.authority.ids.some((id) => allowed.includes(id));
	};
	pairs.sort((a, b) => Number(suspicious(b)) - Number(suspicious(a)));
	// Issuers this check cannot name, whether or not CAA restricts them.
	const unknown = [...new Set(pairs.filter((p) => !p.authority).map((p) => issuerOrg(p.cert.issuer) || p.cert.issuer))];

	const notAllowed = new Map<Certificate, { name: string; at: string; allowed: string[] }>();
	const checked = new Set<Certificate>();
	const unknownIssuers = new Set<string>();
	const unchecked = new Set<string>();
	const criticalAt = new Set<string>();
	const issuedBy = new Set<Authority>();
	for (const pair of pairs) {
		const { cert, name, authority } = pair;
		if (authority) issuedBy.add(authority);
		const wildcard = name.startsWith('*.');
		const found = await relevant(wildcard ? name.slice(2) : name);
		if (found === 'error' || found === 'budget') {
			unchecked.add(name);
			continue;
		}
		if (found.set.critical) {
			criticalAt.add(found.at);
			continue;
		}
		const allowed = allowedBy(found.set, wildcard);
		if (!allowed) continue;
		if (!authority) {
			unknownIssuers.add(issuerOrg(cert.issuer) || cert.issuer);
			continue;
		}
		checked.add(cert);
		if (!authority.ids.some((id) => allowed.includes(id)) && !notAllowed.has(cert)) notAllowed.set(cert, { name, at: found.at, allowed });
	}

	const out: Check[] = [];
	const authorities = [...issuedBy].map((a) => a.name);
	if (notAllowed.size) {
		const items = [...notAllowed].map(([cert, n]) => {
			const by = authorityOf(cert.issuer)!.name;
			const allows = n.allowed.length ? `allows ${n.allowed.join(', ')}` : 'allows no CA';
			return `${n.name}: ${by}, issued ${day(cert.from)} (CAA at ${n.at} ${allows})`;
		});
		out.push({
			area: 'Certificates',
			level: 'warn',
			title: `${notAllowed.size} valid ${notAllowed.size === 1 ? 'certificate comes' : 'certificates come'} from a CA that CAA does not allow`,
			detail: `${items.join('\n')}\nEither CAA changed after ${notAllowed.size === 1 ? 'it was' : 'they were'} issued, or the CA did not follow it. If you use that CA, add it to CAA; if you do not, ask it to revoke the certificate.`,
			href,
		});
	} else if (checked.size) {
		const by = [...new Set([...checked].map((c) => authorityOf(c.issuer)!.name))];
		out.push({
			area: 'Certificates',
			level: 'pass',
			title: 'Valid certificates come from CAs that CAA allows',
			detail: `${pluralCount(checked.size, 'valid certificate')}, from ${listed(by)}.`,
			href,
		});
	}

	// Without a CAA record, suggest one built from the CAs actually in use.
	if (!apexCaa.length && authorities.length) {
		const suggested = [...issuedBy].map((a) => `0 issue "${a.ids[0]}"`);
		out.push({
			area: 'Certificates',
			level: 'info',
			title: 'A CAA record to match the certificates in use',
			detail: `Valid certificates come from ${listed(authorities)}. Publishing this at ${domain} limits issuing to them:\n${suggested.join('\n')}${unknown.length ? `\nAdd the CAA identifier of ${listed(unknown)} as well; this check does not know it.` : ''}`,
			href,
		});
	}

	// CAs the apex allows that issued none of the valid certificates. Left out while an issuer
	// is unknown: it may be one of those CAs under a name the table does not have.
	const unused = [...new Set([...apexSet.issue, ...apexSet.issuewild])].filter((id) => {
		if (unknown.length) return false;
		const owner = AUTHORITIES.find((a) => a.ids.includes(id));
		return id && owner && ![...issuedBy].some((a) => a.ids.includes(id));
	});
	if (unused.length) {
		out.push({
			area: 'Certificates',
			level: 'info',
			title: 'CAA allows CAs with no valid certificate',
			detail: `${unused.join(', ')} ${unused.length === 1 ? 'is' : 'are'} allowed, but no valid certificate comes from ${unused.length === 1 ? 'it' : 'them'}. If you no longer use ${unused.length === 1 ? 'it' : 'them'}, removing ${unused.length === 1 ? 'it' : 'them'} narrows who can issue.`,
			href,
		});
	}

	if (unknownIssuers.size && apexCaa.length) {
		out.push({ area: 'Certificates', level: 'info', title: 'Some issuers could not be checked', detail: `This check does not know the CAA identifiers of ${listed([...unknownIssuers])}, so it cannot tell whether CAA allows them.` });
	}
	if (criticalAt.size) {
		out.push({ area: 'Certificates', level: 'info', title: 'CAA has a critical property this check does not know', detail: `At ${listed([...criticalAt])}. A CA that does not understand it must refuse to issue, so certificates for those names were not checked.`, href });
	}
	if (unchecked.size) {
		out.push({
			area: 'Certificates',
			level: 'info',
			title: `${unchecked.size.toLocaleString('en')} ${unchecked.size === 1 ? 'name was' : 'names were'} not checked`,
			detail: `Their CAA lookups failed, or there were more names than the ${QUERY_BUDGET} DNS lookups this check makes.`,
		});
	}
	return out;
}

// The whole Certificates section: the domain's CAA records and its certificates from crt.sh,
// compared. crt.sh is slow and often busy, so a failure there is a note, never a failing grade.
export async function certificateChecks(
	domain: string,
	services: { query: Query; certificates: (domain: string) => Promise<CrtShEntry[]>; now: number },
): Promise<Check[]> {
	let entries: CrtShEntry[];
	try {
		entries = await services.certificates(domain);
	} catch (error) {
		console.error('crt.sh failed', error);
		return [{ area: 'Certificates', level: 'info', title: 'Certificates not checked', detail: 'The Certificate Transparency search (crt.sh) did not answer. It is often busy; try again in a few minutes.', unchecked: 'area' }];
	}
	const apex = await services.query(domain, 'CAA').then(
		(reply) => answersOf(reply, 'CAA'),
		() => null,
	);
	if (!apex) return [{ area: 'Certificates', level: 'info', title: 'Certificates not checked', detail: `The CAA records of ${domain} could not be looked up.`, unchecked: 'area' }];
	return caaCrossCheck(domain, apex, parseCrtSh(entries), services.query, services.now);
}
