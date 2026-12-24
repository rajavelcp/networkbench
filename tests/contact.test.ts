import { describe, expect, it } from 'vitest';
import { findTool } from '../src/data/tools';
import { blockedMessage, checkFields, emailHint, MAX_MESSAGE, messageCount, sendFailure, Web3FormsRefusal, wrongAnswerMessage } from '../src/lib/contact';
import { ServiceError } from '../src/lib/service';

const title = (path: string) => findTool(path)?.title;
const ok = { name: 'Ana', email: 'ana@example.com', message: 'The DNS lookup missed a record.' };

describe('contact form', () => {
	it('says what each field is missing, and nothing when the form can be sent', () => {
		expect(checkFields(ok)).toEqual({});
		expect(checkFields({ name: ' ', email: '', message: '' })).toEqual({
			name: 'Please enter your name.',
			email: 'Please enter an email address I can reply to.',
			message: 'Please write a message.',
		});
		expect(checkFields({ ...ok, email: 'a@b' }).email).toBe('That does not look like an email address, like name@example.com.');
		expect(checkFields({ ...ok, message: 'short' }).message).toBe('Please write at least 10 characters.');
	});

	it('repeats the address under the field once it looks complete', () => {
		expect(emailHint('ana@exa')).toBe('Only used to reply to you.');
		expect(emailHint(' ana@example.com ')).toBe('Only used to reply to you, at ana@example.com.');
	});

	it('counts near the limit, and says when a paste was cut', () => {
		expect(messageCount(3999)).toBe('');
		expect(messageCount(4812)).toBe('4,812 of 5,000 characters.');
		expect(messageCount(MAX_MESSAGE, true)).toMatch(/^Cut to 5,000 characters/);
	});

	it('names Web3Forms and what the browser saw when a send fails', () => {
		expect(sendFailure(new Web3FormsRefusal('Too many requests'))).toBe('Web3Forms, which delivers this form, turned the message down: Too many requests.');
		expect(sendFailure(new Web3FormsRefusal('Rate limited!'))).toMatch(/down: Rate limited!$/);
		expect(sendFailure(new Web3FormsRefusal())).toBe('Web3Forms, which delivers this form, turned the message down.');
		expect(sendFailure(new ServiceError('Web3Forms', 'unreachable'))).toBe('Web3Forms could not be reached. It may be down, or a browser extension may be blocking it.');
		expect(sendFailure(new ServiceError('Web3Forms', 'http', 503))).toMatch(/HTTP 503\), so it is having problems/);
	});

	it('prefills a blocked-request report only for a real tool and real host names', () => {
		const p = (q: string) => blockedMessage(new URLSearchParams(q), title);
		expect(p('tool=/tools/ip-whois/&blocked=rdap.example.net')).toBe(
			'On the IP WHOIS, ASN and prefix lookup page (/tools/ip-whois/), my browser blocked a request to rdap.example.net.',
		);
		expect(p('tool=/tools/dns/&blocked=a.example.com,b.example.com&redirect=dns.google')).toBe(
			'On the DNS lookup page (/tools/dns/), my browser blocked a request to a.example.com and b.example.com and a redirect from dns.google to another site.',
		);
		expect(p('tool=/tools/nope/&blocked=rdap.example.net')).toBe('');
		expect(p('tool=/tools/dns/&blocked=<script>')).toBe('');
		expect(p('tool=/tools/dns/&blocked=hello world')).toBe('');
		expect(p('tool=/tools/dns/')).toBe('');
	});

	it('starts a wrong-answer report with the tool alone, and asks for it to be filled in', () => {
		const p = (q: string) => wrongAnswerMessage(new URLSearchParams(q), title);
		const report = p('wrong=/tools/dns/&config=secret');
		expect(report).toMatch(/^Wrong answer from: DNS lookup \(\/tools\/dns\/\)\n/);
		expect(report).not.toContain('secret');
		expect(p('wrong=/tools/nope/')).toBe('');
		expect(p('')).toBe('');
		expect(checkFields({ ...ok, message: report }, report).message).toBe('Please say what the tool got wrong.');
		expect(checkFields({ ...ok, message: `${report} no MX record` }, report)).toEqual({});
	});
});
