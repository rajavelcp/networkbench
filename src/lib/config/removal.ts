// Commands that remove the objects a configuration does not use, in a safe order, with the
// configuration to put them back.
//
// Step 1 is the objects nothing uses. Removing them can leave others unused: a prefix-list used
// only by an unused route-map. Those form step 2, and so on, each step only after the one before,
// so the things that use an object always go before the object itself.
//
// An object is offered only when nothing this tool reads uses it and its name appears on no other
// line, since such a line may use it in a way the tool does not read. A removal command is given
// only for the forms listed in commandFor; anything else is left to be removed by hand.
import { type Audit, type ConfigObject, KIND_NAMES, type Kind, REPORT_UNUSED, blockLines, keyOf, mentions } from './references';
import { type ConfigLine, parseTree, walk } from './tree';

export interface RemovalItem {
	kind: Kind;
	name: string;
	line: number;
	// The commands, or null when the object has to be removed by hand (see reason).
	commands: string[] | null;
	reason?: string;
	// The definition as it was, with the lines it sits under, to put it back.
	rollback: string[];
	// For step 2 and later: the objects whose removal leaves this one unused.
	after: string[];
}

export interface HeldItem {
	kind: Kind;
	name: string;
	line: number;
	reason: string;
}

export interface RemovalPlan {
	steps: RemovalItem[][];
	// Unused objects not offered, with the reason.
	held: HeldItem[];
}

const CLASS_TYPES = new Set(['qos', 'queuing', 'network-qos']);

export function commandFor(o: ConfigObject, node: ConfigLine): { commands: string[] } | { reason: string } {
	const w = node.words;
	const l = node.lower;
	const name = o.name;
	const one = (command: string) => ({ commands: [command] });
	switch (o.kind) {
		case 'acl4':
			if (l[0] === 'access-list') return one(`no access-list ${name}`);
			return one(`no ${w.slice(0, l[2] === 'standard' || l[2] === 'extended' ? 4 : 3).join(' ')}`);
		case 'acl6':
			return one(`no ipv6 access-list ${name}`);
		case 'prefix4':
			return one(`no ip prefix-list ${name}`);
		case 'prefix6':
			return one(`no ipv6 prefix-list ${name}`);
		case 'route-map':
			return one(`no route-map ${name}`);
		case 'as-path':
			return one(`no ip as-path access-list ${name}`);
		case 'community-list':
			return one(l[2] === 'standard' || l[2] === 'expanded' ? `no ip community-list ${l[2]} ${name}` : `no ip community-list ${name}`);
		case 'object-group':
			return one(`no ${node.text}`);
		case 'class-map': {
			const rest = l.slice(1, -1);
			if (rest.length === 0 || (rest.length === 1 && /^match-(any|all)$/.test(rest[0]))) return one(`no class-map ${name}`);
			if (rest[0] === 'type' && CLASS_TYPES.has(rest[1]) && (rest.length === 2 || (rest.length === 3 && /^match-(any|all)$/.test(rest[2])))) return one(`no class-map type ${rest[1]} ${name}`);
			return { reason: `Class-maps of this type (${node.text}) are not covered; remove it by hand.` };
		}
		case 'policy-map': {
			const rest = l.slice(1, -1);
			if (rest.length === 0) return one(`no policy-map ${name}`);
			if (rest.length === 2 && rest[0] === 'type' && CLASS_TYPES.has(rest[1])) return one(`no policy-map type ${rest[1]} ${name}`);
			return { reason: `Policy-maps of this type (${node.text}) are not covered; remove it by hand.` };
		}
		case 'vrf':
			return one(`no ${w.slice(0, 3).join(' ')}`);
		case 'key-chain':
			return one(`no key chain ${name}`);
		case 'track':
			return one(`no track ${name}`);
		case 'ip-sla':
			return one(`no ip sla ${name}`);
		case 'peer-template':
		case 'peer-session':
		case 'peer-policy': {
			const bgp = node.parent;
			if (!bgp || bgp.lower[0] !== 'router' || bgp.lower[1] !== 'bgp') return { reason: 'The template is not directly under router bgp.' };
			return { commands: [bgp.text, `  no ${w[0]} ${w[1]} ${name}`] };
		}
		case 'flow-record':
		case 'flow-exporter':
		case 'flow-monitor':
		case 'time-range':
			return one(`no ${node.text}`);
		case 'peer-group':
			return { reason: `A peer-group's settings are spread over many neighbor lines; remove it by hand with "no neighbor ${name} peer-group" under router bgp, after checking what it changes.` };
		default:
			return { reason: `${KIND_NAMES[o.kind]} objects are not removed by this tool.` };
	}
}

export function planRemoval(text: string, audit: Audit): RemovalPlan {
	const tree = parseTree(text);
	const raw = text.split(/\r?\n/);
	const nodeAt = new Map<number, ConfigLine>();
	for (const n of walk(tree)) nodeAt.set(n.line, n);

	const objects = new Map<string, ConfigObject>();
	for (const o of audit.objects) if (o.kind !== 'vni') objects.set(keyOf(o.kind, o.name), o);
	const faulty = audit.findings.filter((f) => f.level === 'bad');
	const builtin = new Set(audit.platform === 'nxos' ? [keyOf('vrf', 'default'), keyOf('vrf', 'management')] : []);
	const held: HeldItem[] = [];
	// Why an object is not offered, or null when it may be.
	const holdReason = (o: ConfigObject): string | null => {
		const fault = faulty.find((f) => blockLines(tree, o.lines).has(f.line));
		if (fault) return `Line ${fault.line} in it has a fault to fix first: ${fault.message}`;
		// A typo leaves a missing reference and an unused object of the same kind; removing the
		// object would be wrong if it is the one meant.
		const missing = faulty.find((f) => f.type === 'missing' && f.kind === o.kind);
		if (missing) return `Line ${missing.line} refers to ${KIND_NAMES[o.kind]} ${missing.name}, which is missing; check whether ${o.name} is the one it means.`;
		return null;
	};
	const ok = (o: ConfigObject) => {
		if (!REPORT_UNUSED.has(o.kind) || builtin.has(keyOf(o.kind, o.name))) return false;
		const reason = holdReason(o);
		if (reason) held.push({ kind: o.kind, name: o.name, line: o.line, reason });
		return !reason;
	};

	const removed = new Set<string>();
	const steps: RemovalItem[][] = [];
	const unused = new Set(audit.findings.filter((f) => f.type === 'unused').map((f) => keyOf(f.kind, f.name)));
	let next = [...objects.entries()].filter(([key, o]) => unused.has(key) && ok(o));

	while (next.length) {
		const step = next.map(([key, o]) => {
			removed.add(key);
			return item(o, raw, nodeAt, [...new Set(o.uses.map((u) => u.owner).filter((x): x is string => !!x))].map((k) => objects.get(k)?.name ?? k));
		});
		steps.push(step.sort((a, b) => a.line - b.line));
		const gone = blockLines(tree, [...removed].flatMap((k) => objects.get(k)?.lines ?? []));
		next = [...objects.entries()].filter(
			([key, o]) =>
				!removed.has(key) &&
				o.uses.length > 0 &&
				o.uses.every((u) => u.owner && removed.has(u.owner) && gone.has(u.line)) &&
				!mentions(tree, o.name, new Set([...gone, ...blockLines(tree, o.lines)]), o.kind) &&
				// Last, as it records why a candidate is held back.
				ok(o),
		);
	}
	return { steps, held: held.filter((h, i) => held.findIndex((x) => x.kind === h.kind && x.name === h.name) === i) };
}

function item(o: ConfigObject, raw: string[], nodeAt: Map<number, ConfigLine>, after: string[]): RemovalItem {
	const node = nodeAt.get(o.lines[0])!;
	const made = commandFor(o, node);
	// The object's lines with everything under them, under the lines they sit in.
	const rollback: string[] = [];
	const parents: ConfigLine[] = [];
	for (let p = node.parent; p; p = p.parent) parents.unshift(p);
	for (const p of parents) rollback.push(raw[p.line - 1]);
	const add = (n: ConfigLine) => {
		rollback.push(raw[n.line - 1]);
		n.children.forEach(add);
	};
	for (const l of o.lines) add(nodeAt.get(l)!);
	return {
		kind: o.kind,
		name: o.name,
		line: o.line,
		commands: 'commands' in made ? made.commands : null,
		reason: 'reason' in made ? made.reason : undefined,
		rollback,
		after: o.uses.length ? after : [],
	};
}
