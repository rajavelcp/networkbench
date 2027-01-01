import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	type AltName,
	commonName,
	decode,
	fingerprint,
	formatName,
	isSelfIssued,
	issuedBy,
	matchesHost,
	orderChain,
	parsePem,
	toPem,
	verifySignature,
} from '../src/lib/x509';

// A made-up chain (root, issuing CA, leaf), a self-signed RSA certificate, an expired one
// and two CSRs, all generated with OpenSSL for these tests.
const file = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8').replace(/\r/g, '');
const load = (name: string) => decode(parsePem(file(name))[0].der);

const root = load('root.pem');
const issuing = load('int.pem');
const leaf = load('leaf.pem');
const rsa = load('rsa.pem');

describe('parsePem', () => {
	it('finds every block in pasted text', () => {
		const blocks = parsePem(`some text\n${file('leaf.pem')}\nmore text\n${file('int.pem')}`);
		expect(blocks.map((b) => b.label)).toEqual(['CERTIFICATE', 'CERTIFICATE']);
	});

	it('reads bare base64 with no BEGIN line', () => {
		const bare = file('leaf.pem').replace(/-----[^-]+-----/g, '');
		expect(decode(parsePem(bare)[0].der).serial).toBe(leaf.serial);
	});

	it('finds nothing in ordinary text', () => {
		expect(parsePem('hostname sw1')).toEqual([]);
		expect(parsePem('')).toEqual([]);
	});

	it('writes a block back out unchanged', () => {
		expect(toPem(leaf.der, 'CERTIFICATE')).toBe(file('leaf.pem').trim());
	});
});

describe('decoding a certificate', () => {
	it('reads the names', () => {
		expect(leaf.kind).toBe('certificate');
		expect(formatName(leaf.subject)).toBe('CN=www.example.com');
		expect(formatName(leaf.issuer!)).toBe('CN=Example Issuing CA 1, O=Example Trust, C=DK');
		expect(commonName(leaf.issuer!)).toBe('Example Issuing CA 1');
		expect(leaf.names).toEqual<AltName[]>([
			{ kind: 'DNS', value: 'www.example.com' },
			{ kind: 'DNS', value: 'example.com' },
			{ kind: 'DNS', value: '*.apps.example.com' },
			{ kind: 'IP', value: '192.0.2.10' },
			{ kind: 'IP', value: '2001:db8::10' },
		]);
	});

	it('reads the serial number and dates', () => {
		expect(leaf.version).toBe(3);
		expect(leaf.serial).toBe('273a463f45a2e0dbd58449bad8b05e7fd7b707fa');
		expect(leaf.notBefore!.toISOString()).toBe('2026-11-13T16:02:26.000Z');
		expect(leaf.notAfter!.toISOString()).toBe('2036-11-10T16:02:26.000Z');
	});

	it('reads the key and signature', () => {
		expect(leaf.key).toMatchObject({ label: 'ECDSA P-256', algorithm: 'EC', bits: 256 });
		expect(leaf.signatureName).toBe('ECDSA with SHA-256');
		expect(rsa.key).toMatchObject({ label: 'RSA 2048 bits', algorithm: 'RSA', bits: 2048 });
		expect(rsa.signatureName).toBe('SHA-256 with RSA');
		expect(rsa.weakSignature).toBe(false);
	});

	it('reads the extensions', () => {
		expect(leaf.ca).toBe(false);
		expect(leaf.keyUsage).toEqual(['Digital signature']);
		expect(leaf.extendedUsage).toEqual(['TLS server', 'TLS client']);
		expect(leaf.subjectKeyId).toBe('9a8c6a90087779fd3ed59407186cdf42faa4aac8');
		expect(leaf.authorityKeyId).toBe('c5da8e7446c92358dfe5e270fad9e2b9ddf09bc8');
		expect(leaf.ocsp).toEqual(['http://ocsp.example.net']);
		expect(leaf.caIssuers).toEqual(['http://ca.example.net/issuing1.crt']);
		expect(leaf.crl).toEqual(['http://crl.example.net/issuing1.crl']);
		expect(leaf.policies).toEqual(['Domain validated (DV)']);
		expect(leaf.other).toEqual([]);
	});

	it('reads a CA certificate', () => {
		expect(issuing.ca).toBe(true);
		expect(issuing.pathLength).toBe(0);
		expect(issuing.keyUsage).toEqual(['Digital signature', 'Certificate signing', 'CRL signing']);
		expect(root.ca).toBe(true);
		expect(root.pathLength).toBeNull();
	});

	it('reads a longer subject with email and URI names', () => {
		expect(formatName(rsa.subject)).toBe('emailAddress=noc@example.net, CN=router1.example.net, OU=Network, O=Example Corp, ST=California, C=US');
		expect(rsa.names).toEqual<AltName[]>([
			{ kind: 'DNS', value: 'router1.example.net' },
			{ kind: 'Email', value: 'noc@example.net' },
			{ kind: 'URI', value: 'https://router1.example.net/' },
		]);
	});

	it('reads dates written with two-digit years', () => {
		const expired = load('expired.pem');
		expect(expired.notBefore!.toISOString()).toBe('2020-01-01T00:00:00.000Z');
		expect(expired.notAfter!.toISOString()).toBe('2021-01-01T00:00:00.000Z');
	});

	it('refuses things that are not certificates', () => {
		expect(() => decode(new Uint8Array([1, 2, 3]))).toThrow();
		expect(() => decode(new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x00]))).toThrow();
		expect(() => decode(leaf.der.subarray(0, 100))).toThrow();
	});
});

describe('decoding a CSR', () => {
	it('reads the subject, key and requested names', () => {
		const csr = load('rsa.csr');
		expect(csr.kind).toBe('csr');
		expect(formatName(csr.subject)).toBe('CN=vpn.example.org, O=Example ApS, L=Copenhagen, C=DK');
		expect(csr.key.label).toBe('RSA 2048 bits');
		expect(csr.names.map((n) => n.value)).toEqual(['vpn.example.org', 'vpn2.example.org']);
		expect(csr.keyUsage).toEqual(['Digital signature', 'Key encipherment']);
		expect(csr.issuer).toBeUndefined();
	});

	it('tells a CSR from a certificate whatever the label says', () => {
		const mislabelled = file('leaf.csr').replace(/CERTIFICATE REQUEST/g, 'CERTIFICATE');
		expect(decode(parsePem(mislabelled)[0].der).kind).toBe('csr');
	});
});

describe('signatures', () => {
	it('verifies each link of the chain', async () => {
		expect(await verifySignature(leaf, issuing.spki, issuing.key)).toBe('valid');
		expect(await verifySignature(issuing, root.spki, root.key)).toBe('valid');
		expect(await verifySignature(root, root.spki, root.key)).toBe('valid');
		expect(await verifySignature(rsa, rsa.spki, rsa.key)).toBe('valid');
	});

	it('rejects a signature made by another key', async () => {
		expect(await verifySignature(leaf, root.spki, root.key)).toBe('invalid');
		expect(await verifySignature(leaf, rsa.spki, rsa.key)).toBe('invalid');
	});

	it('leaves a curve that Web Crypto does not offer unchecked', async () => {
		for (const name of ['brainpool.pem', 'secp256k1.pem']) {
			const cert = load(name);
			expect(await verifySignature(cert, cert.spki, cert.key), name).toBe('unchecked');
			// An RSA key cannot have made an ECDSA signature, whatever the curve.
			expect(await verifySignature(cert, rsa.spki, rsa.key), name).toBe('invalid');
		}
	});

	it('verifies the signature a CSR carries from its own key', async () => {
		for (const name of ['rsa.csr', 'leaf.csr']) {
			const csr = load(name);
			expect(await verifySignature(csr, csr.spki, csr.key), name).toBe('valid');
		}
	});

	it('computes fingerprints', async () => {
		expect(await fingerprint(leaf.der, 'SHA-256')).toBe('B4:FB:E0:A1:10:F4:CB:74:CF:71:FE:3B:0A:88:AD:68:9D:3F:22:69:FC:95:EA:80:95:F7:4A:F7:93:63:56:E3');
		expect(await fingerprint(rsa.der, 'SHA-1')).toBe('B0:BD:C1:09:C7:5C:6D:1E:8A:D5:9E:32:FB:F2:70:44:48:28:A1:77');
	});
});

describe('matchesHost', () => {
	it('matches exact names, wildcards and addresses', () => {
		expect(matchesHost('www.example.com', leaf.names)).toBe(true);
		expect(matchesHost('WWW.Example.COM.', leaf.names)).toBe(true);
		expect(matchesHost('shop.apps.example.com', leaf.names)).toBe(true);
		expect(matchesHost('192.0.2.10', leaf.names)).toBe(true);
	});

	it('matches an IPv6 address however it is written', () => {
		const names: AltName[] = [{ kind: 'IP', value: '2001:db8::1' }];
		for (const host of ['2001:db8::1', '2001:DB8:0::1', '2001:0db8:0:0:0:0:0:1', '[2001:db8::1]']) expect(matchesHost(host, names), host).toBe(true);
		expect(matchesHost('2001:db8::2', names)).toBe(false);
	});

	it('does not stretch a wildcard over more or fewer labels', () => {
		expect(matchesHost('a.b.apps.example.com', leaf.names)).toBe(false);
		expect(matchesHost('apps.example.com', leaf.names)).toBe(false);
		expect(matchesHost('mail.example.com', leaf.names)).toBe(false);
		expect(matchesHost('', leaf.names)).toBe(false);
	});
});

describe('orderChain', () => {
	it('recognises who issued what', () => {
		expect(issuedBy(leaf, issuing)).toBe(true);
		expect(issuedBy(issuing, root)).toBe(true);
		expect(issuedBy(leaf, root)).toBe(false);
		expect(isSelfIssued(root)).toBe(true);
		expect(isSelfIssued(leaf)).toBe(false);
	});

	it('accepts a chain that is already in order', () => {
		expect(orderChain([leaf, issuing, root])).toEqual({ order: [0, 1, 2], extra: [], inOrder: true, complete: true });
		expect(orderChain([leaf, issuing])).toEqual({ order: [0, 1], extra: [], inOrder: true, complete: false });
	});

	it('puts a shuffled chain right', () => {
		expect(orderChain([root, leaf, issuing])).toMatchObject({ order: [1, 2, 0], inOrder: false, complete: true });
		expect(orderChain([issuing, leaf])).toMatchObject({ order: [1, 0], inOrder: false, complete: false });
	});

	it('sets aside duplicates and unrelated certificates', () => {
		expect(orderChain([leaf, issuing, issuing])).toMatchObject({ order: [0, 1], extra: [2], inOrder: false });
		expect(orderChain([leaf, issuing, root, leaf])).toMatchObject({ order: [0, 1, 2], extra: [3] });
	});

	it('notes a missing link and handles single certificates', () => {
		// Without the issuing CA the root cannot be tied to the leaf.
		expect(orderChain([leaf, root])).toMatchObject({ order: [0], extra: [1], inOrder: false, complete: false });
		expect(orderChain([leaf])).toEqual({ order: [0], extra: [], inOrder: true, complete: false });
		expect(orderChain([rsa])).toEqual({ order: [0], extra: [], inOrder: true, complete: true });
		expect(orderChain([leaf, rsa])).toMatchObject({ order: [0], extra: [1] });
		expect(orderChain([])).toBeNull();
	});
});
