// Reads a Cisco configuration into a tree of lines by their indentation: "interface Vlan10" is the
// parent of the lines indented under it, "router bgp 65000" of its neighbors, and so on. IOS-XE
// indents by one space, NX-OS by two; only "more than the line above" matters.
//
// Comment lines ("!", "#") and blank lines are skipped. A line's 1-based number in the paste is
// kept, so every finding can point at it.

export interface ConfigLine {
	line: number;
	text: string;
	words: string[];
	lower: string[];
	indent: number;
	parent: ConfigLine | null;
	children: ConfigLine[];
}

// "banner motd ^C" opens a block of free text that runs to the next delimiter: the same
// character, or ^C (shown as the two characters ^C or the control character).
function bannerDelimiter(trimmed: string): string | null {
	const m = /^banner\s+\S+\s+(.*)$/i.exec(trimmed);
	if (!m) return null;
	const rest = m[1];
	const delimiter = rest.startsWith('^C') ? '^C' : rest.charAt(0);
	if (!delimiter) return null;
	return rest.slice(delimiter.length).includes(delimiter) ? null : delimiter;
}

export function parseTree(text: string): ConfigLine[] {
	const roots: ConfigLine[] = [];
	const stack: ConfigLine[] = [];
	let banner: { node: ConfigLine; delimiter: string } | null = null;
	text.split(/\r?\n/).forEach((raw, n) => {
		const body = raw.replace(/\s+$/, '');
		const trimmed = body.trim();
		// Inside a banner, every line is text, kept as part of the banner line.
		if (banner) {
			banner.node.text += `\n${body}`;
			if (body.includes(banner.delimiter)) banner = null;
			return;
		}
		// Comments, and the device prompt when the paste includes it ("router1# show run").
		if (!trimmed || /^[!#]/.test(trimmed) || /^[\w.-]+#/.test(trimmed)) return;
		const indent = body.length - body.trimStart().length;
		while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
		const parent = stack[stack.length - 1] ?? null;
		const words = trimmed.split(/\s+/);
		const node: ConfigLine = { line: n + 1, text: trimmed, words, lower: words.map((w) => w.toLowerCase()), indent, parent, children: [] };
		(parent ? parent.children : roots).push(node);
		stack.push(node);
		const delimiter = bannerDelimiter(trimmed);
		if (delimiter) banner = { node, delimiter };
	});
	return roots;
}

// Every line, parents before their children.
export function* walk(nodes: ConfigLine[]): Generator<ConfigLine> {
	for (const node of nodes) {
		yield node;
		yield* walk(node.children);
	}
}

// The nearest ancestor whose first words are these.
export function ancestor(node: ConfigLine, ...first: string[]): ConfigLine | null {
	for (let p = node.parent; p; p = p.parent) if (first.every((w, i) => p.lower[i] === w)) return p;
	return null;
}
