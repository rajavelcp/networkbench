// The words of a configuration line, and the refusals and warnings about them.
import type { Note } from './model';
import type { Family } from './space';

export const isNumber = (s: string | undefined) => !!s && /^\d+$/.test(s);
export const isDotted = (s: string | undefined) => !!s && /^\d+\.\d+\.\d+\.\d+$/.test(s);

// A line that cannot be fully read, with the reason in words.
export class Reject extends Error {}
export const reject = (message: string): never => {
	throw new Reject(message);
};

// For an address of the other family: what it is, and where it goes instead.
export const otherFamily = (word: string, kind: string, found: Family, family: Family, list: string) =>
	`"${word}" is an IPv${found} ${kind} in an IPv${family} list; it belongs in an "${found === 6 ? 'ipv6' : 'ip'} ${list}".`;

// The words of a line, taken one after another.
export class Tokens {
	i = 0;
	constructor(public list: string[]) {}
	peek(offset = 0) {
		return this.list[this.i + offset];
	}
	peekLower(offset = 0) {
		return this.list[this.i + offset]?.toLowerCase();
	}
	next() {
		return this.list[this.i++];
	}
	done() {
		return this.i >= this.list.length;
	}
}

export const hostBits = (written: string, read: string): Note => ({
	level: 'warning',
	message: `${written} has host bits set; it matches ${read}. Check the intended network.`,
});
