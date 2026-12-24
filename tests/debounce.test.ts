import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { debounce } from '../src/lib/debounce';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('runs once, with the last call’s words, after the calls pause', () => {
	const run = vi.fn();
	const later = debounce(run, 100);
	later('a');
	vi.advanceTimersByTime(99);
	later('b');
	vi.advanceTimersByTime(99);
	expect(run).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(run.mock.calls).toEqual([['b']]);
});

it('drops what is waiting when it is canceled', () => {
	const run = vi.fn();
	const later = debounce(run, 100);
	later();
	later.cancel();
	vi.advanceTimersByTime(200);
	expect(run).not.toHaveBeenCalled();
});
