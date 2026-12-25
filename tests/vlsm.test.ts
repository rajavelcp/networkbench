import { describe, expect, it } from 'vitest';
import { cidr, parseSubnet, prefixToRange, rangeSize } from '../src/lib/ip';
import { readEntries } from '../src/lib/prefix-entries';
import { describeAllocation, planSubnets, readInUse, readNeeds } from '../src/lib/vlsm';

const plain = { growth: 0, p2p: false };
const sizes = (text: string, options = plain) => readNeeds(text, options).needs.map((n) => n.prefix);
const plan = (block: string, text: string, options = plain) => planSubnets(parseSubnet(block)!, readNeeds(text, options).needs);

describe('readNeeds', () => {
	it('reads a name and a host count from each line', () => {
		const { needs, skipped } = readNeeds('Users, 100\n\n# later\nVLAN 20: 50\n12\nno count', plain);
		expect(needs.map((n) => [n.name, n.hosts])).toEqual([['Users', 100], ['VLAN 20', 50], ['Subnet 3', 12]]);
		expect(skipped).toEqual(['Line 6: “no count” needs a host count at the end.']);
	});

	it('leaves room for the network and broadcast addresses', () => {
		expect(sizes('a 1\na 2\na 6\na 7\na 254\na 255')).toEqual([30, 30, 29, 28, 24, 23]);
	});

	it('adds growth, except to links of two hosts, which can be a /31', () => {
		expect(sizes('a 100\nb 2', { growth: 30, p2p: false })).toEqual([24, 30]);
		expect(sizes('a 100\nb 2', { growth: 30, p2p: true })).toEqual([24, 31]);
	});
});

describe('planSubnets', () => {
	it('gives the largest its place first and lists what is left', () => {
		const { placed, failed, free, used } = plan('10.0.0.0/24', 'small 10\nlarge 100\nmiddle 50');
		expect(placed.map((p) => `${p.name} ${cidr(p.subnet)}`)).toEqual(['large 10.0.0.0/25', 'middle 10.0.0.128/26', 'small 10.0.0.192/28']);
		expect(failed).toEqual([]);
		expect(free.map(cidr)).toEqual(['10.0.0.208/28', '10.0.0.224/27']);
		expect(used).toBe(208n);
	});

	it('leaves out what does not fit and still places the rest', () => {
		const { placed, failed } = plan('10.0.0.0/25', 'too large 200\nfits 100\nno room 100');
		expect(placed.map((p) => p.name)).toEqual(['fits']);
		expect(failed.map((n) => n.name)).toEqual(['too large', 'no room']);
	});

	it('describes an allocation, with every address of a /31 usable', () => {
		const [lan, link] = plan('10.0.0.0/24', 'lan 50\nlink 2', { growth: 0, p2p: true }).placed.map((n) => describeAllocation(n));
		expect(lan).toMatchObject({ subnet: '10.0.0.0/26', mask: '255.255.255.192', first: '10.0.0.1', last: '10.0.0.62', broadcast: '10.0.0.63', usable: 62 });
		expect(link).toMatchObject({ subnet: '10.0.0.64/31', first: '10.0.0.64', last: '10.0.0.65', broadcast: '', usable: 2 });
	});
});

describe('subnets already in use', () => {
	const around = (block: string, text: string, used: string) => planSubnets(parseSubnet(block)!, readNeeds(text, plain).needs, readEntries(used).entries);

	it('plans around them, each need in the smallest free block that holds it', () => {
		const { placed, free, taken } = around('10.0.0.0/24', 'a 50\nb 10', '10.0.0.0/26\n10.0.0.96/28');
		expect(placed.map((p) => `${p.name} ${cidr(p.subnet)}`)).toEqual(['b 10.0.0.112/28', 'a 10.0.0.128/26']);
		expect(free.map(cidr)).toEqual(['10.0.0.64/27', '10.0.0.192/26']);
		expect(taken.map(cidr)).toEqual(['10.0.0.0/26', '10.0.0.96/28']);
	});

	it('says what does not fit in one piece, though enough addresses are free', () => {
		const { placed, failed } = around('10.0.0.0/24', 'a 100', '10.0.0.64/26\n10.0.0.128/26');
		expect([placed, failed.map((n) => n.name)]).toEqual([[], ['a']]);
	});

	it('leaves out what is outside the block, and takes a prefix that covers it as all of it', () => {
		expect(around('10.0.0.0/24', 'a 10', '192.0.2.0/24\n2001:db8::/32').taken).toEqual([]);
		expect(around('10.0.0.0/24', 'a 10', '10.0.0.0/8')).toMatchObject({ placed: [], free: [], takenSize: 256n });
	});

	it('never overlaps anything and accounts for every address', () => {
		let seed = 7;
		const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
		for (let i = 0; i < 400; i++) {
			const needs = Array.from({ length: 1 + rand(8) }, (_, k) => `n${k} ${1 + rand(120)}`).join('\n');
			const used = Array.from({ length: rand(5) }, () => `10.0.${rand(4)}.${rand(256)}/${24 + rand(9)}`).join('\n');
			const p = around('10.0.0.0/22', needs, used);
			const all = [...p.placed.map((x) => x.subnet), ...p.free, ...p.taken].map(prefixToRange).sort((a, b) => (a.start < b.start ? -1 : 1));
			expect(all.every((r, k) => !k || r.start === all[k - 1].end + 1n)).toBe(true);
			expect(all.reduce((sum, r) => sum + rangeSize(r), 0n)).toBe(1024n);
			// What failed fits in no free block.
			for (const f of p.failed) expect(p.free.every((x) => x.prefix > f.prefix)).toBe(true);
		}
	});
});

describe('with a cloud’s rules', () => {
	const cloudSizes = (text: string, cloud: 'azure' | 'aws' | 'gcp' | 'oci', growth = 0) => sizes(text, { growth, p2p: true, cloud } as typeof plain);

	it('leaves room for five reserved addresses, down to the smallest subnet and never a /31', () => {
		expect(cloudSizes('a 251\nb 252\nc 60\nd 2', 'aws')).toEqual([24, 23, 25, 28]);
		expect(cloudSizes('a 3\nb 4\nc 2', 'azure')).toEqual([29, 28, 29]);
		expect(cloudSizes('a 2', 'azure', 100)).toEqual([28]);
		expect(cloudSizes('a 252\nb 253\nc 4\nd 5\ne 2', 'gcp')).toEqual([24, 23, 29, 28, 29]);
		expect(cloudSizes('a 253\nb 254\nc 1\nd 2', 'oci')).toEqual([24, 23, 30, 29]);
	});

	it('says when no subnet of the cloud is large enough', () => {
		const { needs, oversized } = readNeeds('fits 65531\nbig 65532', { ...plain, cloud: 'aws' });
		expect(needs.map((n) => n.prefix)).toEqual([16]);
		expect(oversized).toEqual(['“big” needs room for 65,532 hosts. The largest AWS subnet, a /16, holds 65,531: split it over several.']);
	});

	it('describes an allocation without the reserved addresses', () => {
		const [lan] = plan('10.0.0.0/24', 'lan 50', { ...plain, cloud: 'azure' } as typeof plain).placed;
		expect(describeAllocation(lan, 'azure')).toMatchObject({ subnet: '10.0.0.0/26', first: '10.0.0.4', last: '10.0.0.62', broadcast: '10.0.0.63', usable: 59 });
		expect(describeAllocation(lan, 'gcp')).toMatchObject({ first: '10.0.0.2', last: '10.0.0.61', broadcast: '10.0.0.63', usable: 60 });
	});
});

describe('host counts that could be misread', () => {
	const read = (text: string) => readNeeds(text, plain).needs.map((n) => [n.name, n.hosts]);

	it('reads thousands after a tab or a mark', () => {
		expect(read('Users\t1,500\nVoice, 1,500\nLab: 12,000\nGuests\t1\u202f500')).toEqual([['Users', 1500], ['Voice', 1500], ['Lab', 12000], ['Guests', 1500]]);
	});

	it('asks when a comma can be read two ways, and keeps plain CSV', () => {
		const { needs, skipped } = readNeeds('Users 1,500', plain);
		expect([needs, skipped]).toEqual([[], ['Line 1: “Users 1,500” can be 500 or 1,500 hosts. Write the count without a comma.']]);
		expect(read('Users,500\nVLAN 10,50\nVLAN 1000,500')).toEqual([['Users', 500], ['VLAN 10', 50], ['VLAN 1000', 500]]);
	});

	it('does not take the end of a name or of a decimal for a count', () => {
		const { needs, skipped } = readNeeds('VLAN20\nUsers 10.5\nUsers\t1.500\nBranch-10', plain);
		expect(needs).toEqual([]);
		expect(skipped).toHaveLength(4);
		expect(skipped[0]).toBe('Line 1: “VLAN20” needs a host count at the end, a whole number after a space.');
	});

	it('gives the smallest subnet that holds the hosts and their growth', () => {
		expect(sizes('a 1860', { growth: 10, p2p: false })).toEqual([21]); // 2046, all a /21 holds
		for (const cloud of [null, 'aws', 'azure', 'gcp', 'oci'] as const)
			for (const growth of [0, 10, 25, 50, 100])
				for (let hosts = 3; hosts < 9000; hosts++) {
					const [need] = readNeeds(`a ${hosts}`, { growth, p2p: false, cloud }).needs;
					const kept = cloud ? { aws: 5, azure: 5, gcp: 4, oci: 3 }[cloud] : 2;
					const room = (prefix: number) => (2 ** (32 - prefix) - kept) * 100;
					const smallest = cloud === 'aws' ? 28 : cloud && cloud !== 'oci' ? 29 : 30;
					const right = room(need.prefix) >= hosts * (100 + growth) && (need.prefix === smallest || room(need.prefix + 1) < hosts * (100 + growth));
					if (!right) expect.fail(`${cloud} ${hosts} +${growth}% got a /${need.prefix}`);
				}
	});

	it('refuses more hosts than IPv4 has', () => {
		expect(readNeeds('a 4294967294', plain).needs[0].prefix).toBe(0);
		expect(readNeeds('a 4294967295', plain)).toMatchObject({ needs: [], oversized: ['“a” needs room for 4,294,967,295 hosts, more than all of IPv4.'] });
	});
});

describe('readInUse', () => {
	const block = parseSubnet('10.0.0.0/16')!;
	const inUse = (text: string) => readInUse(text, block);

	it('plans from a pasted route table: no default route, no heading', () => {
		const { ranges, notes } = inUse(`S*    0.0.0.0/0 [1/0] via 10.0.0.1
      10.0.0.0/8 is variably subnetted, 2 subnets, 2 masks
C        10.0.1.0/24 is directly connected, Vlan10`);
		expect(ranges.map((r) => rangeSize(r))).toEqual([256n]);
		expect(notes).toEqual(['Already in use, line 1: the default route was left out, as it holds no subnet.']);
	});

	it('keeps clear of every prefix on a line', () => {
		const { ranges, notes } = inUse('permit ip 10.0.0.0/24 10.0.1.0/24');
		expect(notes).toEqual([]);
		expect(planSubnets(block, readNeeds('a 200', plain).needs, ranges).placed.map((p) => cidr(p.subnet))).toEqual(['10.0.2.0/24']);
	});

	it('says what it did not read, and what is outside or covers the block', () => {
		expect(inUse('10.0.0.0/24 - 10.0.3.0/24').notes[0]).toMatch(/could not read/);
		expect(inUse('192.0.2.0/24').notes).toEqual(['1 entry already in use is outside the block: 192.0.2.0/24.']);
		expect(inUse('10.0.0.0/8').notes[0]).toMatch(/covers the whole block/);
	});
});
