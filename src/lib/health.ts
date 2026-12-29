// The domain health check: every check the page shows, graded pass, warning, fail or info. The
// DNS and registry lookups are passed in (Services), so the page gives it the real ones and
// tests/health.test.ts a made-up zone and a fixed date. The page only displays the result.

import { type Query, type Reply, answersOf, explainSpf, nestedLookups } from './dns';
import { toolHref } from './dom';
import { listed, plural } from './format';
import { type Entity, type RdapEvent, day, findRole, relative, vcardText } from './rdap';
import { describeFailure } from './service';

export type Level = 'fail' | 'warn' | 'pass' | 'info';
export type Area = 'DNS' | 'Web' | 'Email' | 'Registration' | 'Certificates';

export interface Check {
	area: Area;
	level: Level;
	title: string;
	detail: string;
	href?: string;
	// The area as a whole was not checked, as a service did not answer, so the summary cannot speak for it.
	unchecked?: true;
}

const AREAS: Area[] = ['DNS', 'Web', 'Email', 'Certificates', 'Registration'];
const inWords = (area: Area) => (area === 'DNS' ? area : area.toLowerCase());

// The sentence over the report, and its color. It never calls healthy what was not looked at: an
// area that a service left unchecked, or one still being searched (`pending`), is named.
export function healthSummary(checks: Check[], pending: Area[] = []): { words: string; level: 'bad' | 'warn' | 'ok' | '' } {
	const count = (level: Level) => checks.filter((c) => c.level === level).length;
	const missed = AREAS.filter((area) => checks.some((c) => c.area === area && c.unchecked));
	const were = (areas: Area[]) => {
		const words = listed(areas.map(inWords));
		return `${words[0].toUpperCase()}${words.slice(1)} ${areas.length > 1 || areas[0] === 'Certificates' ? 'were' : 'was'}`;
	};
	const gap = missed.length ? ` ${were(missed)} not checked.` : '';
	const fails = count('fail');
	const warns = count('warn');
	if (fails) return { words: `${plural(fails, 'problem')} to fix${warns ? `, and ${plural(warns, 'warning')}` : ''}.${gap}`, level: 'bad' };
	if (warns) return { words: `No failures, but ${plural(warns, 'warning')} worth a look.${gap}`, level: 'warn' };
	if (!missed.length && !pending.length) return { words: 'Everything checked looks healthy.', level: 'ok' };
	const looked = AREAS.filter((area) => !missed.includes(area) && !pending.includes(area) && checks.some((c) => c.area === area));
	const still = pending.length ? ` The search for ${listed(pending.map(inWords))} is still running.` : '';
	return { words: `No problems in ${listed(looked.map(inWords))}.${gap}${still}`, level: '' };
}

export interface Services {
	// A DNS query; it may throw when the resolver cannot be reached.
	query: Query;
	// The RDAP base URL for a TLD, from IANA's list, or undefined when the registry has none.
	rdapBase: (tld: string) => Promise<string | undefined>;
	// An RDAP record, or null when the registry has none (404).
	rdap: <T>(url: string) => Promise<T | null>;
	now: number;
}

export type Outcome =
	| { kind: 'checks'; checks: Check[] }
	| { kind: 'no-dns'; error: string }
	| { kind: 'nxdomain' }
	| { kind: 'no-ns' };

interface Domain {
	ldhName?: string;
	status?: string[];
	events?: RdapEvent[];
	entities?: Entity[];
	links?: { rel?: string; href?: string; type?: string }[];
}

// Selectors the big mail services and common software use.
export const DKIM_SELECTORS = [
	'google', 'selector1', 'selector2', 'k1', 'k2', 'k3', 'default', 'dkim', 'mail', 's1', 's2', 'sig1', 'key1',
	'protonmail', 'protonmail2', 'protonmail3', 'fm1', 'fm2', 'fm3', 'zoho', 'mandrill', 'smtp', 'mxvault',
];

// What was typed, as a domain: without scheme, user, path, port or a leading www.
export function normalize(text: string): string | null {
	const name = text.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^[^@/]*@/, '').split(/[/?#:]/)[0].replace(/\.$/, '').replace(/^www\./, '');
	return /^([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(name) ? name : null;
}


// Host names and addresses go one per line in a detail, so a phone never breaks one in the
// middle; the page keeps the line breaks.
const lines = (items: string[]) => items.join('\n');

// SOA timers against the usual recommendations (RFC 1912, RFC 2308).
export function soaCheck(soa: string): Check {
	const [, , , refresh, retry, expire, minimum] = soa.split(/\s+/).map((v, i) => (i >= 2 ? Number(v) : v)) as [string, string, number, number, number, number, number];
	const problems: string[] = [];
	if (!(refresh >= 1200 && refresh <= 86400)) problems.push(`refresh ${refresh} s (usual: 20 min to 1 day)`);
	if (!(retry >= 120 && retry < refresh)) problems.push(`retry ${retry} s (should be shorter than refresh)`);
	if (!(expire >= 604800 && expire <= 2419200)) problems.push(`expire ${expire} s (usual: 1 to 4 weeks)`);
	if (!(minimum >= 60 && minimum <= 86400)) problems.push(`negative-caching TTL ${minimum} s (usual: 1 minute to 1 day)`);
	return problems.length
		? { area: 'DNS', level: 'warn', title: 'SOA timers are unusual', detail: `Check ${problems.join('; ')}.` }
		: { area: 'DNS', level: 'pass', title: 'SOA timers are within the usual ranges', detail: `Refresh ${refresh} s, retry ${retry} s, expire ${expire} s, negative caching ${minimum} s.` };
}

export async function healthCheck(domain: string, services: Services): Promise<Outcome> {
	// A query that cannot be answered counts as no answer; the reason is kept in case nothing
	// answers at all.
	let lastDnsError = '';
	const q = (name: string, type: string) =>
		services.query(name, type).catch((error): Reply => {
			lastDnsError = error instanceof Error ? error.message : String(error);
			return { Status: -1, AD: false };
		});

	async function dnsChecks(ns: string[], soa: string[], signed: { ds: number; dnskey: number; ad: boolean }, caa: string[]): Promise<Check[]> {
		const out: Check[] = [];
		const nsHref = toolHref('dns', domain, '&t=NS');
		if (ns.length >= 2) out.push({ area: 'DNS', level: 'pass', title: `${ns.length} name servers`, detail: lines(ns), href: nsHref });
		else out.push({ area: 'DNS', level: 'fail', title: 'Only one name server', detail: `${ns[0]} is the only one, so the domain stops resolving if it fails. Use at least two.`, href: nsHref });

		// Every name server needs an address; IPv6 on them lets IPv6-only resolvers reach the domain.
		const addresses = await Promise.all(ns.map(async (n) => ({ v4: answersOf(await q(n, 'A'), 'A'), v6: answersOf(await q(n, 'AAAA'), 'AAAA') })));
		const dead = ns.filter((_, i) => !addresses[i].v4.length && !addresses[i].v6.length);
		if (dead.length) out.push({ area: 'DNS', level: 'fail', title: 'Some name servers do not resolve', detail: `${dead.join(', ')} has no address.` });
		const v6 = addresses.filter((a) => a.v6.length).length;
		out.push(
			v6 === ns.length
				? { area: 'DNS', level: 'pass', title: 'Name servers have IPv6', detail: 'All of them can be reached over IPv6.' }
				: { area: 'DNS', level: v6 ? 'info' : 'warn', title: v6 ? 'Some name servers lack IPv6' : 'Name servers have no IPv6', detail: `${v6} of ${ns.length} have an IPv6 address.` },
		);

		if (soa[0]) out.push({ ...soaCheck(soa[0]), href: toolHref('dns', domain, '&t=SOA') });
		else out.push({ area: 'DNS', level: 'fail', title: 'No SOA record', detail: 'Every zone needs one.' });

		const dsHref = toolHref('dns', domain, '&t=DS');
		if (signed.ds && signed.ad) out.push({ area: 'DNS', level: 'pass', title: 'DNSSEC is on and validates', detail: 'Answers are signed and the chain of trust from the parent zone checks out.', href: dsHref });
		else if (signed.ds) out.push({ area: 'DNS', level: 'fail', title: 'DNSSEC is broken', detail: 'The parent zone has a DS record, but the answers do not validate. Validating resolvers may treat the domain as down.', href: dsHref });
		else if (signed.dnskey) out.push({ area: 'DNS', level: 'warn', title: 'DNSSEC is half set up', detail: 'The zone is signed, but there is no DS record at the registrar, so nothing is protected yet.', href: dsHref });
		else out.push({ area: 'DNS', level: 'info', title: 'DNSSEC is off', detail: 'Answers are not signed. Turning it on protects against forged DNS answers.', href: dsHref });

		const issuers = caa.map((c) => c.match(/\bissue(?:wild)?\s+"?([^";\s]*)/i)?.[1]).filter((v): v is string => v !== undefined);
		out.push(
			caa.length
				? { area: 'DNS', level: 'pass', title: 'CAA limits who can issue certificates', detail: issuers.length ? `Allowed: ${[...new Set(issuers.map((i) => i || 'none'))].join(', ')}.` : caa.join('; '), href: toolHref('dns', domain, '&t=CAA') }
				: { area: 'DNS', level: 'warn', title: 'No CAA record', detail: 'Any certificate authority may issue certificates for the domain. A CAA record limits it to the ones you use.', href: toolHref('dns', domain, '&t=CAA') },
		);
		return out;
	}

	function webChecks(a: string[], aaaa: string[], www: Reply): Check[] {
		const out: Check[] = [];
		const href = toolHref('dns', domain);
		if (a.length || aaaa.length) out.push({ area: 'Web', level: 'pass', title: `${domain} has an address`, detail: lines([...a, ...aaaa]), href });
		else out.push({ area: 'Web', level: 'warn', title: `${domain} has no address`, detail: 'Typing the bare domain into a browser goes nowhere. Add an A or AAAA record, or a redirect to www.', href });
		if (a.length || aaaa.length)
			out.push(
				aaaa.length
					? { area: 'Web', level: 'pass', title: 'Website has IPv6', detail: lines(aaaa) }
					: { area: 'Web', level: 'warn', title: 'Website has no IPv6', detail: 'There is an A record but no AAAA record, so IPv6-only visitors go through translation, if they can reach it at all.' },
			);
		const wwwAnswers = (www.Answer ?? []).length;
		out.push(
			wwwAnswers
				? { area: 'Web', level: 'pass', title: `www.${domain} resolves`, detail: answersOf(www, 'CNAME')[0] ? `An alias for ${answersOf(www, 'CNAME')[0]}.` : 'It has its own address.', href: toolHref('dns', `www.${domain}`) }
				: { area: 'Web', level: 'info', title: `www.${domain} does not resolve`, detail: 'Fine if nobody uses it, but many people still type www.' },
		);
		return out;
	}

	async function emailChecks(mx: string[], spf: string[], dmarc: string[], mtaSts: string[], tlsRpt: string[]): Promise<Check[]> {
		const out: Check[] = [];
		const emailHref = toolHref('dns', domain, '&t=email');
		const nullMx = mx.length === 1 && /^0\s+\.?$/.test(mx[0]);
		const hosts = nullMx ? [] : mx.map((m) => m.split(/\s+/)[1]?.replace(/\.$/, '') ?? m);
		const receives = hosts.length > 0;

		if (nullMx) out.push({ area: 'Email', level: 'pass', title: 'Declares that it receives no mail', detail: 'A null MX record (0 .) tells senders not to try.', href: emailHref });
		else if (receives) out.push({ area: 'Email', level: 'pass', title: plural(hosts.length, 'mail server'), detail: lines(hosts), href: emailHref });
		else out.push({ area: 'Email', level: 'info', title: 'No MX records', detail: 'Mail to this domain falls back to its A record or fails. If it should get no mail, publish a null MX (0 .).', href: emailHref });

		if (receives) {
			const resolved = await Promise.all(hosts.map(async (h) => ({ v4: answersOf(await q(h, 'A'), 'A').length, v6: answersOf(await q(h, 'AAAA'), 'AAAA').length })));
			const dead = hosts.filter((_, i) => !resolved[i].v4 && !resolved[i].v6);
			if (dead.length) out.push({ area: 'Email', level: 'fail', title: 'Some mail servers do not resolve', detail: `${dead.join(', ')} has no address, so mail sent there bounces or waits.` });
			const v6 = resolved.filter((r) => r.v6).length;
			out.push(
				v6
					? { area: 'Email', level: 'pass', title: 'Mail servers have IPv6', detail: `${v6} of ${hosts.length} can be reached over IPv6.` }
					: { area: 'Email', level: 'info', title: 'Mail servers have no IPv6', detail: 'IPv6-only senders cannot deliver directly. Rare today, but growing.' },
			);
		}

		// SPF: one record, a hard or soft fail at the end, and at most 10 lookups.
		if (!spf.length) {
			out.push({
				area: 'Email',
				level: receives ? 'fail' : 'warn',
				title: 'No SPF record',
				detail: receives ? 'Anyone can send mail claiming to be from this domain.' : 'Anyone can send mail claiming to be from this domain. If it sends no mail, publish "v=spf1 -all".',
				href: emailHref,
			});
		} else if (spf.length > 1) {
			out.push({ area: 'Email', level: 'fail', title: 'More than one SPF record', detail: 'Receivers treat this as an error, so SPF fails for every message. Merge them into one.', href: emailHref });
		} else {
			const terms = spf[0].split(/\s+/).slice(1).filter(Boolean);
			const explained = terms.map(explainSpf);
			// A failed lookup inside an include must not sink the whole report: count it as unknown.
			const nested = await Promise.all(explained.map((e) => (e.target ? nestedLookups(e.target, new Set([domain]), services.query).catch(() => null) : Promise.resolve(0))));
			const unresolved = explained.filter((e, i) => e.target && nested[i] === null).map((e) => e.target!);
			const lookups = explained.reduce((sum, e, i) => sum + e.lookups + (nested[i] ?? 0), 0);
			const all = terms.find((t) => /^[+\-~?]?all$/i.test(t));
			if (unresolved.length && lookups <= 10)
				out.push({ area: 'Email', level: 'warn', title: 'SPF lookups could not all be counted', detail: `${spf[0]} — the SPF record of ${unresolved.join(', ')} did not load, so the total is at least ${lookups} of 10.`, href: emailHref });
			else if (lookups > 10) out.push({ area: 'Email', level: 'fail', title: 'SPF needs too many DNS lookups', detail: `${lookups} lookups, over the limit of 10, so receivers return an error and SPF fails.`, href: emailHref });
			else if (all && /^\+?all$/i.test(all)) out.push({ area: 'Email', level: 'fail', title: 'SPF allows every server', detail: '"+all" lets anyone send as this domain. Use "-all" or "~all".', href: emailHref });
			else if (all && /^\?all$/i.test(all))
				out.push({ area: 'Email', level: 'warn', title: 'SPF ends with ?all', detail: '"?all" marks mail from servers not listed as neutral, not as failing. Use "-all" or "~all".', href: emailHref });
			else if (!all && !/redirect=/i.test(spf[0])) out.push({ area: 'Email', level: 'warn', title: 'SPF does not end with -all or ~all', detail: 'Mail from servers not listed is not marked as failing.', href: emailHref });
			else out.push({ area: 'Email', level: 'pass', title: 'SPF is set up', detail: `${lines(spf[0].split(/\s+/))}\n(${plural(lookups, 'lookup')} of 10)`, href: emailHref });
		}

		// DMARC (RFC 7489, 6.6.3): exactly one record, with a policy that does something and
		// someone receiving the reports. More than one record, or one with no valid policy and no
		// report address, means receivers apply no DMARC at all.
		const records = dmarc.filter((t) => /^v=DMARC1(\s*;|\s*$)/i.test(t));
		const ignored = 'so receivers apply no DMARC at all';
		if (!records.length) {
			out.push({ area: 'Email', level: receives || spf.length ? 'fail' : 'warn', title: 'No DMARC record', detail: `Nothing at _dmarc.${domain} tells receivers what to do with mail that fails SPF and DKIM.`, href: emailHref });
		} else if (records.length > 1) {
			out.push({ area: 'Email', level: 'fail', title: 'More than one DMARC record', detail: `_dmarc.${domain} has ${records.length} records, ${ignored}. Merge them into one.`, href: emailHref });
		} else {
			const record = records[0];
			const tag = (name: string) => record.match(new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*([^;]*)`, 'i'))?.[1]?.trim();
			const policy = tag('p')?.toLowerCase();
			const rua = !!tag('rua');
			if (policy === 'reject' || policy === 'quarantine')
				out.push({ area: 'Email', level: rua ? 'pass' : 'warn', title: `DMARC policy is ${policy}`, detail: rua ? record : `${record}. No rua address, so nobody receives the reports.`, href: emailHref });
			else if (policy === 'none')
				out.push({ area: 'Email', level: 'warn', title: 'DMARC policy is none', detail: 'Reports only: failing mail is still delivered. Move to quarantine or reject once the reports look clean.', href: emailHref });
			else if (rua)
				out.push({ area: 'Email', level: 'warn', title: 'DMARC has no valid policy', detail: `${record}. Without a valid p= tag, receivers treat it as p=none: reports only, failing mail is still delivered.`, href: emailHref });
			else out.push({ area: 'Email', level: 'fail', title: 'DMARC record is not valid', detail: `${record}. It has no valid p= tag and no rua address, ${ignored}.`, href: emailHref });
		}

		// DKIM keys can sit under any selector name, so only common ones can be tried.
		const found = (
			await Promise.all(DKIM_SELECTORS.map(async (s) => (answersOf(await q(`${s}._domainkey.${domain}`, 'TXT'), 'TXT').some((t) => /p=|k=|v=DKIM1/i.test(t)) ? s : null)))
		).filter((s): s is string => !!s);
		out.push(
			found.length
				? { area: 'Email', level: 'pass', title: `DKIM keys found`, detail: `Selectors: ${found.join(', ')}.`, href: toolHref('dns', `${found[0]}._domainkey.${domain}`, '&t=TXT') }
				: { area: 'Email', level: 'info', title: 'No DKIM key under common selectors', detail: 'DKIM may still be set up under another selector. The analyzer for a message’s headers shows the one in use.', href: '/tools/headers/' },
		);

		if (receives) {
			const sts = mtaSts.some((t) => /^v=STSv1/i.test(t));
			const rpt = tlsRpt.some((t) => /^v=TLSRPTv1/i.test(t));
			out.push(
				sts
					? { area: 'Email', level: 'pass', title: 'MTA-STS is on', detail: `Senders must use TLS to deliver.${rpt ? ' TLS reporting is on too.' : ' Add a TLS-RPT record to get failure reports.'}` }
					: { area: 'Email', level: 'info', title: 'No MTA-STS', detail: `Senders may fall back to unencrypted delivery if TLS fails.${rpt ? ' TLS reporting is on.' : ''}` },
			);
		}
		return out;
	}

	async function registrationChecks(): Promise<Check[]> {
		const href = toolHref('whois', domain);
		try {
			const tld = domain.split('.').pop()!;
			const base = await services.rdapBase(tld);
			if (!base) return [{ area: 'Registration', level: 'info', title: 'Expiry not checked', detail: `The .${tld} registry does not offer RDAP.`, href, unchecked: true }];

			// The registered domain is the longest name the registry knows.
			const labels = domain.split('.');
			let found: Domain | null = null;
			for (let i = Math.max(0, labels.length - 4); i <= labels.length - 2 && !found; i++) found = await services.rdap<Domain>(`${base}domain/${labels.slice(i).join('.')}`);
			if (!found) return [{ area: 'Registration', level: 'fail', title: 'Not registered', detail: `The .${tld} registry has no record of ${domain}.`, href }];

			const related = found.links?.find((l) => l.rel === 'related' && l.type?.includes('rdap') && l.href);
			const registrar = related ? await services.rdap<Domain>(related.href!).catch(() => null) : null;
			const expires = [found, registrar].flatMap((d) => d?.events ?? []).find((e) => e.eventAction === 'expiration')?.eventDate;
			const out: Check[] = [];
			if (expires) {
				const days = (Date.parse(expires) - services.now) / 86400000;
				out.push({
					area: 'Registration',
					level: days < 7 ? 'fail' : days < 30 ? 'warn' : 'pass',
					title: days < 0 ? 'Registration has expired' : `Registration expires ${relative(expires, services.now)}`,
					detail: `On ${day(expires)}.${days < 30 ? ' Renew it, or check auto-renew is on.' : ''}`,
					href,
				});
			} else {
				out.push({ area: 'Registration', level: 'info', title: 'Expiry not checked', detail: `The .${tld} registry does not publish the expiry date.`, href });
			}
			const holds = (found.status ?? []).filter((s) => /hold|redemption|pending delete/i.test(s));
			if (holds.length) out.push({ area: 'Registration', level: 'fail', title: 'Domain is on hold', detail: `Status: ${holds.join(', ')}. It may not resolve until this is cleared.`, href });
			const lock = (found.status ?? []).some((s) => /transfer prohibited/i.test(s));
			out.push(
				lock
					? { area: 'Registration', level: 'pass', title: 'Transfer lock is on', detail: 'The domain cannot be moved to another registrar without unlocking it first.', href }
					: { area: 'Registration', level: 'warn', title: 'No transfer lock', detail: 'Turn on the registrar lock so the domain cannot be transferred away without your say.', href },
			);
			const name = vcardText(findRole(found.entities, 'registrar') ?? findRole(registrar?.entities, 'registrar'), 'fn');
			if (name) out.push({ area: 'Registration', level: 'info', title: 'Registrar', detail: name, href });
			return out;
		} catch (error) {
			console.error('RDAP failed', error);
			return [{ area: 'Registration', level: 'info', title: 'Registration not checked', detail: describeFailure(error), href, unchecked: true }];
		}
	}

	const [nsReply, soa, a, aaaa, www, mx, txt, dmarc, caa, ds, dnskey, mtaSts, tlsRpt] = await Promise.all([
		q(domain, 'NS'), q(domain, 'SOA'), q(domain, 'A'), q(domain, 'AAAA'), q(`www.${domain}`, 'A'), q(domain, 'MX'), q(domain, 'TXT'),
		q(`_dmarc.${domain}`, 'TXT'), q(domain, 'CAA'), q(domain, 'DS'), q(domain, 'DNSKEY'), q(`_mta-sts.${domain}`, 'TXT'), q(`_smtp._tls.${domain}`, 'TXT'),
	]);
	if (nsReply.Status === -1) return { kind: 'no-dns', error: lastDnsError };
	if (nsReply.Status === 3) return { kind: 'nxdomain' };
	const ns = answersOf(nsReply, 'NS');
	if (!ns.length) return { kind: 'no-ns' };

	const spf = answersOf(txt, 'TXT').filter((t) => /^v=spf1(\s|$)/i.test(t));
	const [dnsList, emailList, registration] = await Promise.all([
		dnsChecks(ns, answersOf(soa, 'SOA'), { ds: answersOf(ds, 'DS').length, dnskey: answersOf(dnskey, 'DNSKEY').length, ad: soa.AD }, answersOf(caa, 'CAA')),
		emailChecks(answersOf(mx, 'MX'), spf, answersOf(dmarc, 'TXT'), answersOf(mtaSts, 'TXT'), answersOf(tlsRpt, 'TXT')),
		registrationChecks(),
	]);
	return { kind: 'checks', checks: [...dnsList, ...webChecks(answersOf(a, 'A'), answersOf(aaaa, 'AAAA'), www), ...emailList, ...registration] };
}
