// The contact form's words and checks, kept here so tests/contact.test.ts can reach them: what a
// field is missing, what a failed send says, the message a blocked-request notice prefills, and
// the counter near the message's length limit. The page (src/pages/contact/index.astro) only
// shows them.

import { describeFailure } from './service';

export const MAX_MESSAGE = 5000;
export const MIN_MESSAGE = 10;
// The counter shows from here, so a long paste is never cut without the visitor seeing it.
export const COUNT_FROM = 4000;

export interface ContactFields {
	name: string;
	email: string;
	message: string;
}

// A dot after the @ as well: a browser takes "a@b", which cannot be replied to.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@.]+$/;
export const looksLikeEmail = (email: string) => EMAIL.test(email.trim());

// The first problem with each field, in the form's order; empty when the form can be sent.
// `untouched` is the report form a tool's link filled in: sent as it is, it says nothing.
export function checkFields(fields: ContactFields, untouched = ''): Partial<Record<keyof ContactFields, string>> {
	const problems: Partial<Record<keyof ContactFields, string>> = {};
	if (!fields.name.trim()) problems.name = 'Please enter your name.';
	const email = fields.email.trim();
	if (!email) problems.email = 'Please enter an email address I can reply to.';
	else if (!looksLikeEmail(email)) problems.email = 'That does not look like an email address, like name@example.com.';
	const message = fields.message.trim();
	if (!message) problems.message = 'Please write a message.';
	else if (untouched && message === untouched.trim()) problems.message = 'Please say what the tool got wrong.';
	else if (message.length < MIN_MESSAGE) problems.message = `Please write at least ${MIN_MESSAGE} characters.`;
	return problems;
}

// The hint under the email field, which repeats the address once it looks complete, so a typo
// shows before the message goes.
export const emailHint = (email: string) =>
	looksLikeEmail(email) ? `Only used to reply to you, at ${email.trim()}.` : 'Only used to reply to you.';

const count = (n: number) => n.toLocaleString('en-US');

// Under the message box from COUNT_FROM characters; a paste that went past the limit was cut by
// the browser, so that is said too.
export function messageCount(length: number, cut = false): string {
	if (cut) return `Cut to ${count(MAX_MESSAGE)} characters: the end of what you pasted did not fit. Shorten it, or send the rest in a second message.`;
	if (length < COUNT_FROM) return '';
	return `${count(length)} of ${count(MAX_MESSAGE)} characters.`;
}

// What a failed send says, before the line about the message still being in the form. Web3Forms'
// own reason is shown when it gives one; otherwise what the browser saw, as on the tool pages.
export function sendFailure(error: unknown): string {
	if (error instanceof Web3FormsRefusal)
		return error.message
			? `Web3Forms, which delivers this form, turned the message down: ${error.message.replace(/[^.!?]$/, '$&.')}`
			: 'Web3Forms, which delivers this form, turned the message down.';
	return describeFailure(error);
}

export class Web3FormsRefusal extends Error {
	constructor(message?: string) {
		super(message ?? '');
		this.name = 'Web3FormsRefusal';
	}
}

const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

// The message a tool page's blocked-request notice opens the form with: `tool` is the page's
// path, `blocked` the hosts it was stopped from reaching and `redirect` the allowed hosts that
// redirected elsewhere, each comma-separated. Only a tool in the list and real host names are
// used, so a link cannot put arbitrary text in the box; anything else gives no message.
export function blockedMessage(params: URLSearchParams, toolTitle: (path: string) => string | undefined): string {
	const path = params.get('tool') ?? '';
	const title = toolTitle(path);
	const hosts = (key: string) => (params.get(key) ?? '').split(',').map((h) => h.trim()).filter(Boolean);
	const blocked = hosts('blocked');
	const redirect = hosts('redirect');
	const all = [...blocked, ...redirect];
	if (!title || !all.length || all.length > 5 || !all.every((h) => HOST.test(h))) return '';
	const list = (h: string[]) => (h.length === 1 ? h[0] : `${h.slice(0, -1).join(', ')} and ${h.at(-1)}`);
	const parts = [
		...(blocked.length ? [`a request to ${list(blocked)}`] : []),
		...(redirect.length ? [`a redirect from ${list(redirect)} to another site`] : []),
	];
	return `On the ${title} page (${path}), my browser blocked ${parts.join(' and ')}.`;
}

// The message "Report a wrong answer" on a tool page opens the form with: `wrong` is the page's
// path and nothing else, so what the visitor entered in the tool never travels with it. Only a tool
// in the list is used. It asks for what .github/ISSUE_TEMPLATE/wrong-result.md asks for.
export function wrongAnswerMessage(params: URLSearchParams, toolTitle: (path: string) => string | undefined): string {
	const path = params.get('wrong') ?? '';
	const title = toolTitle(path);
	if (!title) return '';
	return [
		`Wrong answer from: ${title} (${path})`,
		'What I gave it (passwords, keys and real addresses removed):',
		'What it answered:',
		'What is right instead, and how I know (the device’s output, or the document):',
	].join('\n\n');
}
