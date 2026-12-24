import { describe, expect, it } from 'vitest';
import { detectedText } from '../src/lib/platform';
import { type Outcome, errorResult, resultOf } from '../src/lib/worker-client';

type Result = { kind: 'analyzed'; lists: number } | { kind: 'cleaned'; text: string } | { kind: 'error'; message: string };
const words = { timeout: 'Too long.', failed: 'It failed.' };
const of = (outcome: Outcome<Result>) => resultOf(outcome, 'analyzed', words);

describe('a worker outcome on the page', () => {
	it('gives the result of the kind asked for', () => {
		expect(of({ status: 'done', result: { kind: 'analyzed', lists: 2 }, ms: 5 })).toEqual({ kind: 'analyzed', lists: 2 });
	});

	it('gives nothing when a newer request replaced it', () => {
		expect(of({ status: 'superseded' })).toBeUndefined();
	});

	it('says why there is no result', () => {
		expect(of({ status: 'timeout', ms: 8000 })).toBe('Too long.');
		expect(of({ status: 'failed', message: 'The analyzer stopped unexpectedly.' })).toBe('The analyzer stopped unexpectedly.');
		expect(of({ status: 'done', result: errorResult('That list is no longer in the configuration.'), ms: 1 })).toBe(
			'That list is no longer in the configuration.',
		);
		expect(of({ status: 'done', result: { kind: 'cleaned', text: '' }, ms: 1 })).toBe('It failed.');
	});
});

describe('the platform hint', () => {
	it('names the platform only when it was detected', () => {
		expect(detectedText('auto', 'nxos')).toBe('Read as Cisco NX-OS, from its syntax.');
		expect(detectedText('auto', 'ios', { whose: 'their' })).toBe('Read as Cisco IOS-XE, from their syntax.');
		expect(detectedText('ios', 'ios')).toBe('');
	});
});
