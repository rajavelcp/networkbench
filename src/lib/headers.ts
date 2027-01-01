// The email header analyzer: unfolding headers, decoding encoded words, reading Received and
// Authentication-Results headers, and the analysis the page shows (analyzeHeaders). The page
// only displays what analyzeHeaders returns, so tests/headers.test.ts covers all of it.

export interface Header {
	name: string;
	value: string;
}

// Headers end at the first blank line. A line starting with a space or tab continues the one
// before it (RFC 5322 folding).
export function parseHeaders(text: string): Header[] {
	const lines = text.replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').split('\n');
	const headers: Header[] = [];
	for (const line of lines) {
		if (!line.trim()) {
			if (headers.length) break;
			continue;
		}
		const last = headers.at(-1);
		if (/^[ \t]/.test(line) && last) {
			last.value += ` ${line.trim()}`;
			continue;
		}
		const match = line.match(/^([!-9;-~]+):\s*(.*)$/);
		if (match) headers.push({ name: match[1], value: match[2].trim() });
	}
	return headers;
}

// Encoded words such as =?UTF-8?Q?Caf=C3=A9?= or =?utf-8?B?Q2Fmw6k=?=.
export function decodeWords(value: string): string {
	return value
		.replace(/\?=\s+=\?/g, '?==?')
		.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (whole, charset: string, encoding: string, text: string) => {
			try {
				const bytes =
					encoding.toLowerCase() === 'b'
						? Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
						: Uint8Array.from(
								text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
								(c) => c.charCodeAt(0),
							);
				return new TextDecoder(charset.replace(/\*.*$/, '')).decode(bytes);
			} catch {
				return whole;
			}
		});
}

// Comments in parentheses, such as "(UTC)", trip up some date parsers.
export const parseDate = (text: string) => {
	const time = Date.parse(text.replace(/\([^)]*\)/g, '').trim());
	return Number.isNaN(time) ? null : time;
};

// The domain of the address in a From or Reply-To value. The display name is left out first,
// as phishing puts a trusted address there: in "support@bank.example" <x@phish.example> the
// sender is phish.example. Quoted strings and comments go, then the address in angle brackets
// is used if there is one.
export function domainOf(value: string): string {
	const bare = value.replace(/"(?:[^"\\]|\\.)*"/g, ' ').replace(/\([^()]*\)/g, ' ');
	const address = [...bare.matchAll(/<([^<>]*)>/g)].at(-1)?.[1] ?? bare;
	return address.match(/@([^>\s;",]+)/)?.[1]?.toLowerCase().replace(/\.$/, '') ?? '';
}

export function duration(ms: number): string {
	const s = Math.round(Math.abs(ms) / 1000);
	const text = s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
	return ms < 0 ? `−${text}` : text;
}

export interface Hop {
	from: string;
	ip: string;
	by: string;
	with: string;
	tls: string;
	time: number | null;
}

// "from host (helo [ip]) by host with protocol id …; date"
export function parseReceived(value: string): Hop {
	const semi = value.lastIndexOf(';');
	const route = semi >= 0 ? value.slice(0, semi) : value;
	const byAt = route.search(/\bby\s/i);
	const fromPart = byAt >= 0 ? route.slice(0, byAt) : route;
	// Postfix writes "TLSv1.3", Gmail "version=TLS1_3".
	const tls = value.match(/\bTLSv?1(?:[._]\d)?\b/i)?.[0].replace(/^TLSv?/i, 'TLS ').replace('_', '.') ?? '';
	// After "by", so the "with cipher" in a TLS comment is not taken for the protocol.
	const protocol = (byAt >= 0 ? route.slice(byAt) : route).match(/\bwith\s+(Microsoft SMTP Server|[A-Z0-9]+)/i)?.[1] ?? '';
	return {
		from: fromPart.match(/\bfrom\s+(\S+)/i)?.[1] ?? '',
		// Most servers write the address in brackets; Microsoft 365 writes it bare in parentheses.
		ip: (fromPart.match(/\[(?:IPv6:)?([0-9a-f.:]+)\]/i) ?? fromPart.match(/\(([0-9a-f]*[.:][0-9a-f.:]+)\)/i))?.[1] ?? '',
		by: route.match(/\bby\s+([^\s;(]+)/i)?.[1] ?? '',
		with: protocol,
		tls: tls || (/^(ESMTPS|ESMTPSA|SMTPS)$/i.test(protocol) ? 'TLS' : ''),
		time: semi >= 0 ? parseDate(value.slice(semi + 1)) : null,
	};
}

export interface Check {
	method: string;
	result: string;
	props: string[];
}

const METHODS = ['spf', 'dkim', 'dmarc', 'arc', 'compauth', 'bimi', 'iprev'];

// Splits on a separator, except inside comments in parentheses or quoted strings, where some
// servers write one ("spf=pass (sender example.net; designates 203.0.113.5) smtp.mailfrom=…").
function splitOutside(value: string, separator: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let quoted = false;
	let start = 0;
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (c === '\\') i++;
		else if (c === '"') quoted = !quoted;
		else if (!quoted && c === '(') depth++;
		else if (!quoted && c === ')') depth = Math.max(0, depth - 1);
		else if (!quoted && !depth && c === separator) {
			parts.push(value.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(value.slice(start));
	return parts;
}

// Results look like "dkim=pass header.d=example.net; spf=pass (comment) smtp.mailfrom=…".
export function parseAuth(value: string): Check[] {
	return splitOutside(value, ';')
		.map((part) => {
			const match = part.trim().match(/^([a-z-]+)\s*=\s*([a-z]+)/i);
			if (!match || !METHODS.includes(match[1].toLowerCase())) return null;
			const props = [...part.replace(/\([^)]*\)/g, '').matchAll(/\b([a-z]+\.[a-z-]+|policy\.[a-z]+|action|reason)=([^\s;]+)/gi)].map((m) => `${m[1]}=${m[2]}`);
			return { method: match[1].toLowerCase(), result: match[2].toLowerCase(), props };
		})
		.filter((check): check is Check => !!check);
}

export interface Warning {
	level: 'bad' | 'warn';
	text: string;
}

// [label, value, plain]: plain values are shown in the normal font, the rest in monospace.
export type Fact = [string, string, boolean?];

export interface Analysis {
	headers: Header[];
	summary: Fact[];
	fromDomain: string;
	warnings: Warning[];
	checks: Check[];
	signatures: { d: string; s: string }[];
	// Oldest hop first, each with the time since the hop before it (or since the Date header).
	hops: (Hop & { delay: number | null })[];
	slowest: number;
	total: { ms: number; from: 'date' | 'first hop' } | null;
	spam: Fact[];
}

// Microsoft's spam confidence level, -1 to 9.
export function scl(value: string): string {
	const n = Number(value);
	const meaning = n < 0 ? 'trusted sender, filtering skipped' : n <= 1 ? 'not spam' : n <= 4 ? 'probably not spam' : n <= 6 ? 'spam' : 'high-confidence spam';
	return `${value}: ${meaning}`;
}

// Microsoft's bulk complaint level, 0 to 9.
export function bcl(value: string): string {
	const n = Number(value);
	return `${value}: ${n >= 7 ? 'bulk sender with many complaints' : n >= 4 ? 'bulk sender' : 'not bulk mail'}`;
}

export function analyzeHeaders(text: string): Analysis | null {
	const headers = parseHeaders(text);
	if (!headers.length) return null;
	const all = (name: string) => headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value);
	const one = (name: string) => all(name)[0] ?? '';
	const warnings: Warning[] = [];

	// Summary.
	const from = decodeWords(one('from'));
	const replyTo = decodeWords(one('reply-to'));
	const returnPath = one('return-path');
	const fromDomain = domainOf(from);
	const summary: Fact[] = [];
	if (from) summary.push(['From', from, true]);
	for (const [label, name] of [['To', 'to'], ['Cc', 'cc'], ['Subject', 'subject']] as const) {
		if (one(name)) summary.push([label, decodeWords(one(name)), true]);
	}
	if (one('date')) summary.push(['Date', one('date')]);
	if (replyTo) summary.push(['Reply-To', replyTo, true]);
	if (returnPath) summary.push(['Return-Path', returnPath]);
	if (one('message-id')) summary.push(['Message-ID', one('message-id')]);

	const replyDomain = domainOf(replyTo);
	if (replyDomain && fromDomain && replyDomain !== fromDomain)
		warnings.push({
			level: 'warn',
			text: `Replies go to ${replyDomain}, not the sender’s domain ${fromDomain}. Normal for some mailing services, but also a common phishing trick.`,
		});

	// Authentication: the topmost results were added by the receiving server, so trust those.
	let checks: Check[] = [];
	for (const value of [...all('authentication-results'), ...all('arc-authentication-results')]) {
		checks = parseAuth(value);
		if (checks.length) break;
	}
	const receivedSpf = one('received-spf');
	if (receivedSpf && !checks.some((c) => c.method === 'spf'))
		checks.unshift({ method: 'spf', result: receivedSpf.split(/[\s(]/)[0].toLowerCase(), props: [] });
	for (const method of ['dmarc', 'spf', 'dkim']) {
		const results = checks.filter((c) => c.method === method);
		// A message can carry several DKIM signatures, and one that passes is enough.
		if (method === 'dkim' && results.some((c) => c.result === 'pass')) continue;
		const failed = results.find((c) => ['fail', 'hardfail', 'permerror', 'softfail'].includes(c.result));
		if (failed)
			warnings.push({
				level: method === 'dmarc' ? 'bad' : 'warn',
				text: `${method.toUpperCase()} ${failed.result}. ${method === 'dmarc' ? 'The receiving server may reject the message or treat it as spam.' : 'This alone does not mean the message is fake, but check DMARC.'}`,
			});
	}

	// DKIM signatures, with the domain and selector of the public key each one points at.
	const signatures = all('dkim-signature').map((value) => ({
		d: value.match(/\bd=([^;\s]+)/)?.[1] ?? '',
		s: value.match(/\bs=([^;\s]+)/)?.[1] ?? '',
	}));

	// Received headers are added on top, so the oldest hop is at the bottom.
	const parsed = all('received').map(parseReceived).reverse();
	const sent = parseDate(one('date'));
	const hops = parsed.map((hop, i) => {
		const before = i ? parsed[i - 1].time : sent;
		return { ...hop, delay: hop.time !== null && before !== null ? hop.time - before : null };
	});
	const slowest = hops.reduce<number>((best, hop, i) => (hop.delay !== null && hop.delay > (hops[best].delay ?? -Infinity) ? i : best), 0);
	const first = hops.find((h) => h.time !== null)?.time ?? null;
	const last = [...hops].reverse().find((h) => h.time !== null)?.time ?? null;
	const total =
		last === null ? null : sent !== null ? { ms: last - sent, from: 'date' as const } : first !== null ? { ms: last - first, from: 'first hop' as const } : null;
	const longest = hops[slowest]?.delay ?? null;
	if (longest !== null && longest >= 60000)
		warnings.push({ level: 'warn', text: `The longest wait was ${duration(longest)}, at hop ${slowest + 1} (${hops[slowest].by || 'unknown server'}).` });

	// Spam filter verdicts.
	const spam: Fact[] = [];
	for (const [label, name] of [['X-Spam-Status', 'x-spam-status'], ['X-Spam-Score', 'x-spam-score'], ['X-Spam-Flag', 'x-spam-flag']] as const) {
		if (one(name)) spam.push([label, one(name)]);
	}
	const sclValue = one('x-ms-exchange-organization-scl') || one('x-forefront-antispam-report').match(/\bSCL:(-?\d)/)?.[1] || '';
	if (sclValue) spam.push(['Microsoft SCL', scl(sclValue), true]);
	const bclValue = one('x-microsoft-antispam').match(/\bBCL:(\d)/)?.[1];
	if (bclValue) spam.push(['Microsoft BCL', bcl(bclValue), true]);

	return { headers, summary, fromDomain, warnings, checks, signatures, hops, slowest, total, spam };
}

// A made-up delivery with documentation addresses: an app server hands the message to an
// outbound relay, which holds it for five minutes before the recipient's server takes it.
export const EXAMPLE = `Delivered-To: alex@example.org
Received: from mx2.example.org (mx2.example.org [198.51.100.25])
	by imap1.example.org with LMTP id 6kq0XDtzJGmYAQ
	for <alex@example.org>; Sat, 31 Oct 2026 16:14:55 +0000
Return-Path: <bounce-1842@mail.example.net>
Authentication-Results: mx2.example.org;
	dkim=pass header.d=example.net header.s=s1 header.b=Hk3mQ9tR;
	spf=pass (mx2.example.org: domain of bounce-1842@mail.example.net designates 203.0.113.17 as permitted sender) smtp.mailfrom=bounce-1842@mail.example.net;
	dmarc=pass (p=reject dis=none) header.from=example.net
Received: from out-17.mail.example.net (out-17.mail.example.net [203.0.113.17])
	(using TLSv1.3 with cipher TLS_AES_256_GCM_SHA384 (256/256 bits))
	by mx2.example.org (Postfix) with ESMTPS id 4XfK2r0vQwz9sV
	for <alex@example.org>; Sat, 31 Oct 2026 16:14:53 +0000 (UTC)
Received: from app-worker-3.internal.example.net (unknown [10.20.4.13])
	by out-17.mail.example.net (Postfix) with ESMTP id 4XfJx61BbMz2Fq
	for <alex@example.org>; Sat, 31 Oct 2026 16:09:41 +0000 (UTC)
DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=example.net; s=s1;
	h=from:to:subject:date:message-id; bh=47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=;
	b=Hk3mQ9tR
From: Example Shop <orders@example.net>
Reply-To: support@example.net
To: alex@example.org
Subject: =?UTF-8?Q?Your_order_has_shipped_=F0=9F=93=A6?=
Date: Sat, 31 Oct 2026 16:09:40 +0000
Message-ID: <20261031160940.3f2a@app-worker-3.internal.example.net>
MIME-Version: 1.0
Content-Type: text/plain; charset=UTF-8
X-Spam-Status: No, score=-0.1`;
