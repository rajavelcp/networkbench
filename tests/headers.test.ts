import { describe, expect, it } from 'vitest';
import { EXAMPLE, analyzeHeaders, bcl, decodeWords, domainOf, parseAuth, parseDate, parseHeaders, parseReceived, scl } from '../src/lib/headers';

// Made-up messages with documentation names and addresses, in the shapes real servers write.
const utc = (time: string) => Date.parse(`2026-10-31T${time}Z`);

describe('parseHeaders', () => {
	it('unfolds continued lines and stops at the body', () => {
		const text = '\r\n\r\nSubject: one\r\n two\r\n\tthree\r\nTo: a@example.org\r\n\r\nBody: not a header\r\n';
		expect(parseHeaders(text)).toEqual([
			{ name: 'Subject', value: 'one two three' },
			{ name: 'To', value: 'a@example.org' },
		]);
	});

	it('skips lines that are not headers, such as an mbox separator', () => {
		const text = 'From sender@example.net Sat Oct 31 16:09:40 2026\nFrom: Sender <sender@example.net>\nnot a header\nX-Id: 1';
		expect(parseHeaders(text).map((h) => h.name)).toEqual(['From', 'X-Id']);
	});

	it('finds nothing in text without headers', () => {
		expect(parseHeaders('')).toEqual([]);
		expect(parseHeaders('just some words')).toEqual([]);
		expect(analyzeHeaders('just some words')).toBeNull();
	});
});

describe('decodeWords', () => {
	it('decodes Q and B encoded words in any charset', () => {
		expect(decodeWords('=?UTF-8?Q?Caf=C3=A9_au_lait?=')).toBe('Café au lait');
		expect(decodeWords('=?utf-8?B?Q2Fmw6k=?=')).toBe('Café');
		expect(decodeWords('=?ISO-8859-1?Q?Gr=FC=DFe?=')).toBe('Grüße');
		expect(decodeWords('=?UTF-8*en?Q?Hi?=')).toBe('Hi');
	});

	it('joins neighbouring encoded words but keeps plain text around them', () => {
		expect(decodeWords('=?UTF-8?Q?Your_order?= =?UTF-8?Q?_has_shipped?= today')).toBe('Your order has shipped today');
		expect(decodeWords('Order =?UTF-8?Q?Nr=2E?= 42')).toBe('Order Nr. 42');
	});

	it('leaves words it cannot decode as they are', () => {
		expect(decodeWords('=?x-unknown?Q?abc?=')).toBe('=?x-unknown?Q?abc?=');
		expect(decodeWords('=?UTF-8?B?***?=')).toBe('=?UTF-8?B?***?=');
	});
});

describe('domainOf', () => {
	it('takes the address, not the display name', () => {
		expect(domainOf('"support@bank.example" <alerts@phish.example>')).toBe('phish.example');
		expect(domainOf('support@bank.example <alerts@phish.example>')).toBe('phish.example');
		expect(domainOf('"Bank \\"<support@bank.example>\\"" <alerts@phish.example>')).toBe('phish.example');
		expect(domainOf('alerts@phish.example (support@bank.example)')).toBe('phish.example');
	});

	it('reads the usual forms', () => {
		expect(domainOf('Example Shop <orders@Example.NET.>')).toBe('example.net');
		expect(domainOf('orders@example.net')).toBe('example.net');
		expect(domainOf('<orders@example.net>')).toBe('example.net');
		expect(domainOf('a@example.net, b@example.org')).toBe('example.net');
		expect(domainOf('<>')).toBe('');
		expect(domainOf('')).toBe('');
	});
});

describe('parseAuth', () => {
	it('reads each method, its result and its properties', () => {
		const value =
			'mx2.example.org; dkim=pass header.d=example.net header.s=s1 header.b=Hk3mQ9tR; spf=pass (mx2.example.org: domain of a@example.net designates 203.0.113.17 as permitted sender) smtp.mailfrom=a@example.net; dmarc=pass (p=reject dis=none) header.from=example.net';
		expect(parseAuth(value)).toEqual([
			{ method: 'dkim', result: 'pass', props: ['header.d=example.net', 'header.s=s1', 'header.b=Hk3mQ9tR'] },
			{ method: 'spf', result: 'pass', props: ['smtp.mailfrom=a@example.net'] },
			{ method: 'dmarc', result: 'pass', props: ['header.from=example.net'] },
		]);
	});

	it('does not split at a semicolon inside a comment', () => {
		const value = 'mx.example.org; spf=pass (sender example.net; designates 203.0.113.5) smtp.mailfrom=a@example.net; dkim=fail header.d=example.net';
		expect(parseAuth(value)).toEqual([
			{ method: 'spf', result: 'pass', props: ['smtp.mailfrom=a@example.net'] },
			{ method: 'dkim', result: 'fail', props: ['header.d=example.net'] },
		]);
	});

	it('reads Microsoft 365 results, with compauth and its reason', () => {
		const value =
			'spf=pass (sender IP is 203.0.113.5) smtp.mailfrom=example.net; dkim=pass (signature was verified) header.d=example.net;dmarc=pass action=none header.from=example.net;compauth=pass reason=100';
		expect(parseAuth(value)).toEqual([
			{ method: 'spf', result: 'pass', props: ['smtp.mailfrom=example.net'] },
			{ method: 'dkim', result: 'pass', props: ['header.d=example.net'] },
			{ method: 'dmarc', result: 'pass', props: ['action=none', 'header.from=example.net'] },
			{ method: 'compauth', result: 'pass', props: ['reason=100'] },
		]);
	});

	it('skips the server name, the ARC instance and unknown methods', () => {
		expect(parseAuth('i=1; mx.example.org; DKIM=Pass header.d=example.net; x-custom=pass; arc=none')).toEqual([
			{ method: 'dkim', result: 'pass', props: ['header.d=example.net'] },
			{ method: 'arc', result: 'none', props: [] },
		]);
		expect(parseAuth('mx.example.org; none')).toEqual([]);
	});
});

describe('parseReceived', () => {
	it('reads a Postfix hop with TLS', () => {
		const hop = parseReceived(
			'from out-17.mail.example.net (out-17.mail.example.net [203.0.113.17]) (using TLSv1.3 with cipher TLS_AES_256_GCM_SHA384 (256/256 bits)) by mx2.example.org (Postfix) with ESMTPS id 4XfK2r0vQwz9sV for <alex@example.org>; Sat, 31 Oct 2026 16:14:53 +0000 (UTC)',
		);
		expect(hop).toEqual({ from: 'out-17.mail.example.net', ip: '203.0.113.17', by: 'mx2.example.org', with: 'ESMTPS', tls: 'TLS 1.3', time: utc('16:14:53') });
	});

	it('reads a Gmail hop, where TLS shows only in the protocol', () => {
		const hop = parseReceived(
			'from mail-sor-f41.example.com (mail-sor-f41.example.com. [198.51.100.41]) by mx.example.com with SMTPS id a1b2c3 for <alex@example.org> (Google Transport Security); Sat, 31 Oct 2026 09:14:53 -0700 (PDT)',
		);
		expect(hop).toEqual({ from: 'mail-sor-f41.example.com', ip: '198.51.100.41', by: 'mx.example.com', with: 'SMTPS', tls: 'TLS', time: utc('16:14:53') });
		expect(parseReceived('from a.example.com ([2001:db8::25]) by b.example.com with ESMTPS (version=TLS1_3 cipher=TLS_AES_128_GCM_SHA256 bits=128/128); Sat, 31 Oct 2026 16:00:00 +0000').tls).toBe('TLS 1.3');
	});

	it('reads a Microsoft 365 hop, with a bare address in parentheses', () => {
		const hop = parseReceived(
			'from AM0PR02MB1234.eurprd02.prod.outlook.example (2001:db8:208:12::34) by AM0PR02MB5678.eurprd02.prod.outlook.example (2001:db8:208:56::78) with Microsoft SMTP Server (version=TLS1_2, cipher=TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384) id 15.20.6838.12; Sat, 31 Oct 2026 16:09:41 +0000',
		);
		expect(hop).toEqual({
			from: 'AM0PR02MB1234.eurprd02.prod.outlook.example',
			ip: '2001:db8:208:12::34',
			by: 'AM0PR02MB5678.eurprd02.prod.outlook.example',
			with: 'Microsoft SMTP Server',
			tls: 'TLS 1.2',
			time: utc('16:09:41'),
		});
	});

	it('reads IPv6 in brackets, and copes with missing parts', () => {
		expect(parseReceived('from a.example.org ([IPv6:2001:db8::25]) by b.example.org with ESMTP; Sat, 31 Oct 2026 16:00:00 +0000').ip).toBe('2001:db8::25');
		expect(parseReceived('by local.example.org (Postfix, from userid 1000) id 1A2B3C')).toEqual({ from: '', ip: '', by: 'local.example.org', with: '', tls: '', time: null });
	});

	it('reads dates with a comment and rejects nonsense', () => {
		expect(parseDate('Sat, 31 Oct 2026 16:14:53 +0000 (UTC)')).toBe(utc('16:14:53'));
		expect(parseDate('not a date')).toBeNull();
	});
});

describe('analyzeHeaders', () => {
	it('pins the page’s example', () => {
		const a = analyzeHeaders(EXAMPLE)!;
		expect(a.summary).toEqual([
			['From', 'Example Shop <orders@example.net>', true],
			['To', 'alex@example.org', true],
			['Subject', 'Your order has shipped 📦', true],
			['Date', 'Sat, 31 Oct 2026 16:09:40 +0000'],
			['Reply-To', 'support@example.net', true],
			['Return-Path', '<bounce-1842@mail.example.net>'],
			['Message-ID', '<20261031160940.3f2a@app-worker-3.internal.example.net>'],
		]);
		expect(a.fromDomain).toBe('example.net');
		expect(a.checks.map((c) => `${c.method}=${c.result}`)).toEqual(['dkim=pass', 'spf=pass', 'dmarc=pass']);
		expect(a.signatures).toEqual([{ d: 'example.net', s: 's1' }]);
		expect(a.hops.map((h) => [h.from, h.ip, h.by, h.with, h.tls, h.delay])).toEqual([
			['app-worker-3.internal.example.net', '10.20.4.13', 'out-17.mail.example.net', 'ESMTP', '', 1000],
			['out-17.mail.example.net', '203.0.113.17', 'mx2.example.org', 'ESMTPS', 'TLS 1.3', 312000],
			['mx2.example.org', '198.51.100.25', 'imap1.example.org', 'LMTP', '', 2000],
		]);
		expect(a.slowest).toBe(1);
		expect(a.total).toEqual({ ms: 315000, from: 'date' });
		expect(a.warnings).toEqual([{ level: 'warn', text: 'The longest wait was 5 min 12 s, at hop 2 (mx2.example.org).' }]);
		expect(a.spam).toEqual([['X-Spam-Status', 'No, score=-0.1']]);
		expect(a.headers).toHaveLength(16);
	});

	it('warns about replies going to another domain, using the real addresses', () => {
		const a = analyzeHeaders('From: "support@bank.example" <alerts@phish.example>\nReply-To: "support@bank.example" <help@collect.example>')!;
		expect(a.fromDomain).toBe('phish.example');
		expect(a.warnings).toEqual([
			{
				level: 'warn',
				text: 'Replies go to collect.example, not the sender’s domain phish.example. Normal for some mailing services, but also a common phishing trick.',
			},
		]);
		expect(analyzeHeaders('From: Shop <a@example.net>\nReply-To: Help <b@EXAMPLE.net>')!.warnings).toEqual([]);
	});

	it('reads an encoded display name without being fooled by it', () => {
		const a = analyzeHeaders('From: =?UTF-8?Q?support=40bank=2Eexample?= <alerts@phish.example>')!;
		expect(a.summary[0]).toEqual(['From', 'support@bank.example <alerts@phish.example>', true]);
		expect(a.fromDomain).toBe('phish.example');
	});

	it('warns about DKIM when no signature passes, and not when one does', () => {
		const warned = (results: string) => analyzeHeaders(`Authentication-Results: mx.example.org; ${results}`)!.warnings.map((w) => w.text.split('.')[0]);
		expect(warned('dkim=none; dkim=fail header.d=example.net')).toEqual(['DKIM fail']);
		expect(warned('dkim=fail header.d=list.example; dkim=pass header.d=example.net')).toEqual([]);
		expect(warned('spf=neutral; spf=softfail')).toEqual(['SPF softfail']);
	});

	it('trusts the topmost authentication results, not a forged one below', () => {
		const text = [
			'Authentication-Results: mx.example.org; spf=fail smtp.mailfrom=a@example.net; dkim=none; dmarc=fail header.from=example.net',
			'Received: from x by mx.example.org; Sat, 31 Oct 2026 16:00:00 +0000',
			'Authentication-Results: mx.example.org; spf=pass; dkim=pass; dmarc=pass',
		].join('\n');
		const a = analyzeHeaders(text)!;
		expect(a.checks.map((c) => `${c.method}=${c.result}`)).toEqual(['spf=fail', 'dkim=none', 'dmarc=fail']);
		expect(a.warnings.map((w) => [w.level, w.text.split('.')[0]])).toEqual([
			['bad', 'DMARC fail'],
			['warn', 'SPF fail'],
		]);
	});

	it('falls back to ARC results and to Received-SPF', () => {
		const arc = analyzeHeaders('ARC-Authentication-Results: i=1; mx.example.com; dkim=pass header.d=example.net')!;
		expect(arc.checks.map((c) => c.method)).toEqual(['dkim']);

		const spf = analyzeHeaders('Received-SPF: SoftFail (mx.example.org: domain of a@example.net does not designate 203.0.113.9) client-ip=203.0.113.9')!;
		expect(spf.checks).toEqual([{ method: 'spf', result: 'softfail', props: [] }]);
		expect(spf.warnings[0]).toEqual({ level: 'warn', text: 'SPF softfail. This alone does not mean the message is fake, but check DMARC.' });

		const both = analyzeHeaders('Authentication-Results: mx.example.org; spf=pass\nReceived-SPF: fail')!;
		expect(both.checks).toEqual([{ method: 'spf', result: 'pass', props: [] }]);
	});

	it('warns only for results that mean failure', () => {
		const warned = (results: string) => analyzeHeaders(`Authentication-Results: mx.example.org; ${results}`)!.warnings.map((w) => w.text.split('.')[0]);
		expect(warned('spf=neutral; dkim=none; dmarc=none')).toEqual([]);
		expect(warned('spf=temperror; dkim=policy; dmarc=bestguesspass')).toEqual([]);
		expect(warned('dkim=fail; spf=hardfail; dmarc=permerror')).toEqual(['DMARC permerror', 'SPF hardfail', 'DKIM fail']);
	});

	it('times the hops from the first one when there is no Date header', () => {
		const text = [
			'Received: from b by c; Sat, 31 Oct 2026 16:00:30 +0000',
			'Received: from a by b; Sat, 31 Oct 2026 16:00:00 +0000',
		].join('\n');
		const a = analyzeHeaders(text)!;
		expect(a.hops.map((h) => h.delay)).toEqual([null, 30000]);
		expect(a.total).toEqual({ ms: 30000, from: 'first hop' });
		expect(a.warnings).toEqual([]);
	});

	it('keeps clock skew as a negative delay and does not count it as slow', () => {
		const text = [
			'Received: from b by c; Sat, 31 Oct 2026 16:02:00 +0000',
			'Received: from a by b; Sat, 31 Oct 2026 15:59:50 +0000',
			'Date: Sat, 31 Oct 2026 16:00:00 +0000',
		].join('\n');
		const a = analyzeHeaders(text)!;
		expect(a.hops.map((h) => h.delay)).toEqual([-10000, 130000]);
		expect(a.slowest).toBe(1);
		expect(a.warnings).toEqual([{ level: 'warn', text: 'The longest wait was 2 min 10 s, at hop 2 (c).' }]);
	});

	it('leaves out delays it cannot work out', () => {
		const text = [
			'Received: from c by d; Sat, 31 Oct 2026 16:00:10 +0000',
			'Received: from b by c',
			'Received: from a by b; Sat, 31 Oct 2026 16:00:00 +0000',
		].join('\n');
		const a = analyzeHeaders(text)!;
		expect(a.hops.map((h) => h.delay)).toEqual([null, null, null]);
		expect(a.total).toEqual({ ms: 10000, from: 'first hop' });
		expect(analyzeHeaders('Received: from a by b')!.total).toBeNull();
		expect(analyzeHeaders('Subject: no hops')!.hops).toEqual([]);
	});

	it('reads spam filter verdicts, Microsoft’s included', () => {
		const text = [
			'X-Spam-Flag: YES',
			'X-Spam-Score: 7.2',
			'X-Forefront-Antispam-Report: CIP:203.0.113.5;CTRY:;LANG:en;SCL:5;SRV:BULK;IPV:NLI;SFV:SPM',
			'X-Microsoft-Antispam: BCL:7;',
		].join('\n');
		expect(analyzeHeaders(text)!.spam).toEqual([
			['X-Spam-Score', '7.2'],
			['X-Spam-Flag', 'YES'],
			['Microsoft SCL', '5: spam', true],
			['Microsoft BCL', '7: bulk sender with many complaints', true],
		]);
		expect(analyzeHeaders('X-MS-Exchange-Organization-SCL: -1\nX-Forefront-Antispam-Report: SCL:9')!.spam).toEqual([['Microsoft SCL', '-1: trusted sender, filtering skipped', true]]);
	});

	it('names every spam and bulk level', () => {
		expect(['-1', '0', '1', '2', '4', '5', '6', '7', '9'].map((v) => scl(v).split(': ')[1])).toEqual([
			'trusted sender, filtering skipped',
			'not spam',
			'not spam',
			'probably not spam',
			'probably not spam',
			'spam',
			'spam',
			'high-confidence spam',
			'high-confidence spam',
		]);
		expect(['0', '3', '4', '6', '7'].map((v) => bcl(v).split(': ')[1])).toEqual(['not bulk mail', 'not bulk mail', 'bulk sender', 'bulk sender', 'bulk sender with many complaints']);
	});

	it('lists each DKIM signature', () => {
		const text = 'DKIM-Signature: v=1; a=rsa-sha256; d=example.net; s=s1; b=abc\nDKIM-Signature: v=1; a=ed25519-sha256; d=esp.example; s=k2; b=def';
		expect(analyzeHeaders(text)!.signatures).toEqual([
			{ d: 'example.net', s: 's1' },
			{ d: 'esp.example', s: 'k2' },
		]);
	});
});
