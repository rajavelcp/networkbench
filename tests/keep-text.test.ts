import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLEARED, keepText, leaveGuard, worthAsking } from '../src/lib/keep-text';
import { Sanitizer, DEFAULTS } from '../src/lib/sanitize/sanitize';
import { SANITIZE_SAMPLES } from '../src/lib/sanitize/examples';
import { unrecognized } from '../src/lib/sanitize/recognized';

describe('the question before a paste is lost', () => {
	it('is asked for a paste, not for a line or two', () => {
		expect(worthAsking(['', ''])).toBe(false);
		expect(worthAsking(['10.0.0.0/24\n10.0.1.0/24\n'])).toBe(false);
		expect(worthAsking(['', 'interface Gi1\n ip address 10.0.0.1 255.255.255.0\n no shutdown'])).toBe(true);
		expect(worthAsking(['x'.repeat(201)])).toBe(true);
	});
});

describe('with a page', () => {
	const LONG = 'interface Gi1\n ip address 10.0.0.1 255.255.255.0\n no shutdown';
	const EXAMPLE = 'hostname example\n!\n!\nend';
	let page: EventTarget;
	beforeEach(() => {
		page = new EventTarget();
		vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
		vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page));
	});
	afterEach(() => vi.unstubAllGlobals());
	// Whether the browser would ask now.
	const asks = () => !page.dispatchEvent(new Event('beforeunload', { cancelable: true }));
	const settled = () => Promise.resolve();

	function setup(lost = { now: true }) {
		const field = { value: '', focus: vi.fn() };
		const button = () => Object.assign(new EventTarget(), { hidden: false, textContent: '' }) as unknown as HTMLButtonElement;
		const [clear, undo] = [button(), button()];
		undo.hidden = true;
		const restored = vi.fn();
		const kept = keepText({ fields: [field], clear, undo, own: () => !!field.value && field.value !== EXAMPLE, restored, lost: () => lost.now });
		const put = async (text: string, change: () => void) => {
			change();
			field.value = text;
			await settled();
		};
		return { field, clear, undo, restored, kept, put, type: (text: string) => put(text, kept.edited), press: () => undo.dispatchEvent(new Event('click')) };
	}

	it('asks for the visitor’s own long text only', () => {
		let [mine, text] = [true, LONG];
		const guard = leaveGuard(() => mine, () => [text]);
		guard();
		expect(asks()).toBe(true);
		mine = false;
		guard();
		expect(asks()).toBe(false);
		[mine, text] = [true, 'short'];
		guard();
		expect(asks()).toBe(false);
	});

	it('follows the text as it is typed, replaced, cleared and given back', async () => {
		const { field, clear, undo, restored, kept, put, type, press } = setup();
		await type(LONG);
		expect(asks()).toBe(true);
		await put(EXAMPLE, () => kept.save());
		expect([asks(), undo.hidden, undo.textContent, clear.hidden]).toEqual([false, false, 'Back to your text', false]);
		// An example over an example keeps the text from before.
		await put('', () => kept.save(CLEARED));
		expect([asks(), undo.textContent, clear.hidden]).toEqual([false, CLEARED, true]);
		press();
		expect([field.value, asks(), undo.hidden, clear.hidden]).toEqual([LONG, true, true, false]);
		expect(restored).toHaveBeenCalledOnce();
	});

	it('offers nothing back after an example, or once the visitor goes on', async () => {
		const { field, undo, kept, put, type, press } = setup();
		field.value = EXAMPLE;
		await put('', () => kept.save(CLEARED));
		expect(undo.hidden).toBe(true);
		await type(LONG);
		await put(EXAMPLE, () => kept.save());
		await type(`${EXAMPLE}!`);
		expect(undo.hidden).toBe(true);
		press();
		expect(field.value).toBe(`${EXAMPLE}!`);
	});

	it('asks again once the page no longer keeps the text', async () => {
		const lost = { now: false };
		const { kept, type } = setup(lost);
		await type(LONG);
		expect(asks()).toBe(false);
		lost.now = true;
		kept.guard();
		expect(asks()).toBe(true);
	});
});

describe('a paste the sanitizer does not recognize', () => {
	const is = (text: string) => unrecognized(new Sanitizer().run(text, DEFAULTS));
	it('is text with nothing of Cisco in it', () => {
		expect(is('hello world\nthis is not config')).toBe(true);
	});
	it('is never a configuration, however short', () => {
		for (const sample of SANITIZE_SAMPLES) expect(is(sample.config)).toBe(false);
		for (const text of ['no shutdown', 'username jsmith password 0 hunter2', 'interface Vlan10', 'hostname sw1', 'foo secret bar'])
			expect(is(text), text).toBe(false);
	});
});
