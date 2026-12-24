import { describe, expect, it } from 'vitest';
import { AUDIT_SAMPLES } from '../src/lib/config/examples';
import { audit } from '../src/lib/config/references';
import { formatAddress, parseAddress } from '../src/lib/ip';
import { AddressMap, isMask, maskLength } from '../src/lib/sanitize/addresses';
import { SANITIZE_SAMPLES } from '../src/lib/sanitize/examples';
import { type Check, DEFAULTS, Sanitizer, handleWith, outputText } from '../src/lib/sanitize/sanitize';
import { VOCABULARY } from '../src/lib/sanitize/vocabulary';

const run = (text: string, options: Partial<typeof DEFAULTS> = {}) => {
	const result = new Sanitizer().run(text, { ...DEFAULTS, ...options });
	return { ...result, text: outputText(result.lines) };
};
const words = (checks: Check[]) => checks.filter((c) => c.kind === 'word').map((c) => c.word);

describe('addresses', () => {
	const bits = (a: string) => parseAddress(a)!.value.toString(2).padStart(a.includes(':') ? 128 : 32, '0');
	const shared = (a: string, b: string) => {
		const [x, y] = [bits(a), bits(b)];
		let n = 0;
		while (n < x.length && x[n] === y[n]) n++;
		return n;
	};
	const random = (n: number) => Math.floor(Math.random() * n);

	it('keeps how many leading bits two addresses share, past the block they are in', () => {
		for (const [block, own] of [['10.', 8], ['172.16.', 16], ['8.', 8], ['100.64.', 16]] as const) {
			const map = new AddressMap();
			const list = Array.from({ length: 120 }, () => `${block}${Array.from({ length: 4 - own / 8 }, () => 1 + random(3) * random(80)).join('.')}`);
			map.prepare(list);
			for (const a of list) for (const b of list) expect(shared(map.map(a), map.map(b)), `${a} ${b}`).toBe(shared(a, b));
		}
	});

	it('does the same for IPv6 up to the interface ID', () => {
		const map = new AddressMap();
		const list = Array.from({ length: 60 }, () => `2a00:${random(3) + 1}:${random(4)}:${random(4)}::${random(300) + 1}`);
		// Each /32 gets one of its own, so what two of them share is lost.
		for (const a of list) for (const b of list) if (shared(a, b) >= 32) expect(shared(map.map(a), map.map(b)), `${a} ${b}`).toBe(shared(a, b));
	});

	it('keeps a network address one, and every address inside its prefix', () => {
		for (let round = 0; round < 300; round++) {
			const map = new AddressMap();
			const length = 9 + random(22);
			const address = ((10n << 24n) | BigInt(random(1 << 24))) & 0xffffffffn;
			const mask = (0xffffffffn << BigInt(32 - length)) & 0xffffffffn;
			const network = map.map(formatAddress(address & mask, 4), length);
			const value = parseAddress(network)!.value;
			expect(value & ~mask & 0xffffffffn, `${network}/${length}`).toBe(0n);
			expect(parseAddress(map.map(formatAddress(address, 4)))!.value & mask).toBe(value);
		}
	});

	it('changes every private and public address, and leaves masks and special addresses', () => {
		const map = new AddressMap();
		for (const a of ['10.0.0.1', '10.1.1.1', '172.16.0.1', '172.31.9.1', '192.168.0.1', '192.168.1.1', '100.64.0.1', '8.8.8.8', '193.0.6.139', 'fd00::1', '2a00:1450::1', 'fe80::a8bb:ccff:fedd:ee01']) expect(map.map(a), a).not.toBe(a);
		for (const a of ['0.0.0.0', '127.0.0.1', '169.254.1.1', '192.0.2.1', '224.0.0.5', '239.1.1.1', '255.255.255.0', '::', '::1', 'ff02::5', 'fe80::1', '2001:db8::1']) expect(map.map(a), a).toBe(a);
		expect(map.map('8.8.8.8')).toMatch(/^24\d\./);
		expect(map.map('172.20.1.1')).toMatch(/^172\.(1[6-9]|2\d|3[01])\./);
	});

	it('tells masks and wildcards from addresses', () => {
		expect([maskLength('255.255.254.0'), maskLength('0.0.1.255'), maskLength('10.1.1.1')]).toEqual([23, 23, null]);
		expect(['255.255.255.0', '7.255.255.255', '128.0.0.0'].map(isMask)).toEqual([true, true, true]);
		expect(isMask('128.0.0.1')).toBe(false);
	});

	it('has room for a configuration with more public blocks than fit side by side', () => {
		const text = Array.from({ length: 60 }, (_, i) => `ip route ${i + 20}.1.2.0 255.255.255.0 Null0`).join('\n');
		const { text: out, checks } = run(text);
		expect(new Set(out.split('\n').map((l) => l.split(' ')[2])).size).toBe(60);
		expect(out).not.toMatch(/route (?!24\d|25[0-4])/);
		expect(checks.map((c) => c.kind)).toContain('block');
	});

	it('reads an address with a wildcard, a host mask of zeros, a range, a port and a prefix', () => {
		const { text } = run('access-list 10 permit 8.8.8.8 0.0.0.0\nip nat pool P 9.9.9.1-9.9.9.9\nrd 9.9.9.9:50\nip route 8.8.8.0/24 9.9.9.9\n pattern "9\\.9\\.9\\.9"\naccess-list 10 permit 9.9.9.9 128.0.0.0');
		expect(text).not.toMatch(/8\.8\.8|9\.9\.9|9\\\.9/);
		expect(text).toMatch(/POOL-1 (24\d\.\d+\.\d+)\.1-\1\.9/);
	});

	it('keeps a network statement a network by its mask', () => {
		for (let i = 0; i < 20; i++) expect(run('router bgp 65001\n network 10.20.0.0 mask 255.255.0.0').text).toMatch(/network 10\.\d+\.0\.0 mask/);
	});

	it('gives public AS numbers one from the documentation ranges, everywhere the same', () => {
		const { text } = run('router bgp 3356\n neighbor 192.0.2.1 remote-as 174\n neighbor 192.0.2.2 remote-as 65001\nip as-path access-list 1 permit ^174_[0-9]+_3356$\nroute-map R permit 10\n set as-path prepend 3356 3356\n set community 174:100 219939910\nvrf definition V\n rd 3356:1\ntime-range T\n periodic daily 8:00 to 17:00');
		expect(text).toBe('router bgp 64496\n neighbor 192.0.2.1 remote-as 64497\n neighbor 192.0.2.2 remote-as 65001\nip as-path access-list 1 permit ^64497_[0-9]+_64496$\nroute-map RMAP-1 permit 10\n set as-path prepend 64496 64496\n set community 64497:100 64496:1094\nvrf definition VRF-1\n rd 64496:1\ntime-range TIMERANGE-1\n periodic daily 8:00 to 17:00');
	});

	it('replaces MAC addresses, IS-IS system IDs and client identifiers, but not the protocols’ own', () => {
		const { text } = run(' mac-address 0011.2233.4455\n mac-address 00:11:22:33:44:55\n net 49.0001.1921.6800.1001.00\n client-identifier 0100.1122.3344.55\n standby mac-address 0000.0c07.ac01');
		expect(text).toBe(' mac-address 0200.0000.0001\n mac-address 02:00:00:00:00:01\n net 49.0001.0000.0000.0001.00\n client-identifier word-1\n standby mac-address 0000.0c07.ac01');
	});
});

describe('names', () => {
	it('gives a name one replacement on every line that has it, also one that is a command word', () => {
		const { text, checks } = run('vrf definition voice\ninterface Vlan1\n vrf forwarding voice\nip access-list extended IN-ACME\n permit ip any any\ninterface Vlan2\n ip access-group IN-ACME in\nswitchport voice vlan 10');
		expect(text).toBe('vrf definition VRF-1\ninterface Vlan1\n vrf forwarding VRF-1\nip access-list extended ACL-1\n permit ip any any\ninterface Vlan2\n ip access-group ACL-1 in\nswitchport voice vlan 10');
		expect(checks).toEqual([{ kind: 'left', lines: [8], word: 'voice', message: expect.stringContaining('command word') }]);
	});

	it('finds the device’s name in the prompt and in kept text', () => {
		const { text } = run('acme-r1#show running-config\nhostname acme-r1\ninterface Vlan1\n description to ACME-R1 uplink', { text: false });
		expect(text).toBe('device-1#show running-config\nhostname device-1\ninterface Vlan1\n description to device-1 uplink');
	});

	it('leaves names that come with the device', () => {
		const same = 'vrf context management\npolicy-map P1\n class class-default\naaa authentication login default group tacacs+ local\nusername-x';
		expect(run(same).text).toContain('vrf context management');
		expect(run(same).text).toContain('class class-default');
		expect(run(same).text).toContain('login default group tacacs+ local');
	});

	it('never takes a replacement that the paste already holds', () => {
		expect(run('route-map RMAP-1 permit 10\nroute-map B permit 10').text).toBe('route-map RMAP-2 permit 10\nroute-map RMAP-3 permit 10');
	});
});

describe('what no rule knows', () => {
	it('replaces a word that is no command word, and lists it', () => {
		const { text, checks } = run('frobnicate widget Acme99 fast');
		expect(text).toBe('word-1 word-2 word-3 fast');
		expect(words(checks)).toEqual(['frobnicate', 'widget', 'Acme99']);
	});

	it('leaves a word the visitor keeps, and says so', () => {
		const { text, checks } = run('frobnicate fast', { keep: ['frobnicate'] });
		expect(text).toBe('frobnicate fast');
		expect(checks).toEqual([{ kind: 'kept', lines: [1], word: 'frobnicate', message: '' }]);
	});

	it('still hides a secret that the visitor keeps as a word elsewhere', () => {
		const { text } = run('enable password frob\nfrob fast', { keep: ['frob'] });
		expect(text.split('\n')[0]).toBe('enable password <removed>');
	});

	it('points at a command with a word such as "password" that it does not know', () => {
		const { text, checks } = run('something new password shutdown 1234');
		expect(text).toMatch(/password <removed>$/);
		expect(checks.map((c) => c.kind)).toContain('secret');
	});

	it('hides the visitor’s own words wherever they are', () => {
		expect(run(' description ACME uplink', { text: false, hide: ['acme'] }).text).toBe(' description hidden uplink');
		expect(run('interface Vlan1\n shutdown', { hide: ['shut'] }).text).toBe('interface Vlan1\n hiddendown');
	});

	it('hides a secret again where it stands in kept text, and points at one that is a common word', () => {
		const { text } = run('enable password Zq9xk\ninterface Vlan1\n description pw Zq9xk!', { text: false });
		expect(text).not.toContain('Zq9xk');
		expect(run('enable password multicast\nip multicast-routing\nip multicast boundary 10').checks).toEqual([{ kind: 'left', lines: [3], word: 'multicast', message: expect.stringContaining('secret') }]);
	});

	it('is not fooled by characters nobody sees', () => {
		expect(run('enable pass\u200bword shutdown\nenable\u00a0secret\u00a0shutdown').text).toBe('enable password <removed>\nenable secret <removed>');
	});
});

describe('blocks of text', () => {
	it('removes banners, whole', () => {
		expect(run('banner motd ^C\nWelcome to Acme\nsecret access\n^C\nend').text).toBe('banner motd ^C<removed>^C\nend');
		expect(run('banner login #Acme only#\nend').text).toBe('banner login #<removed>#\nend');
	});

	it('goes on reading commands when a banner never ends', () => {
		const { text, checks } = run('banner motd ^C\nenable password shutdown\nAcme');
		expect(text).toBe('banner motd ^C<removed>^C\nenable password <removed>\nword-1');
		expect(checks[0].kind).toBe('block');
	});

	it('removes certificates, keys and comments', () => {
		const { text } = run('crypto pki certificate chain TP\n certificate self-signed 01\n  30820330 30820218 A0030201\n  300D0609\n  \tquit\n! saved by jsmith\n-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\nip ssh pubkey-chain\n username bob\n  key-string\n   AAAAB3NzaC1yc2E\n   exit\n  exit\nend');
		expect(text).not.toMatch(/3082|300D|jsmith|abc|AAAA|bob|RSA/);
		expect(text).toMatch(/end$/);
	});

	it('removes certificate lines that have lost their start or their end', () => {
		expect(run('  30820330 30820218 A0030201 02020101\ninterface Vlan1').text).toBe('  <removed>\ninterface Vlan1');
	});
});

describe('the examples', () => {
	const planted = /acme|hunter2|jsmith|cph|copenhagen|cogent|noc@|FOC\d|070C28|104D00|192\.168\.40|10\.20\.|\b8\.8\.|193\.0\.|\b3356\b|\b174\b/i;
	for (const { id, config } of SANITIZE_SAMPLES) {
		it(`leaves nothing of the owner in the ${id} one, and every line in place`, () => {
			expect(config).toMatch(planted);
			// Every bit flipped, as a random address could hold one of these numbers.
			const { lines } = new Sanitizer(new AddressMap(() => 1)).run(config, DEFAULTS);
			const text = outputText(lines);
			expect(text).not.toMatch(planted);
			expect(lines.at(-1)!.line).toBe(config.split('\n').length);
		});

		it(`says the same about the ${id} one when its output is sanitized again`, () => {
			expect(run(config).checks.length).toBeGreaterThan(0);
			const again = run(run(config).text);
			expect(again.counts.secrets).toBe(0);
		});
	}

	// The point of replacing rather than deleting: the other tools read the output as they read the
	// configuration itself.
	it('gives output in which the reference audit finds the same faults', () => {
		for (const { config } of [...AUDIT_SAMPLES, ...SANITIZE_SAMPLES]) {
			const faults = (text: string, line = (n: number) => n) => audit(text).findings.map((f) => [f.type, f.kind, line(f.line)]);
			const { text, lines } = run(config);
			// A banner is one line afterwards.
			expect(faults(text, (n) => lines[n - 1].line)).toEqual(faults(config));
		}
	});
});

describe('the page’s request', () => {
	it('refuses another platform, whose secrets the rules would miss', () => {
		const result = handleWith(new Sanitizer(), { text: 'set system root-authentication encrypted-password "x"', options: DEFAULTS });
		expect(result).toMatchObject({ kind: 'error', message: expect.stringContaining('Junos') });
	});

	it('keeps the addresses the same from one run to the next', () => {
		const sanitizer = new Sanitizer();
		const once = () => outputText(sanitizer.run('ip route 8.8.8.0 255.255.255.0 10.1.1.1', DEFAULTS).lines);
		expect(once()).toBe(once());
	});

	it('reads a long configuration in good time', () => {
		const text = Array.from({ length: 20_000 }, (_, i) => `interface Vlan${i}\n description link ${i}\n ip address 10.${i % 200}.${i % 250}.1 255.255.255.0\n ip access-group ACL${i % 3000} in`).join('\n');
		const start = performance.now();
		run(text);
		expect(performance.now() - start).toBeLessThan(6000);
	});
});

describe('the command words', () => {
	it('holds no word that is only an example of a password, a user or an owner', () => {
		for (const word of ['cisco', 'cisco123', 'admin', 'administrator', 'changeme', 'letmein', 'acme', 'example', 'public', 'operator1', 'lab', 'hunter2']) expect(VOCABULARY.has(word), word).toBe(false);
	});
});
