import { describe, expect, it, vi } from 'vitest';
import { Renderer } from '../src/lib/automation/client';
import { combine, regex_findall, regex_replace, ternary } from '../src/lib/automation/filters';
import { cidr_merge, ipaddr, ipmath, ipv4, ipv6, nthhost } from '../src/lib/automation/ipaddr';
import { lockdown } from '../src/lib/automation/lockdown';
import { type RenderRequest, type RenderResult, render } from '../src/lib/automation/render';
import { parseVariables } from '../src/lib/automation/variables';
import { EXAMPLES } from '../src/lib/automation/examples';
import { crc32, safeFileName, zip } from '../src/lib/zip';

// Renders and returns the single output, or throws with the error so a failing test says why.
function out(template: string, variables = '', options: RenderRequest['options'] = {}) {
	const result = render({ template, variables, options });
	if (!result.ok) throw new Error(`${result.error.source}: ${result.error.message}`);
	return result.outputs[0].text;
}

function fails(template: string, variables = '', options: RenderRequest['options'] = {}) {
	const result = render({ template, variables, options });
	if (result.ok) throw new Error(`Expected an error, got ${JSON.stringify(result.outputs[0].text)}`);
	return result.error;
}

describe('variables', () => {
	it('reads booleans the way Ansible (PyYAML) does', () => {
		const parsed = parseVariables('a: no\nb: on\nc: Yes\nd: "no"\ny: 2\nn: 3\nmac: 00:11:22:33:44:55\nver: 1.10');
		expect(parsed.ok && parsed.data).toEqual({ a: false, b: true, c: true, d: 'no', y: 2, n: 3, mac: '00:11:22:33:44:55', ver: 1.1 });
	});

	it('understands merge keys', () => {
		const parsed = parseVariables('base: &b {mtu: 9000, shut: no}\nport:\n  <<: *b\n  mtu: 1500');
		expect(parsed.ok && parsed.data.port).toEqual({ mtu: 1500, shut: false });
	});

	it('detects JSON and treats empty input as no variables', () => {
		expect(parseVariables('  {"a": 1}')).toMatchObject({ ok: true, format: 'json', data: { a: 1 } });
		expect(parseVariables('')).toMatchObject({ ok: true, format: 'yaml', data: {} });
		expect(parseVariables('# only a comment\n')).toMatchObject({ ok: true, data: {} });
	});

	it('reads variables after many blank lines or comments without stalling', () => {
		for (const above of ['\n', '\r\n', '  \n', '# note\n']) {
			const started = performance.now();
			expect(parseVariables(`${above.repeat(5000)}hostname: sw1`)).toMatchObject({ ok: true, data: { hostname: 'sw1' } });
			expect(parseVariables(above.repeat(5000))).toMatchObject({ ok: true, data: {} });
			expect(performance.now() - started).toBeLessThan(1000);
		}
		// A lone carriage return ends a comment too, as YAML has it.
		expect(parseVariables('# note\rhostname: sw1')).toMatchObject({ ok: true, data: { hostname: 'sw1' } });
	});

	it('reports where a YAML error is, 1-based', () => {
		const parsed = parseVariables('a: 1\n  b: 2\n');
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) {
			expect(parsed.message).toMatch(/indentation/i);
			expect(parsed.position).toEqual({ line: 2, column: 4 });
		}
	});

	it('reports where a JSON error is', () => {
		const parsed = parseVariables('{\n  "a": 1,\n  "b" 2\n}');
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) expect(parsed.position?.line).toBe(3);
	});

	it('wants a mapping at the top', () => {
		const parsed = parseVariables('- a\n- b');
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) expect(parsed.message).toMatch(/mapping.*a list/);
	});
});

describe('render', () => {
	it('renders a template with YAML variables, trimming block lines as Ansible does', () => {
		const template = 'hostname {{ hostname }}\n{% for vlan in vlans %}\nvlan {{ vlan.id }}\n name {{ vlan.name }}\n{% endfor %}\n';
		const variables = 'hostname: sw1\nvlans:\n  - {id: 10, name: USERS}\n  - {id: 20, name: VOICE}';
		expect(out(template, variables)).toBe('hostname sw1\nvlan 10\n name USERS\nvlan 20\n name VOICE\n');
	});

	it('keeps block lines when trim_blocks is off, and strips indentation with lstrip_blocks', () => {
		expect(out('{% if true %}\nx\n{% endif %}\n', '', { trimBlocks: false })).toBe('\nx\n\n');
		expect(out('  {% if true %}\nx\n  {% endif %}\n', '', { lstripBlocks: true })).toBe('x\n');
	});

	it('trims comments as Jinja2 does with trim_blocks and lstrip_blocks', () => {
		expect(out('{# heading #}\nhostname x\n{# note #}\n!\n')).toBe('hostname x\n!\n');
		expect(out('{# heading #}\nhostname x\n', '', { trimBlocks: false })).toBe('\nhostname x\n');
		expect(out('a\n  {# indented #}\nb\n', '', { lstripBlocks: true })).toBe('a\nb\n');
		expect(out('a\n  {# indented #}\nb\n')).toBe('a\n  b\n');
		expect(out('{# a #}\r\nx')).toBe('x');
	});

	it('places errors raised inside filters and function calls on their own line', () => {
		expect(fails('a\n{{ x | mandatory("Set x") }}', '', { strict: false })).toMatchObject({ message: 'Set x', position: { line: 2 } });
		expect(fails('a\nb\n{% set y = "10.0.0.1" | ipaddr("nosuch") %}').position?.line).toBe(3);
		expect(fails('a\n{% for i in [1] %}\n  {{ 1 | combine(2) }}\n{% endfor %}').position?.line).toBe(3);
		expect(fails('a\n{{ nosuch() }}').position?.line).toBe(2);
		expect(fails('{% macro m() %}\nq\n{{ 1 | combine(2) }}\n{% endmacro %}\n{{ m() }}').position?.line).toBe(3);
	});

	it('keeps error positions right after trimmed comments', () => {
		expect(fails('{# one #}\n{# two #}\n  {{ missing }}').position).toEqual({ line: 3, column: 3 });
	});

	it('does not escape HTML characters', () => {
		expect(out('{{ d }}', 'd: "<a & b>"')).toBe('<a & b>');
	});

	it('fails on an undefined variable in strict mode, with its place', () => {
		const error = fails('line one\n  {{ missing }}');
		expect(error.source).toBe('template');
		expect(error.message).toMatch(/not defined/);
		expect(error.position).toEqual({ line: 2, column: 3 });
		expect(fails('{{ port.speeed }}', 'port: {speed: 1000}').message).toMatch(/not defined/);
	});

	it('prints nothing for an undefined variable when strict mode is off', () => {
		expect(out('[{{ missing }}]', '', { strict: false })).toBe('[]');
	});

	it('prints None as nothing, as Ansible does, even in strict mode', () => {
		expect(out('[{{ description }}][{{ None }}]', 'description:')).toBe('[][]');
	});

	it('reports a syntax error with its place', () => {
		const error = fails('ok\n{% if %}');
		expect(error.position?.line).toBe(2);
		expect(error.message).toMatch(/unexpected token/i);
	});

	it('names a missing filter or method plainly', () => {
		expect(fails('{{ "a" | nosuch }}').message).toMatch(/no filter called "nosuch"/);
		expect(fails('{{ "a".nosuch() }}').message).toMatch(/not a function/);
	});

	it('cannot include other templates', () => {
		expect(fails('{% include "x.j2" %}').message).toMatch(/cannot include/);
	});

	it('has the Python names and methods Jinja templates use', () => {
		expect(out('{% for k, v in d.items() %}{{ k }}={{ v }} {% endfor %}', 'd: {a: 1, b: 2}')).toBe('a=1 b=2 ');
		expect(out('{{ d.get("x", "none") }} {{ True }} {{ l[1:] | join(",") }}', 'd: {}\nl: [1, 2, 3]')).toBe('none True 2,3');
		expect(out('{{ s.upper() }} {{ s.split() | length }} {{ "  x ".strip() }}|{{ "a-b-c".split("-", 1) | join("|") }}', 's: Gi1/0/1 up')).toBe(
			'GI1/0/1 UP 2 x|a|b-c',
		);
		expect(out('{{ "Ethernet1".startswith("Eth") }} {{ "a.b.a".replace("a", "x") }} {{ "7".zfill(3) }} {{ ", ".join(l) }}', 'l: [x, y]')).toBe(
			'True x.b.x 007 x, y',
		);
	});
});

describe('one file per device', () => {
	const template = 'hostname {{ hostname }}\nntp server {{ ntp }}\n';

	it('renders each device in a list, with the shared variables underneath', () => {
		const result = render({
			template,
			variables: 'ntp: 10.0.0.10\ndevices:\n  - hostname: sw1\n  - hostname: sw2\n    ntp: 10.9.9.9',
			deviceKey: 'devices',
		});
		expect(result.ok && result.outputs).toEqual([
			{ name: 'sw1', text: 'hostname sw1\nntp server 10.0.0.10\n' },
			{ name: 'sw2', text: 'hostname sw2\nntp server 10.9.9.9\n' },
		]);
	});

	it('takes names from a mapping, and sets inventory_hostname', () => {
		const result = render({ template: '{{ inventory_hostname }} {{ role }}', variables: 'devices:\n  core1: {role: core}\n  acc1: {role: access}', deviceKey: 'devices' });
		expect(result.ok && result.outputs).toEqual([
			{ name: 'core1', text: 'core1 core' },
			{ name: 'acc1', text: 'acc1 access' },
		]);
	});

	it('names unnamed and duplicate devices so files do not collide', () => {
		const result = render({ template: 'x', variables: 'devices:\n  - {a: 1}\n  - {name: r1}\n  - {name: r1}', deviceKey: 'devices' });
		expect(result.ok && result.outputs.map((o) => o.name)).toEqual(['device-1', 'r1', 'r1 (2)']);
	});

	it('keeps one device from changing what the next one sees', () => {
		const result = render({ template: '{{ l.append(hostname) }}{{ l | join(",") }}', variables: 'l: [base]\ndevices: [{hostname: a}, {hostname: b}]', deviceKey: 'devices' });
		expect(result.ok && result.outputs.map((o) => o.text)).toEqual(['base,a', 'base,b']);
	});

	it('says which device a template error came from', () => {
		const result = render({ template: '{{ mgmt.ip }}', variables: 'devices:\n  - {hostname: a, mgmt: {ip: 1.1.1.1}}\n  - {hostname: b}', deviceKey: 'devices' });
		expect(!result.ok && result.error).toMatchObject({ source: 'template', device: 'b' });
	});

	it('explains a missing or malformed device list', () => {
		const message = (variables: string) => {
			const result = render({ template: 'x', variables, deviceKey: 'devices' }) as Extract<RenderResult, { ok: false }>;
			expect(result.error.source).toBe('variables');
			return result.error.message;
		};
		expect(message('a: 1')).toMatch(/no "devices"/);
		expect(message('devices: [sw1, sw2]')).toMatch(/Item 1 .* not a mapping/);
		expect(message('devices: []')).toMatch(/no devices/);
		expect(message('devices: 5')).toMatch(/must be a list/);
	});
});

describe('template sandbox', () => {
	// Each of these reaches JavaScript's Function constructor in plain Nunjucks.
	const escapes = [
		'{{ range.constructor("return 42")() }}',
		'{{ cycler.constructor("return 42")() }}',
		'{{ joiner.constructor("return 42")() }}',
		'{{ s.constructor.constructor("return 42")() }}',
		'{{ s["constructor"]["constructor"]("return 42")() }}',
		'{{ l.__proto__.constructor.constructor("return 42")() }}',
		'{{ constructor.constructor("return 42")() }}',
		'{{ __proto__.constructor.constructor("return 42")() }}',
		'{% macro m() %}{% endmacro %}{{ m.constructor("return 42")() }}',
		'{% set f = range.constructor %}{{ f("return 42")() }}',
		'{{ (range | string).constructor.constructor("return 42")() }}',
	];

	for (const template of escapes) {
		it(`blocks ${template}`, () => {
			for (const strict of [true, false]) {
				const result = render({ template, variables: 's: x\nl: [1]', options: { strict } });
				expect(result.ok && result.outputs[0].text).not.toBe('42');
				if (result.ok) expect(result.outputs[0].text).not.toContain('42');
			}
		});
	}

	it('still lets variables use those words as keys', () => {
		expect(out('{{ d["prototype"] }} {{ d.constructor }}', 'd: {prototype: x, constructor: y}')).toBe('x y');
		expect(out('{{ constructor }}', 'constructor: z')).toBe('z');
		expect(out('{{ d.name }}', 'd: {name: constructor}')).toBe('constructor');
	});

	it('still blocks the inherited ones on data, and everything on functions', () => {
		expect(fails('{{ d.constructor }}', 'd: {a: 1}').message).toMatch(/not defined/);
		expect(out('[{{ range.prototype }}]', '', { strict: false })).toBe('[]');
	});

	it('returns None from list methods that change the list, as Python does', () => {
		expect(out('{{ l.append(3) }}{{ l.extend([4]) }}{{ l.insert(0, 0) }}{{ l | join(",") }}', 'l: [1, 2]')).toBe('0,1,2,3,4');
	});
});

describe('network filters', () => {
	it('answers ipaddr queries', () => {
		const net = '10.1.2.5/24';
		expect(ipaddr(net, 'address')).toBe('10.1.2.5');
		expect(ipaddr(net, 'network')).toBe('10.1.2.0');
		expect(ipaddr(net, 'netmask')).toBe('255.255.255.0');
		expect(ipaddr(net, 'hostmask')).toBe('0.0.0.255');
		expect(ipaddr(net, 'prefix')).toBe(24);
		expect(ipaddr(net, 'broadcast')).toBe('10.1.2.255');
		expect(ipaddr(net, 'size')).toBe(256);
		expect(ipaddr(net, 'network/prefix')).toBe('10.1.2.0/24');
		expect(ipaddr(net, 'network_wildcard')).toBe('10.1.2.0 0.0.0.255');
		expect(ipaddr(net, 'first_usable')).toBe('10.1.2.1');
		expect(ipaddr(net, 'last_usable')).toBe('10.1.2.254');
		expect(ipaddr('10.1.2.0/24', 1)).toBe('10.1.2.1/24');
		expect(ipaddr('10.1.2.0/24', -2)).toBe('10.1.2.254/24');
		expect(ipaddr('10.1.2.0/30', 9)).toBe(false);
		expect(ipaddr('10.0.0.1/31', 'broadcast')).toBe(null);
	});

	it('accepts masks, bare addresses and IPv6', () => {
		expect(ipaddr('10.1.2.5 255.255.255.252', 'network/prefix')).toBe('10.1.2.4/30');
		expect(ipaddr('10.1.2.5/255.255.0.0', 'prefix')).toBe(16);
		expect(ipaddr('192.0.2.1', 'prefix')).toBe(32);
		expect(ipaddr('2001:db8::1/64', 'network')).toBe('2001:db8::');
		expect(ipaddr('2001:db8::/64', 'size')).toBe('18446744073709551616');
		// netaddr gives IPv6 networks a "broadcast" address too: the last one.
		expect(ipaddr('2001:db8::/64', 'broadcast')).toBe('2001:db8::ffff:ffff:ffff:ffff');
	});

	it('validates, and filters lists, as Ansible does', () => {
		expect(ipaddr('10.0.0.1')).toBe('10.0.0.1');
		expect(ipaddr('not an ip')).toBe(false);
		expect(ipaddr(['10.0.0.1', 'x', '2001:db8::1'])).toEqual(['10.0.0.1', '2001:db8::1']);
		expect(ipv4(['10.0.0.1', '2001:db8::1'])).toEqual(['10.0.0.1']);
		expect(ipv6(['10.0.0.1', '2001:db8::1'])).toEqual(['2001:db8::1']);
		expect(ipaddr(['8.8.8.8', '10.0.0.1'], 'public')).toEqual(['8.8.8.8']);
		expect(ipaddr(['8.8.8.8', '10.0.0.1'], 'private')).toEqual(['10.0.0.1']);
		expect(() => ipaddr('10.0.0.1', 'nosuch')).toThrow(/no query "nosuch"/);
	});

	it('does address arithmetic', () => {
		expect(ipmath('10.0.0.254', 3)).toBe('10.0.1.1');
		expect(ipmath('2001:db8::1', -1)).toBe('2001:db8::');
		expect(() => ipmath('255.255.255.255', 1)).toThrow(/outside/);
		expect(nthhost('10.0.0.0/24', 5)).toBe('10.0.0.5');
		expect(cidr_merge(['10.0.0.0/25', '10.0.0.128/25', '10.0.1.0/24', '192.0.2.1'])).toEqual(['10.0.0.0/23', '192.0.2.1/32']);
	});

	it('works inside a template', () => {
		expect(out('ip address {{ ip | ipaddr("address") }} {{ ip | ipaddr("netmask") }}', 'ip: 10.1.1.1/30')).toBe('ip address 10.1.1.1 255.255.255.252');
	});
});

describe('general filters', () => {
	it('converts Python regex syntax', () => {
		expect(regex_replace('GigabitEthernet1/0/1', '^GigabitEthernet(\\d+)', 'Gi\\1')).toBe('Gi1/0/1');
		expect(regex_replace('a1b2', '(?P<d>\\d)', '<\\g<d>>')).toBe('a<1>b<2>');
		expect(regex_replace('cost $5', 'cost', 'price')).toBe('price $5');
		expect(regex_replace('x', 'x', '$1')).toBe('$1');
		expect(regex_findall('vlan 10, vlan 20', 'vlan (\\d+)')).toEqual(['10', '20']);
		expect(regex_findall('a=1 b=2', '(\\w)=(\\d)')).toEqual([['a', '1'], ['b', '2']]);
	});

	it('combines, converts and chooses', () => {
		expect(combine({ a: { x: 1 }, b: 1 }, { a: { y: 2 } }, { __keywords: true, recursive: true })).toEqual({ a: { x: 1, y: 2 }, b: 1 });
		expect(combine({ a: { x: 1 } }, { a: { y: 2 } })).toEqual({ a: { y: 2 } });
		expect(ternary(true, 'no shutdown', 'shutdown')).toBe('no shutdown');
		expect(ternary(null, 'a', 'b', 'none')).toBe('none');
		expect(out('{{ d | combine({"b": 2}, recursive=true) | to_json }}', 'd: {a: 1}')).toBe('{"a": 1, "b": 2}');
		expect(out('{{ d | to_nice_json }}', 'd: {b: 1, a: 2}')).toBe('{\n    "a": 2,\n    "b": 1\n}');
		expect(out('{{ d | to_yaml }}', 'd: {a: "no", b: no}')).toBe("a: 'no'\nb: false\n");
		expect(out('{{ d | dict2items | items2dict | to_json }}', 'd: {a: 1}')).toBe('{"a": 1}');
		expect(out('{{ l | flatten | unique | join(",") }}', 'l: [[1, 2], [2, [3]]]')).toBe('1,2,3');
		expect(out('{{ ("[1, 2]" | from_yaml)[1] }} {{ "yes" | bool }}')).toBe('2 True');
		expect(fails('{{ x | mandatory("Set x for every site") }}', '', { strict: false }).message).toBe('Set x for every site');
	});

	// The expected values are what Python's re.sub and Ansible's filters (core.py) give.
	it('reads a replacement as Python re.sub does', () => {
		expect(regex_replace('ab', '(a)', '[\\g<0>]')).toBe('[a]b');
		expect(regex_replace('ab', '(a)(x)?', '[\\1\\2]')).toBe('[a]b');
		expect(regex_replace('a.b', '\\.', '\\n')).toBe('a\nb');
		expect(regex_replace('a b', ' ', '\\\\')).toBe('a\\b');
		expect(regex_replace('a b', ' ', '\\.')).toBe('a\\.b');
		expect(regex_replace('ab', 'a', '\\0')).toBe('\0b');
		expect(() => regex_replace('ab', '(a)', '\\2')).toThrow(/group 2/);
		expect(() => regex_replace('ab', 'a', '\\q')).toThrow(/not an escape/);
		expect(() => regex_replace('ab', 'a', 'x\\')).toThrow(/lone backslash/);
	});

	it('takes regex_replace options by position and by keyword', () => {
		expect(regex_replace('aaa', 'a', 'b', false, false, 2)).toBe('bba');
		expect(out('{{ "AaA" | regex_replace("a", "x", ignorecase=true) }} {{ "aaa" | regex_replace("a", "b", count=1) }}')).toBe('xxx baa');
		expect(fails('{{ "aaa" | regex_replace("a", "b", mandatory_count=2) }}').message).toMatch(/should match 2 times, but matches 3/);
		expect(out('{{ 5 | regex_replace("5", "five") }} {{ None | regex_replace("None", "n/a") }}')).toBe('five n/a');
	});

	it('picks groups in regex_search with positional arguments, and takes the flags as keywords', () => {
		expect(out('{{ "Gi1/0/2 up" | regex_search("(\\\\d+)/(\\\\d+)/(\\\\d+)") }}')).toBe('1/0/2');
		expect(out('{{ "Gi1/0/2 up" | regex_search("(\\\\d+)/(?P<port>\\\\d+)", "\\\\1", "\\\\g<port>") }}')).toBe("['1', '0']");
		expect(out('{{ "GI1" | regex_search("gi\\\\d", ignorecase=true) }}|{{ "GI1" | regex_search("gi\\\\d") }}|')).toBe('GI1||');
		expect(fails('{{ "x" | regex_search("x", true) }}').message).toMatch(/not a group to pick/);
	});

	it('takes regex_findall options in the order multiline, ignorecase', () => {
		expect(regex_findall('A\nb', '^[a-z]$', true, true)).toEqual(['A', 'b']);
		expect(regex_findall('A\nb', '^[a-z]$', true)).toEqual(['b']);
		expect(out('{{ "Ab" | regex_findall("[a-z]", ignorecase=true) | join(",") }}')).toBe('A,b');
		expect(regex_findall('a1 b', '(\\w)(\\d)?')).toEqual([['a', '1'], ['b', '']]);
	});

	it('follows Ansible for bool and flatten', () => {
		expect(out('{{ "Yes" | bool }} {{ "y" | bool }} {{ " yes" | bool }} {{ 1 | bool }} {{ 2 | bool }} {{ [1] | bool }} {{ None | bool }}')).toBe(
			'True False False True False False False',
		);
		expect(out('{{ l | flatten }}', 'l: [1, null, "None", "null", [2, null, [3]]]')).toBe('[1, 2, 3]');
		expect(out('{{ l | flatten(levels=1) }} {{ l | flatten(1) }}', 'l: [1, [2, [3, null]]]')).toBe('[1, 2, [3, None]] [1, 2, [3, None]]');
		expect(out('{{ l | flatten(skip_nulls=false) }}', 'l: [1, null, [null]]')).toBe('[1, None, None]');
	});
});

describe('network filters against ansible.utils', () => {
	it('gives address only for a host, not an IPv4 network address', () => {
		expect(ipaddr(['192.24.2.1', 'host.fqdn', '::1', '192.168.32.0/24', 'fe80::100/10', true, ''], 'address')).toEqual(['192.24.2.1', '::1', 'fe80::100']);
		expect(ipaddr('10.0.0.0/31', 'address')).toBe('10.0.0.0');
		expect(ipaddr('2001:db8::/64', 'address')).toBe('2001:db8::');
	});

	it('answers host, cidr, net and address/prefix as netaddr would', () => {
		expect(ipaddr('10.0.0.5/24', 'host')).toBe('10.0.0.5/24');
		expect(ipaddr('10.0.0.0/24', 'host')).toBe(null);
		expect(ipaddr('10.0.0.0/31', 'host')).toBe('10.0.0.0/31');
		expect(ipaddr('10.0.0.5', 'host')).toBe('10.0.0.5/32');
		expect(ipaddr('10.0.0.5/24', 'cidr')).toBe('10.0.0.5/24');
		expect(ipaddr('10.0.0.5/24', 'subnet')).toBe('10.0.0.0/24');
		expect(ipaddr('10.0.0.0/24', 'net')).toBe('10.0.0.0/24');
		expect(ipaddr('10.0.0.5/24', 'net')).toBe(null);
		expect(ipaddr('10.0.0.255/24', 'host/prefix')).toBe(false);
		expect(ipaddr('10.0.0.254/24', 'host/prefix')).toBe('10.0.0.254/24');
	});

	it('counts usable addresses on IPv6 too, and refuses them for a single address', () => {
		expect(ipaddr('2001:db8::/64', 'first_usable')).toBe('2001:db8::1');
		expect(ipaddr('2001:db8::/64', 'last_usable')).toBe('2001:db8::ffff:ffff:ffff:fffe');
		expect(ipaddr('10.0.0.0/31', 'first_usable')).toBe('10.0.0.0');
		expect(ipaddr('10.0.0.0/31', 'last_usable')).toBe('10.0.0.1');
		expect(ipaddr('10.0.0.1/32', 'first_usable')).toBe(null);
		expect(() => ipaddr('10.0.0.1', 'first_usable')).toThrow(/needs a network/);
		expect(ipaddr('10.0.0.1/32', 'wildcard')).toBe('0.0.0.0');
	});

	it('picks an address by number, leaving a single address as it is', () => {
		expect(ipaddr('10.0.0.5', 3)).toBe('10.0.0.5');
		expect(ipaddr('10.0.0.5/32', 3)).toBe('10.0.0.5/32');
		expect(ipaddr('10.0.0.0/24', -1)).toBe('10.0.0.255/24');
		expect(ipaddr('10.0.0.0/24', 1.5)).toBe(false);
	});

	it('writes the value as netaddr does when there is no query, and reads whole numbers as addresses', () => {
		expect(ipaddr('2001:DB8:0:0::1')).toBe('2001:db8::1');
		expect(ipaddr('10.0.0.5/255.255.255.0')).toBe('10.0.0.5/24');
		expect(ipaddr('1234')).toBe('0.0.4.210');
		expect(ipaddr(1234)).toBe('0.0.4.210');
		expect(ipv6('1234')).toBe('::4d2');
		expect(ipaddr(['0.0.0.0/0', '10.0.0.0/8'], 'prefix')).toEqual([8]);
	});

	it('gives the results in ipmath.py’s own examples', () => {
		expect(ipmath('192.168.1.5', 5)).toBe('192.168.1.10');
		expect(ipmath('192.168.1.5', -10)).toBe('192.168.0.251');
		expect(ipmath('192.168.1.1/24', 5)).toBe('192.168.1.6');
		expect(ipmath('192.168.1.6/24', -5)).toBe('192.168.1.1');
		expect(ipmath('192.168.2.6/24', -10)).toBe('192.168.1.252');
		expect(ipmath('2001::1', 10)).toBe('2001::b');
		expect(ipmath('2001::5', -10)).toBe('2000:ffff:ffff:ffff:ffff:ffff:ffff:fffb');
		expect(() => ipmath('10.0.0.1', 1.5)).toThrow(/not a valid integer/);
	});

	// netaddr's is_global, which public and private use: IANA's "globally reachable" column.
	it('answers public and private as netaddr is_global does', () => {
		const pub = (list: string[]) => ipaddr(list, 'public');
		const priv = (list: string[]) => ipaddr(list, 'private');
		// Multicast is global, so neither public (not unicast) nor private.
		expect(pub(['224.0.0.5', 'ff02::1'])).toEqual([]);
		expect(priv(['224.0.0.5', 'ff02::1'])).toEqual([]);
		// Global in IANA's registry, or an exception inside a block that is not.
		expect(pub(['64:ff9b::808:808', '192.88.99.1', '192.0.0.9', '2001:3::1', '3fff::1', '8.8.8.8'])).toEqual(['64:ff9b::808:808', '192.88.99.1', '192.0.0.9', '2001:3::1', '3fff::1', '8.8.8.8']);
		// Not globally reachable.
		expect(priv(['2001:10::1', '2001:db8::1', '10.0.0.1', 'fd00::1', '192.0.0.1'])).toEqual(['2001:10::1', '2001:db8::1', '10.0.0.1', 'fd00::1', '192.0.0.1']);
		expect(pub(['2001:10::1', '127.0.0.1', '::1'])).toEqual([]);
		// Shaped like a netmask or a host mask: global, but never public.
		expect(pub(['128.0.0.0', '1.255.255.255'])).toEqual([]);
		expect(priv(['128.0.0.0', '1.255.255.255'])).toEqual([]);
	});

	it('takes nthhost from the network the value is in', () => {
		expect(nthhost('10.0.0.5/24', 1)).toBe('10.0.0.1');
		expect(nthhost('10.0.0.0/24', -1)).toBe('10.0.0.255');
		expect(nthhost('10.0.0.0/30', 4)).toBe(false);
		expect(nthhost('10.0.0.0/24', 'x')).toBe(false);
		expect(() => nthhost('10.0.0.0/30', -5)).toThrow(/outside/);
	});
});

describe('worker lockdown', () => {
	it('removes network access from the scope and its prototypes', () => {
		const proto = { fetch: () => 'sent', postMessage: () => 'kept' };
		const scope = Object.create(proto) as Record<string, unknown>;
		scope.WebSocket = class {};
		lockdown(scope);
		expect(scope.fetch).toBeUndefined();
		expect(scope.WebSocket).toBeUndefined();
		expect(typeof scope.postMessage).toBe('function');
		expect(() => {
			'use strict';
			scope.fetch = () => 'again';
		}).toThrow();
	});
});

describe('renderer client', () => {
	// A stand-in for the worker: it answers when told to, so the test controls timing.
	class FakeWorker extends EventTarget {
		static all: FakeWorker[] = [];
		requests: { id: number; request: RenderRequest }[] = [];
		terminated = false;
		constructor() {
			super();
			FakeWorker.all.push(this);
		}
		postMessage(message: { id: number; request: RenderRequest }) {
			this.requests.push(message);
		}
		reply(index = 0) {
			const { id, request } = this.requests[index];
			this.dispatchEvent(new MessageEvent('message', { data: { id, result: render(request) } }));
		}
		terminate() {
			this.terminated = true;
		}
	}
	const make = () => new FakeWorker() as unknown as Worker;

	it('returns the result, and only keeps the newest waiting request', async () => {
		FakeWorker.all = [];
		const renderer = new Renderer(2000, make);
		const first = renderer.render({ template: 'one', variables: '' });
		const second = renderer.render({ template: 'two', variables: '' });
		const third = renderer.render({ template: 'three', variables: '' });
		expect(await second).toEqual({ status: 'superseded' });

		const worker = FakeWorker.all[0];
		worker.reply(0);
		const done = await first;
		expect(done.status === 'done' && done.result.ok && done.result.outputs[0].text).toBe('one');
		expect(worker.requests).toHaveLength(2);
		worker.reply(1);
		const last = await third;
		expect(last.status === 'done' && last.result.ok && last.result.outputs[0].text).toBe('three');
		renderer.dispose();
	});

	it('stops a render that runs too long and starts a fresh worker', async () => {
		vi.useFakeTimers();
		try {
			FakeWorker.all = [];
			const renderer = new Renderer(2000, make);
			const slow = renderer.render({ template: 'slow', variables: '' });
			vi.advanceTimersByTime(2000);
			expect(await slow).toEqual({ status: 'timeout', ms: 2000 });
			expect(FakeWorker.all[0].terminated).toBe(true);

			const next = renderer.render({ template: 'fast', variables: '' });
			expect(FakeWorker.all).toHaveLength(2);
			FakeWorker.all[1].reply(0);
			expect((await next).status).toBe('done');
			renderer.dispose();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('Jinja filters and tests that Nunjucks lacks or gets wrong', () => {
	const ports = 'ports:\n  - {name: Gi1, vlan: 10, up: true, speed: 1000}\n  - {name: Gi2, vlan: 20, up: false, speed: 100}\n  - {name: Te1, vlan: 10, up: true, speed: 10000}';

	it('applies the test in selectattr and rejectattr', () => {
		expect(out("{{ ports | selectattr('vlan', 'equalto', 10) | map(attribute='name') | join(',') }}", ports)).toBe('Gi1,Te1');
		expect(out("{{ ports | rejectattr('vlan', 'equalto', 10) | map(attribute='name') | join(',') }}", ports)).toBe('Gi2');
		expect(out("{{ ports | selectattr('up') | length }}", ports)).toBe('2');
		expect(out("{{ ports | selectattr('name', 'match', 'Gi') | length }}", ports)).toBe('2');
		expect(out("{{ ports | selectattr('speed', 'gt', 500) | length }}", ports)).toBe('2');
	});

	it('maps attributes, nested attributes and filters', () => {
		expect(out("{{ l | map(attribute='m.ip') | join(',') }}", 'l: [{m: {ip: a}}, {m: {ip: b}}]')).toBe('a,b');
		expect(out("{{ l | map(attribute='x', default='-') | join(',') }}", 'l: [{x: 1}, {}]')).toBe('1,-');
		expect(out("{{ l | map('upper') | join(',') }}", 'l: [a, b]')).toBe('A,B');
		expect(out("{{ l | map('ipaddr', 'address') | join(',') }}", 'l: [10.0.0.1/24, 10.0.0.2/24]')).toBe('10.0.0.1,10.0.0.2');
	});

	it('sums and compares by attribute', () => {
		expect(out("{{ ports | sum(attribute='speed') }}", ports)).toBe('11100');
		expect(out("{{ [1, 2, 3] | sum(start=10) }}")).toBe('16');
		expect(out("{{ (ports | max(attribute='speed')).name }} {{ (ports | min(attribute='speed')).name }}", ports)).toBe('Te1 Gi2');
		expect(out('{{ [3, 1, 2] | max }}')).toBe('3');
	});

	it('sums by a positional attribute, adds lists together and refuses what Python cannot add', () => {
		expect(out("{{ ports | sum('speed') }} {{ [1] | sum(none, 3) }} {{ [true, 2] | sum }}", ports)).toBe('11100 4 3');
		expect(out('{{ [[1], [2, 3]] | sum(start=[]) }}')).toBe('[1, 2, 3]');
		expect(fails("{{ ['1'] | sum }}").message).toMatch(/'int' and 'str'/);
	});

	it('keeps a value of none in map, which is not a missing one', () => {
		expect(out("{{ l | map(attribute='x', default=9) | list }}", 'l: [{x: 1}, {x: null}, {}]')).toBe('[1, None, 9]');
	});

	it('finds min and max of text in any case, unless asked', () => {
		expect(out("{{ ['b', 'A'] | min }} {{ ['b', 'A'] | max }} {{ ['a', 'B'] | min }} {{ ['a', 'B'] | min(case_sensitive=true) }} {{ ['a', 'B'] | min(true) }}")).toBe('A b a B B');
		expect(fails("{{ ['a', 1] | max }}").message).toMatch(/not supported/);
	});

	it('passes keywords on to the filter or test that select, selectattr and map name', () => {
		expect(out("{{ ['Ab', 'b'] | select('match', 'a', ignorecase=true) | list }} {{ ['Ab', 'b'] | reject('match', 'a', ignorecase=true) | list }}")).toBe("['Ab'] ['b']");
		expect(out("{{ ports | selectattr('name', 'match', 'gi', ignorecase=true) | length }}", ports)).toBe('2');
		expect(out("{{ ['aXa'] | map('regex_replace', 'x', '-', ignorecase=true) | list }}")).toBe("['a-a']");
		expect(out("{{ ['AB'] | select('search', 'a', multiline=true) | list }}")).toBe('[]');
	});

	it('reads Python patterns in the regex tests', () => {
		expect(out("{{ 'Gi1' is match('(?P<type>Gi)') }} {{ 'abc' is search('\\\\Ab') }} {{ 'abc' is search('\\\\Aab') }} {{ 'abc' is search('c\\\\Z') }}")).toBe('True False True True');
		expect(out("{{ 'x\\nab' is match('ab', false, true) }} {{ 'abc' is regex('ab', match_type='fullmatch') }}")).toBe('False False');
		expect(out("{{ 'GI1' is match('gi', ignorecase=true) }} {{ 'GI1' is match('gi', ignorecase=false) }} {{ 'GI1' is search('gi', multiline=true) }} {{ 'GI1' is defined }}")).toBe('True False False True');
	});

	it('has the Ansible tests', () => {
		expect(out("{{ 'Gi1/0/1' is match('Gi') }} {{ 'xGi' is match('Gi') }} {{ 'xGi' is search('Gi') }}")).toBe('True False True');
		expect(out("{{ 10 in [10, 20] }} {{ 'a' in {'a': 1} }} {{ None is none }} {{ 3 is integer }}")).toBe('True True True True');
	});

	it('fails clearly on an unknown test', () => {
		expect(fails("{{ ports | selectattr('vlan', 'nosuch', 1) }}", ports).message).toMatch(/nosuch/);
	});
});

// Each expected value is what Jinja2 prints under Ansible. JavaScript's own rules give another
// answer for every one of them, without an error.
describe('Python truth and printing', () => {
	const empty = 'l: []\nd: {}\ns: ""\nz: 0\nn: null\nfull: [1]';

	it('treats empty lists, dicts and strings, zero and None as false', () => {
		expect(out('{% for v in [l, d, s, z, n, full] %}{% if v %}T{% else %}F{% endif %}{% endfor %}', empty)).toBe('FFFFFT');
		expect(out('{{ "T" if l else "F" }}{{ "T" if d else "F" }}{{ "T" if full else "F" }}', empty)).toBe('FFT');
		expect(out('{{ not l }} {{ not d }} {{ not full }}', empty)).toBe('True True False');
		expect(out('{% if l or d %}T{% elif full and not s %}E{% endif %}', empty)).toBe('E');
	});

	it('returns an operand from "and" and "or", working out the right one only when needed', () => {
		expect(out('{{ l or "default" }}|{{ full or "x" }}|{{ full and "both" }}|{{ l and "x" }}', empty)).toBe('default|[1]|both|[]');
		// The right side would fail if it were worked out.
		expect(out('{{ full or missing.key }} {{ l and missing.key }}', empty)).toBe('[1] []');
	});

	it('uses the same rule in default, ternary, select, reject and selectattr', () => {
		expect(out('{{ l | default("d", true) }} {{ l | d("d") }} {{ full | default("d", boolean=true) }}', empty)).toBe('d [] [1]');
		expect(out('{{ l | ternary("yes", "no") }} {{ full | ternary("yes", "no") }}', empty)).toBe('no yes');
		expect(out('{{ [0, 1, [], "", "a", {}, None] | select | list }} {{ [0, 1, []] | reject | list }}')).toBe("[1, 'a'] [0, []]");
		expect(out("{{ ports | selectattr('vlans') | map(attribute='name') | join(',') }}", 'ports: [{name: a, vlans: []}, {name: b, vlans: [10]}]')).toBe('b');
	});

	it('prints lists, dicts and booleans as Python does, and None as nothing, as Ansible does', () => {
		expect(out('{{ [1, "a", True, None, 1.5] }}')).toBe("[1, 'a', True, None, 1.5]");
		expect(out('{{ d }}', 'd: {name: "it\'s", vlans: [10, 20], up: false}')).toBe(`{'name': "it's", 'vlans': [10, 20], 'up': False}`);
		expect(out('{{ "a\\\\b" }} {{ ["a\\\\b"] }}')).toBe("a\\b ['a\\\\b']");
		expect(out('{{ True }} {{ False }}|{{ None }}|{{ n }}|', empty)).toBe('True False|||');
		expect(out('{% set l = [1] %}{{ l.append(l) }}{{ l }}')).toBe('[1, [...]]');
	});

	it('joins and concatenates as str() writes the values', () => {
		expect(out('{{ "up: " ~ True ~ " " ~ [1, 2] ~ " " ~ None ~ " " ~ 3 }}')).toBe('up: True [1, 2] None 3');
		expect(out('{{ [True, None, 1, "a"] | join(",") }} {{ ports | join(";", attribute="name") }}', 'ports: [{name: a}, {name: b}]')).toBe('True,None,1,a a;b');
		expect(out('{{ [1, 2] | string }} {{ True | string | upper }}')).toBe('[1, 2] TRUE');
	});

	it('writes to_json with the spacing Python uses', () => {
		expect(out('{{ d | to_json }}', 'd: {a: 1, b: [1, "x"], c: {}, e: null}')).toBe('{"a": 1, "b": [1, "x"], "c": {}, "e": null}');
		expect(out('{{ d | to_json(indent=2) }} {{ d | to_json(2) }}', 'd: {a: [1]}')).toBe('{\n  "a": [\n    1\n  ]\n} {\n  "a": [\n    1\n  ]\n}');
		expect(out('{{ d | to_nice_json(indent=2) }}', 'd: {b: 1, a: 2}')).toBe('{\n  "a": 2,\n  "b": 1\n}');
	});
});

describe('comparisons as Python makes them', () => {
	it('compares lists and dicts by their contents', () => {
		expect(out('{{ [1, 2] == [1, 2] }} {{ l == [10, 20] }} {{ l != [10] }} {{ d == {"b": [1], "a": 1} }} {{ d == {"a": 1} }}', 'l: [10, 20]\nd: {a: 1, b: [1]}')).toBe(
			'True True True True False',
		);
		expect(out('{% if ports[0] == {"name": "a", "vlan": 10} %}same{% endif %}', 'ports: [{name: a, vlan: 10}]')).toBe('same');
	});

	it('never makes a string equal to a number, and counts True as 1', () => {
		expect(out('{{ "10" == 10 }} {{ v == 10 }} {{ v == "10" }} {{ 1 == 1.0 }} {{ True == 1 }} {{ None == None }} {{ None == 0 }}', 'v: "10"')).toBe(
			'False False True True True True False',
		);
	});

	it('orders strings, numbers and lists, and refuses to order a string against a number', () => {
		expect(out('{{ "10" < "9" }} {{ [1, 2] < [1, 3] }} {{ [1] < [1, 0] }} {{ True < 2 }} {{ "B" < "a" }}')).toBe('True True True True True');
		expect(fails('{{ v < 10 }}', 'v: "5"').message).toContain("'<' is not supported between instances of 'str' and 'int'");
	});

	it('reads a chain as Python does, each part only while the chain holds', () => {
		expect(out('{{ 1 < 2 < 3 }} {{ 3 > 2 > 1 }} {{ 1 < 3 < 2 }} {{ 1 == 1 == 1 }}')).toBe('True True False True');
		// The last part would fail if it were worked out.
		expect(out('{{ 2 < 1 < missing.key }}')).toBe('False');
	});

	it('finds a list or dict in a list with "in", and keys in a dict', () => {
		expect(out('{{ [10] in groups }} {{ {"a": 1} in items }} {{ "10" in [10] }} {{ "a" in d }} {{ "toString" in d }} {{ "ell" in "hello" }}', 'groups: [[10], [20]]\nitems: [{a: 1}]\nd: {a: 1}')).toBe(
			'True True False True False True',
		);
		expect(fails('{{ 1 in "123" }}').message).toContain("'in <string>' requires a string as left operand, not int");
	});

	it('uses the same rules in the comparison tests and selectattr', () => {
		expect(out('{{ [1] is eq([1]) }} {{ [1] is sameas([1]) }} {{ "10" is equalto(10) }} {{ 3 is gt(2) }} {{ [1] is ne([2]) }}')).toBe('True False False True True');
		expect(out("{{ ports | selectattr('vlans', 'equalto', [10]) | map(attribute='name') | join(',') }}", 'ports: [{name: a, vlans: [10]}, {name: b, vlans: [20]}]')).toBe('a');
	});
});

describe('for loops with a condition', () => {
	const vars = 'items: [1, 2, 3, 4]\nports: [{name: a, up: true}, {name: b, up: false}, {name: c, up: true}]';

	it('leaves out the items the condition rejects before the loop', () => {
		expect(out('{% for x in items if x > 2 %}{{ x }},{% endfor %}', vars)).toBe('3,4,');
		expect(out("{% for p in ports if p.up %}{{ p.name }}{% endfor %}", vars)).toBe('ac');
	});

	it('counts only the items kept in loop.index, loop.length, loop.last and else', () => {
		expect(out('{% for p in ports if p.up %}{{ loop.index }}/{{ loop.length }}{{ "." if loop.last else " " }}{% endfor %}', vars)).toBe('1/2 2/2.');
		expect(out('{% for x in items if x > 9 %}{{ x }}{% else %}none{% endfor %}', vars)).toBe('none');
	});

	it('binds several names, and can use variables from outside the loop', () => {
		expect(out('{% for k, v in d.items() if v %}{{ k }}={{ v }} {% endfor %}', 'd: {a: 1, b: 0, c: [], e: x}')).toBe('a=1 e=x ');
		expect(out('{% for k, v in d if v > 1 %}{{ k }} {% endfor %}', 'd: {a: 1, b: 2, c: 3}')).toBe('b c ');
		expect(out('{% for x in items if x not in skip %}{{ x }}{% endfor %}', `${vars}\nskip: [2, 3]`)).toBe('14');
	});

	it('keeps an inline if with else as the list to loop over, as Jinja2 has no loop condition there', () => {
		expect(out('{% for x in a if flag else b %}{{ x }}{% endfor %}', 'a: [1]\nb: [2]\nflag: false')).toBe('2');
	});
});

describe('examples', () => {
	for (const example of EXAMPLES) {
		it(`renders "${example.title}" without errors`, () => {
			const result = render({ template: example.template, variables: example.variables, deviceKey: example.deviceKey });
			if (!result.ok) throw new Error(`${result.error.source} ${JSON.stringify(result.error.position)}: ${result.error.message}`);
			for (const output of result.outputs) expect(output.text).not.toMatch(/undefined|\[object Object\]|NaN/);
		});
	}

	it('renders the access switch example as an engineer would write it by hand', () => {
		const example = EXAMPLES.find((e) => e.id === 'ios-access')!;
		const result = render({ template: example.template, variables: example.variables, deviceKey: example.deviceKey });
		expect(result.ok && result.outputs.map((o) => o.name)).toEqual(['acc-sw-01', 'acc-sw-02']);
		const first = result.ok ? result.outputs[0].text : '';
		expect(first).toContain('hostname acc-sw-01\n!\nvlan 10\n name USERS\nvlan 20\n');
		expect(first).toContain(' ip address 10.10.99.11 255.255.255.0\n');
		expect(first).toContain('ip default-gateway 10.10.99.1\n');
		expect(first).toContain('interface GigabitEthernet1/0/1\n description Reception desk\n switchport mode access\n switchport access vlan 10\n switchport voice vlan 20\n spanning-tree portfast\n no shutdown\n!');
		expect(first).toContain('interface GigabitEthernet1/0/2\n description Access port\n switchport mode access\n switchport access vlan 10\n spanning-tree portfast\n shutdown\n!');
		expect(first).not.toContain('{#');
		expect(first.startsWith('hostname acc-sw-01\n')).toBe(true);
		expect(first).toContain('!\nip default-gateway');
	});
});

describe('Milestone 3 examples', () => {
	const run = (id: string, variables?: (v: string) => string) => {
		const example = EXAMPLES.find((e) => e.id === id)!;
		return render({ template: example.template, variables: variables ? variables(example.variables) : example.variables, deviceKey: example.deviceKey });
	};

	it('has unique ids that are safe in a link', () => {
		const ids = EXAMPLES.map((e) => e.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
	});

	it('renders the NX-OS leaf with group defaults, host overrides and filtered trunks', () => {
		const result = run('nxos-leaf');
		expect(result.ok && result.outputs.map((o) => o.name)).toEqual(['dc1-leaf-01', 'dc1-leaf-02']);
		const [one, two] = result.ok ? result.outputs.map((o) => o.text) : [];
		expect(one.startsWith('hostname dc1-leaf-01\n\nfeature interface-vlan\nfeature hsrp\n\nvlan 10\n  name APP\n')).toBe(true);
		expect(one).toContain(
			'interface Vlan10\n  description APP\n  no shutdown\n  mtu 9216\n  no ip redirects\n  ip address 10.20.10.2/24\n  hsrp version 2\n  hsrp 10\n    preempt\n    priority 110\n    ip 10.20.10.1\n\n',
		);
		expect(one).toContain('interface Ethernet1/49\n  description Uplink to spine\n  switchport\n  switchport mode trunk\n  switchport trunk allowed vlan 10,20\n  mtu 9216\n  no shutdown\n');
		// The second leaf keeps the default priority and takes the next address.
		expect(two).toContain('  ip address 10.20.30.3/24\n  hsrp version 2\n  hsrp 30\n    preempt\n    priority 100\n    ip 10.20.30.1\n');
		expect(one).not.toMatch(/\{[{%#]/);
	});

	it('renders the BGP edge routers line for line', () => {
		const result = run('ios-bgp');
		expect(result.ok && result.outputs[0].text).toBe(
			[
				'hostname edge-rtr-01',
				'!',
				'router bgp 64512',
				' bgp router-id 10.255.0.1',
				' bgp log-neighbor-changes',
				' no bgp default ipv4-unicast',
				' neighbor 10.255.0.2 remote-as 64512',
				' neighbor 10.255.0.2 description edge-rtr-02',
				' neighbor 10.255.0.2 update-source Loopback0',
				' neighbor 192.0.2.1 remote-as 64496',
				' neighbor 192.0.2.1 description Transit A',
				' !',
				' address-family ipv4',
				'  network 198.51.100.0 mask 255.255.255.0',
				'  network 203.0.113.0 mask 255.255.255.0',
				'  neighbor 10.255.0.2 activate',
				'  neighbor 10.255.0.2 next-hop-self',
				'  neighbor 192.0.2.1 activate',
				'  neighbor 192.0.2.1 prefix-list ANNOUNCE out',
				'  neighbor 192.0.2.1 maximum-prefix 1100000 90 restart 30',
				' exit-address-family',
				'!',
				'ip prefix-list ANNOUNCE seq 10 permit 198.51.100.0/24',
				'ip prefix-list ANNOUNCE seq 20 permit 203.0.113.0/24',
				'!',
				'ip route 198.51.100.0 255.255.255.0 Null0 name BGP-ANNOUNCE',
				'ip route 203.0.113.0 255.255.255.0 Null0 name BGP-ANNOUNCE',
				'end',
				'',
			].join('\n'),
		);
		expect(result.ok && result.outputs[1].text).toContain('  neighbor 192.0.2.5 maximum-prefix 1200000 90 restart 30\n');
	});

	it('stops with the template author’s message, and the line, when a router has no router_id', () => {
		const result = run('ios-bgp', (v) => v.replace('    router_id: 10.255.0.2\n', ''));
		expect(!result.ok && result.error).toMatchObject({
			source: 'template',
			message: 'Every edge router needs a router_id.',
			device: 'edge-rtr-02',
			position: { line: 12 },
		});
	});
});

describe('zip', () => {
	it('computes the standard CRC-32', () => {
		expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
	});

	it('writes stored entries with UTF-8 names and a valid directory', () => {
		const bytes = zip([{ name: 'sw1.cfg', data: 'hostname sw1\n' }, { name: 'æble.cfg', data: 'x' }], new Date(2026, 10, 14, 12, 30, 10));
		const view = new DataView(bytes.buffer);
		expect(view.getUint32(0, true)).toBe(0x04034b50);
		expect(view.getUint16(6, true) & 0x0800).toBe(0x0800);
		const end = bytes.length - 22;
		expect(view.getUint32(end, true)).toBe(0x06054b50);
		expect(view.getUint16(end + 10, true)).toBe(2);
		const dirOffset = view.getUint32(end + 16, true);
		expect(view.getUint32(dirOffset, true)).toBe(0x02014b50);
		expect(new TextDecoder().decode(bytes.subarray(30, 37))).toBe('sw1.cfg');
		expect(new TextDecoder().decode(bytes.subarray(37, 50))).toBe('hostname sw1\n');
	});

	it('makes safe file names', () => {
		expect(safeFileName('core-sw1/2')).toBe('core-sw1_2');
		expect(safeFileName('a:b*c?')).toBe('a_b_c_');
		expect(safeFileName('CON')).toBe('_CON');
		expect(safeFileName('..')).toBe('_');
		expect(safeFileName('r1 (2)')).toBe('r1 (2)');
	});
});
