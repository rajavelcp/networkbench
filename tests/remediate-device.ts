// What the models of a device in tests/remediate-*.test.ts share: random choices, configurations as
// sections, and a device that is typed at line by line and refuses what a device refuses.

export type Rand = { n: (n: number) => number; pick: <T>(xs: readonly T[]) => T; some: <T>(xs: readonly T[]) => T[]; shuffle: <T>(xs: readonly T[]) => T[] };
export function random(seed: number): Rand {
	const n = (max: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return (seed >> 8) % max;
	};
	return {
		n,
		pick: (xs) => xs[n(xs.length)],
		some: (xs) => xs.filter(() => n(2)),
		shuffle: (xs) => {
			const pool = [...xs];
			return xs.map(() => pool.splice(n(pool.length), 1)[0]);
		},
	};
}

// Lines of a section: a header, then lines or sections under it.
export type Section = [string, ...(string | Section)[]];
const write = (s: string | Section, step: string, depth = 0): string[] => (typeof s === 'string' ? [step.repeat(depth) + s] : [step.repeat(depth) + s[0], ...s.slice(1).flatMap((c) => write(c, step, depth + 1))]);
export const text = (sections: Section[], step: string) => sections.flatMap((s) => write(s, step)).join('\n');

export abstract class Device {
	trace = '';
	refuse(why: string): never {
		throw new Error(`refused: ${why}\n${this.trace}`);
	}
	type(script: string, step: number) {
		this.trace = script;
		let where: string[] = [];
		for (const raw of script.split('\n').filter(Boolean)) {
			where = where.slice(0, (raw.length - raw.trimStart().length) / step);
			this.line(raw.trim(), where);
			where.push(raw.trim());
		}
		return this;
	}
	abstract line(line: string, where: string[]): void;
}
