// Reads X.509 certificates and certificate signing requests (CSRs) for the certificate
// decoder: PEM to DER, a small ASN.1 reader, the fields people look for, and chain ordering.

import { formatAddress, parseAddress } from './ip';

// ---- ASN.1 DER ----

export interface Asn1 {
	// Tag class: 0 universal, 2 context-specific ([0], [1], …).
	cls: number;
	tag: number;
	constructed: boolean;
	// The contents, and the whole element including its tag and length.
	bytes: Uint8Array;
	raw: Uint8Array;
	children: Asn1[];
}

function readAsn1(data: Uint8Array, at: number, depth = 0): { node: Asn1; end: number } {
	if (depth > 40) throw new Error('nested too deeply');
	const start = at;
	const first = data[at++];
	const tag = first & 0x1f;
	if (first === undefined || tag === 0x1f) throw new Error('unsupported tag');
	let length = data[at++];
	if (length === undefined || length === 0x80) throw new Error('unsupported length');
	if (length & 0x80) {
		const count = length & 0x7f;
		if (count > 4) throw new Error('length too long');
		length = 0;
		for (let i = 0; i < count; i++) length = length * 256 + data[at++];
	}
	const end = at + length;
	if (end > data.length) throw new Error('truncated');
	const constructed = (first & 0x20) !== 0;
	const children: Asn1[] = [];
	if (constructed) {
		for (let pos = at; pos < end; ) {
			const child = readAsn1(data, pos, depth + 1);
			children.push(child.node);
			pos = child.end;
		}
	}
	return { node: { cls: first >> 6, tag, constructed, bytes: data.subarray(at, end), raw: data.subarray(start, end), children }, end };
}

export const parseDer = (data: Uint8Array) => readAsn1(data, 0).node;

const isUniversal = (node: Asn1 | undefined, tag: number) => !!node && node.cls === 0 && node.tag === tag;
const isContext = (node: Asn1 | undefined, tag: number) => !!node && node.cls === 2 && node.tag === tag;

export const hex = (bytes: Uint8Array, separator = '') => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(separator);

function oid(node: Asn1): string {
	const parts: number[] = [];
	let value = 0;
	node.bytes.forEach((byte, i) => {
		value = value * 128 + (byte & 0x7f);
		if (byte & 0x80) return;
		if (i === 0 || parts.length === 0) parts.push(Math.min(Math.floor(value / 40), 2), value - 40 * Math.min(Math.floor(value / 40), 2));
		else parts.push(value);
		value = 0;
	});
	return parts.join('.');
}

function text(node: Asn1): string {
	// BMPString is UTF-16; the other string types are read as UTF-8, which covers ASCII too.
	if (node.tag === 30) {
		let out = '';
		for (let i = 0; i + 1 < node.bytes.length; i += 2) out += String.fromCharCode((node.bytes[i] << 8) | node.bytes[i + 1]);
		return out;
	}
	return new TextDecoder().decode(node.bytes);
}

// UTCTime (two-digit year, 50 and above meaning 19xx) or GeneralizedTime.
function time(node: Asn1): Date {
	const value = text(node);
	const match = value.match(node.tag === 23 ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/ : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/);
	if (!match) throw new Error('bad date');
	const [, y, mo, d, h, mi, s = '0'] = match;
	const year = node.tag === 23 ? Number(y) + (Number(y) >= 50 ? 1900 : 2000) : Number(y);
	return new Date(Date.UTC(year, Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
}

// ---- Names for the object identifiers that turn up ----

const ATTRIBUTES: Record<string, string> = {
	'2.5.4.3': 'CN', '2.5.4.4': 'SN', '2.5.4.5': 'serialNumber', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.8': 'ST', '2.5.4.9': 'street',
	'2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.12': 'title', '2.5.4.15': 'businessCategory', '2.5.4.17': 'postalCode', '2.5.4.42': 'GN',
	'2.5.4.97': 'organizationIdentifier', '1.2.840.113549.1.9.1': 'emailAddress', '0.9.2342.19200300.100.1.25': 'DC', '0.9.2342.19200300.100.1.1': 'UID',
	'1.3.6.1.4.1.311.60.2.1.1': 'jurisdictionL', '1.3.6.1.4.1.311.60.2.1.2': 'jurisdictionST', '1.3.6.1.4.1.311.60.2.1.3': 'jurisdictionC',
};

const SIGNATURES: Record<string, { name: string; hash?: string; weak?: boolean }> = {
	'1.2.840.113549.1.1.4': { name: 'MD5 with RSA', weak: true },
	'1.2.840.113549.1.1.5': { name: 'SHA-1 with RSA', hash: 'SHA-1', weak: true },
	'1.2.840.113549.1.1.11': { name: 'SHA-256 with RSA', hash: 'SHA-256' },
	'1.2.840.113549.1.1.12': { name: 'SHA-384 with RSA', hash: 'SHA-384' },
	'1.2.840.113549.1.1.13': { name: 'SHA-512 with RSA', hash: 'SHA-512' },
	'1.2.840.113549.1.1.10': { name: 'RSASSA-PSS' },
	'1.2.840.10045.4.1': { name: 'ECDSA with SHA-1', hash: 'SHA-1', weak: true },
	'1.2.840.10045.4.3.2': { name: 'ECDSA with SHA-256', hash: 'SHA-256' },
	'1.2.840.10045.4.3.3': { name: 'ECDSA with SHA-384', hash: 'SHA-384' },
	'1.2.840.10045.4.3.4': { name: 'ECDSA with SHA-512', hash: 'SHA-512' },
	'1.3.101.112': { name: 'Ed25519' },
	'1.3.101.113': { name: 'Ed448' },
};

const CURVES: Record<string, { name: string; bits: number; size: number }> = {
	'1.2.840.10045.3.1.7': { name: 'P-256', bits: 256, size: 32 },
	'1.3.132.0.34': { name: 'P-384', bits: 384, size: 48 },
	'1.3.132.0.35': { name: 'P-521', bits: 521, size: 66 },
};

const KEY_USAGE = ['Digital signature', 'Non-repudiation', 'Key encipherment', 'Data encipherment', 'Key agreement', 'Certificate signing', 'CRL signing', 'Encipher only', 'Decipher only'];

const EXTENDED_USAGE: Record<string, string> = {
	'1.3.6.1.5.5.7.3.1': 'TLS server', '1.3.6.1.5.5.7.3.2': 'TLS client', '1.3.6.1.5.5.7.3.3': 'Code signing', '1.3.6.1.5.5.7.3.4': 'Email protection',
	'1.3.6.1.5.5.7.3.8': 'Time stamping', '1.3.6.1.5.5.7.3.9': 'OCSP signing', '2.5.29.37.0': 'Any purpose',
	'1.3.6.1.4.1.311.20.2.2': 'Smart card logon', '1.3.6.1.5.5.7.3.17': 'IPsec IKE', '1.3.6.1.5.5.8.2.2': 'IPsec IKE intermediate',
};

const POLICIES: Record<string, string> = {
	'2.23.140.1.2.1': 'Domain validated (DV)',
	'2.23.140.1.2.2': 'Organization validated (OV)',
	'2.23.140.1.2.3': 'Individual validated (IV)',
	'2.23.140.1.1': 'Extended validation (EV)',
};

const EXTENSIONS: Record<string, string> = {
	'2.5.29.9': 'Subject directory attributes', '2.5.29.16': 'Private key usage period', '2.5.29.18': 'Issuer alternative name', '2.5.29.30': 'Name constraints',
	'2.5.29.33': 'Policy mappings', '2.5.29.36': 'Policy constraints', '2.5.29.46': 'Freshest CRL', '2.5.29.54': 'Inhibit any-policy',
	'1.3.6.1.5.5.7.1.11': 'Subject information access', '1.3.6.1.5.5.7.1.12': 'Logotype', '1.3.6.1.4.1.311.20.2': 'Microsoft certificate template name',
	'1.3.6.1.4.1.311.21.7': 'Microsoft certificate template', '1.3.6.1.4.1.311.21.1': 'Microsoft CA version', '1.3.6.1.4.1.311.21.10': 'Microsoft application policies',
	'2.16.840.1.113730.1.1': 'Netscape certificate type', '2.16.840.1.113730.1.13': 'Netscape comment',
};

// ---- What a certificate or CSR holds ----

export interface NamePart {
	type: string;
	value: string;
}

export interface AltName {
	kind: 'DNS' | 'IP' | 'Email' | 'URI' | 'Other';
	value: string;
}

export interface KeyInfo {
	// "RSA 2048 bits", "ECDSA P-256", "Ed25519".
	label: string;
	algorithm: 'RSA' | 'EC' | 'Ed25519' | 'Other';
	bits: number;
	curve?: string;
}

export interface Decoded {
	kind: 'certificate' | 'csr';
	der: Uint8Array;
	subject: NamePart[];
	subjectRaw: Uint8Array;
	names: AltName[];
	key: KeyInfo;
	spki: Uint8Array;
	signatureName: string;
	signatureOid: string;
	weakSignature: boolean;
	// The signed part and the signature over it.
	signed: Uint8Array;
	signature: Uint8Array;
	keyUsage: string[];
	extendedUsage: string[];
	ca: boolean | null;
	pathLength: number | null;
	// Extensions without a decoder here, by name or number.
	other: { name: string; critical: boolean }[];

	// Certificates only.
	version?: number;
	issuer?: NamePart[];
	issuerRaw?: Uint8Array;
	serial?: string;
	notBefore?: Date;
	notAfter?: Date;
	subjectKeyId?: string;
	authorityKeyId?: string;
	ocsp?: string[];
	caIssuers?: string[];
	crl?: string[];
	policies?: string[];
	scts?: number;
	precertificate?: boolean;
	mustStaple?: boolean;
}

function readName(node: Asn1): NamePart[] {
	return node.children.flatMap((set) =>
		set.children.map((pair) => {
			const id = oid(pair.children[0]);
			return { type: ATTRIBUTES[id] ?? id, value: text(pair.children[1]) };
		}),
	);
}

// A name on one line, most specific part first: "CN=www.example.com, O=Example, C=DK".
export const formatName = (name: NamePart[]) => [...name].reverse().map((part) => `${part.type}=${part.value}`).join(', ');

// The name to call a certificate by: its common name, or failing that its organization.
export const commonName = (name: NamePart[]) =>
	name.find((p) => p.type === 'CN')?.value ?? name.find((p) => p.type === 'O')?.value ?? (name.length ? formatName(name) : '(no name)');

function readKey(spki: Asn1): KeyInfo {
	const algorithm = oid(spki.children[0].children[0]);
	const parameter = spki.children[0].children[1];
	if (algorithm === '1.2.840.113549.1.1.1' || algorithm === '1.2.840.113549.1.1.10') {
		// The key is a BIT STRING holding SEQUENCE { modulus, exponent }.
		const modulus = parseDer(spki.children[1].bytes.subarray(1)).children[0].bytes;
		const first = modulus.findIndex((byte) => byte !== 0);
		const bits = first < 0 ? 0 : (modulus.length - first) * 8 - (Math.clz32(modulus[first]) - 24);
		return { label: `RSA ${bits} bits`, algorithm: 'RSA', bits };
	}
	if (algorithm === '1.2.840.10045.2.1') {
		const id = isUniversal(parameter, 6) ? oid(parameter) : '';
		const curve = CURVES[id];
		return { label: `ECDSA ${curve?.name ?? (id || 'unknown curve')}`, algorithm: 'EC', bits: curve?.bits ?? 0, curve: curve?.name };
	}
	if (algorithm === '1.3.101.112') return { label: 'Ed25519', algorithm: 'Ed25519', bits: 256 };
	if (algorithm === '1.3.101.113') return { label: 'Ed448', algorithm: 'Other', bits: 456 };
	return { label: algorithm, algorithm: 'Other', bits: 0 };
}

function readAltNames(node: Asn1): AltName[] {
	return node.children.map((name): AltName => {
		if (name.cls !== 2) return { kind: 'Other', value: 'unknown' };
		if (name.tag === 1) return { kind: 'Email', value: text(name) };
		if (name.tag === 2) return { kind: 'DNS', value: text(name) };
		if (name.tag === 6) return { kind: 'URI', value: text(name) };
		if (name.tag === 7 && (name.bytes.length === 4 || name.bytes.length === 16)) {
			return { kind: 'IP', value: formatAddress(BigInt(`0x${hex(name.bytes)}`), name.bytes.length === 4 ? 4 : 6) };
		}
		if (name.tag === 4 && name.children[0]) return { kind: 'Other', value: formatName(readName(name.children[0])) };
		return { kind: 'Other', value: name.tag === 0 ? 'other name' : `type ${name.tag}` };
	});
}

// Every URI inside an extension, wherever it is nested.
function uris(node: Asn1): string[] {
	if (isContext(node, 6) && !node.constructed) return [text(node)];
	return node.children.flatMap(uris);
}

function readExtensions(list: Asn1, into: Decoded) {
	for (const extension of list.children) {
		const id = oid(extension.children[0]);
		const critical = isUniversal(extension.children[1], 1) && extension.children[1].bytes[0] !== 0;
		const value = parseDerSafe(extension.children.at(-1)!.bytes);
		if (!value) {
			into.other.push({ name: EXTENSIONS[id] ?? id, critical });
			continue;
		}
		switch (id) {
			case '2.5.29.17':
				into.names = readAltNames(value);
				break;
			case '2.5.29.19': {
				const flag = value.children.find((c) => isUniversal(c, 1));
				const length = value.children.find((c) => isUniversal(c, 2));
				into.ca = !!flag && flag.bytes[0] !== 0;
				into.pathLength = length ? Number(BigInt(`0x${hex(length.bytes) || '0'}`)) : null;
				break;
			}
			case '2.5.29.15': {
				const bits = value.bytes.subarray(1);
				into.keyUsage = KEY_USAGE.filter((_, i) => ((bits[i >> 3] ?? 0) & (0x80 >> (i & 7))) !== 0);
				break;
			}
			case '2.5.29.37':
				into.extendedUsage = value.children.map((c) => EXTENDED_USAGE[oid(c)] ?? oid(c));
				break;
			case '2.5.29.14':
				into.subjectKeyId = hex(value.bytes);
				break;
			case '2.5.29.35': {
				const keyId = value.children.find((c) => isContext(c, 0));
				if (keyId) into.authorityKeyId = hex(keyId.bytes);
				break;
			}
			case '1.3.6.1.5.5.7.1.1':
				into.ocsp = value.children.filter((c) => oid(c.children[0]) === '1.3.6.1.5.5.7.48.1').flatMap(uris);
				into.caIssuers = value.children.filter((c) => oid(c.children[0]) === '1.3.6.1.5.5.7.48.2').flatMap(uris);
				break;
			case '2.5.29.31':
				into.crl = uris(value);
				break;
			case '2.5.29.32':
				into.policies = value.children.map((c) => POLICIES[oid(c.children[0])] ?? oid(c.children[0]));
				break;
			case '1.3.6.1.4.1.11129.2.4.2': {
				// An OCTET STRING holding a list: two bytes of total length, then each entry with its
				// own two-byte length.
				const data = value.bytes;
				let count = 0;
				for (let at = 2; at + 2 <= data.length; at += 2 + ((data[at] << 8) | data[at + 1])) count++;
				into.scts = count;
				break;
			}
			case '1.3.6.1.4.1.11129.2.4.3':
				into.precertificate = true;
				break;
			case '1.3.6.1.5.5.7.1.24':
				into.mustStaple = value.children.some((c) => c.bytes.length === 1 && c.bytes[0] === 5);
				break;
			default:
				into.other.push({ name: EXTENSIONS[id] ?? id, critical });
		}
	}
}

function parseDerSafe(data: Uint8Array): Asn1 | null {
	try {
		return parseDer(data);
	} catch {
		return null;
	}
}

// Decodes one DER certificate or CSR. Which of the two it is comes from its structure, not
// from the PEM label, which people sometimes get wrong.
export function decode(der: Uint8Array): Decoded {
	const root = parseDer(der);
	const [body, algorithm, signature] = root.children;
	if (!isUniversal(root, 16) || !isUniversal(body, 16) || !isUniversal(algorithm, 16) || !isUniversal(signature, 3)) {
		throw new Error('not a certificate or CSR');
	}
	const signatureOid = oid(algorithm.children[0]);
	const known = SIGNATURES[signatureOid];
	const fields = body.children;
	const hasVersion = isContext(fields[0], 0);
	const at = hasVersion ? 1 : 0;
	// A certificate has a serial number and then the signature algorithm (starting with an
	// OID); a CSR has a version number and then the subject name (starting with a SET).
	const isCertificate = isUniversal(fields[at], 2) && isUniversal(fields[at + 1], 16) && isUniversal(fields[at + 1].children[0], 6);

	const out: Decoded = {
		kind: isCertificate ? 'certificate' : 'csr',
		der,
		subject: [],
		subjectRaw: new Uint8Array(),
		names: [],
		key: { label: '', algorithm: 'Other', bits: 0 },
		spki: new Uint8Array(),
		signatureName: known?.name ?? signatureOid,
		signatureOid,
		weakSignature: !!known?.weak,
		signed: body.raw,
		signature: signature.bytes.subarray(1),
		keyUsage: [],
		extendedUsage: [],
		ca: null,
		pathLength: null,
		other: [],
	};

	if (isCertificate) {
		const [serial, , issuer, validity, subject, spki] = fields.slice(at);
		if (!issuer || !validity || !subject || !spki) throw new Error('certificate is incomplete');
		out.version = hasVersion ? fields[0].children[0].bytes[0] + 1 : 1;
		out.serial = hex(serial.bytes).replace(/^00(?=.)/, '');
		out.issuer = readName(issuer);
		out.issuerRaw = issuer.raw;
		out.notBefore = time(validity.children[0]);
		out.notAfter = time(validity.children[1]);
		out.subject = readName(subject);
		out.subjectRaw = subject.raw;
		out.key = readKey(spki);
		out.spki = spki.raw;
		const extensions = fields.find((f) => isContext(f, 3))?.children[0];
		if (extensions) readExtensions(extensions, out);
	} else {
		const [version, subject, spki, attributes] = fields;
		if (!isUniversal(version, 2) || !isUniversal(subject, 16) || !isUniversal(spki, 16)) throw new Error('not a certificate or CSR');
		out.subject = readName(subject);
		out.subjectRaw = subject.raw;
		out.key = readKey(spki);
		out.spki = spki.raw;
		// Requested extensions sit in an attribute: SEQUENCE { OID, SET { extensions } }.
		const requested = attributes?.children.find((a) => oid(a.children[0]) === '1.2.840.113549.1.9.14')?.children[1]?.children[0];
		if (requested) readExtensions(requested, out);
	}
	return out;
}

// ---- PEM ----

export interface PemBlock {
	label: string;
	der: Uint8Array;
}

function fromBase64(value: string): Uint8Array | null {
	try {
		return Uint8Array.from(atob(value.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}

// The PEM blocks in pasted text. Text with no "-----BEGIN" lines is tried as bare base64.
export function parsePem(input: string): PemBlock[] {
	const blocks: PemBlock[] = [];
	for (const match of input.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g)) {
		const der = fromBase64(match[2]);
		if (der) blocks.push({ label: match[1], der });
	}
	if (!blocks.length && !input.includes('-----BEGIN') && /^[A-Za-z0-9+/=\s]{100,}$/.test(input.trim())) {
		const der = fromBase64(input);
		if (der) blocks.push({ label: '', der });
	}
	return blocks;
}

export function toPem(der: Uint8Array, label: string): string {
	let binary = '';
	der.forEach((byte) => (binary += String.fromCharCode(byte)));
	return `-----BEGIN ${label}-----\n${btoa(binary).match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----`;
}

// ---- Checks ----

// An address in its short form, so that two ways to write the same one compare equal; or the text.
const shortAddress = (text: string) => {
	const address = parseAddress(text.replace(/^\[(.*)\]$/, '$1'));
	return address ? formatAddress(address.value, address.family) : text;
};

// Whether a hostname or an address is covered by a certificate's names. A "*" stands for exactly one
// label, and only as the whole first label (RFC 6125).
export function matchesHost(host: string, names: AltName[]): boolean {
	const wanted = host.trim().toLowerCase().replace(/\.$/, '');
	if (!wanted) return false;
	return names.some((name) => {
		const value = name.value.toLowerCase().replace(/\.$/, '');
		if (name.kind === 'IP') return shortAddress(value) === shortAddress(wanted);
		if (name.kind !== 'DNS') return false;
		if (!value.startsWith('*.')) return value === wanted;
		const dot = wanted.indexOf('.');
		return dot > 0 && wanted.slice(dot + 1) === value.slice(2);
	});
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

export const isSelfIssued = (cert: Decoded) => !!cert.issuerRaw && sameBytes(cert.issuerRaw, cert.subjectRaw);

// Whether `issuer` looks like the certificate that signed `cert`: its subject is the issuer
// name, and the key identifiers agree where both have one.
export function issuedBy(cert: Decoded, issuer: Decoded): boolean {
	if (!cert.issuerRaw || !sameBytes(cert.issuerRaw, issuer.subjectRaw)) return false;
	return !cert.authorityKeyId || !issuer.subjectKeyId || cert.authorityKeyId === issuer.subjectKeyId;
}

export type Verdict = 'valid' | 'invalid' | 'unchecked';

// Checks the signature on `item` against a public key (SubjectPublicKeyInfo). Returns
// "unchecked" for algorithms the browser's Web Crypto does not offer.
export async function verifySignature(item: Decoded, spki: Uint8Array, key: KeyInfo): Promise<Verdict> {
	const hash = SIGNATURES[item.signatureOid]?.hash;
	const ecdsa = item.signatureOid.startsWith('1.2.840.10045.4.');
	const copy = (bytes: Uint8Array) => new Uint8Array(bytes);
	try {
		if (item.signatureOid === '1.3.101.112' && key.algorithm === 'Ed25519') {
			const imported = await crypto.subtle.importKey('spki', copy(spki), { name: 'Ed25519' }, false, ['verify']);
			return (await crypto.subtle.verify({ name: 'Ed25519' }, imported, copy(item.signature), copy(item.signed))) ? 'valid' : 'invalid';
		}
		if (!hash) return 'unchecked';
		// A curve that Web Crypto does not offer, such as brainpoolP256r1.
		if (ecdsa && key.algorithm === 'EC' && !key.curve) return 'unchecked';
		if (ecdsa && key.curve) {
			// Web Crypto wants r and s side by side at the curve's size; DER has them as two INTEGERs.
			const size = Object.values(CURVES).find((c) => c.name === key.curve)!.size;
			const parts = parseDer(item.signature).children.map((n) => n.bytes);
			const joined = new Uint8Array(size * 2);
			parts.forEach((part, i) => {
				const trimmed = part.subarray(Math.max(0, part.length - size));
				joined.set(trimmed, size * (i + 1) - trimmed.length);
			});
			const imported = await crypto.subtle.importKey('spki', copy(spki), { name: 'ECDSA', namedCurve: key.curve }, false, ['verify']);
			return (await crypto.subtle.verify({ name: 'ECDSA', hash }, imported, joined, copy(item.signed))) ? 'valid' : 'invalid';
		}
		if (!ecdsa && key.algorithm === 'RSA') {
			const imported = await crypto.subtle.importKey('spki', copy(spki), { name: 'RSASSA-PKCS1-v1_5', hash }, false, ['verify']);
			return (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', imported, copy(item.signature), copy(item.signed))) ? 'valid' : 'invalid';
		}
		// The signature type does not fit the key, so this key cannot have made it.
		return 'invalid';
	} catch {
		return 'unchecked';
	}
}

export async function fingerprint(der: Uint8Array, algorithm: 'SHA-1' | 'SHA-256'): Promise<string> {
	return hex(new Uint8Array(await crypto.subtle.digest(algorithm, new Uint8Array(der))), ':').toUpperCase();
}

// ---- Chain order ----

export interface Chain {
	// Indexes into the certificates as pasted, leaf first, each followed by its issuer.
	order: number[];
	// Certificates that are not part of that chain: duplicates, or unrelated ones.
	extra: number[];
	// Whether the chain as pasted is already `order` with nothing extra.
	inOrder: boolean;
	// The last certificate is self-issued, so the chain reaches a root.
	complete: boolean;
}

// Works out the order a server should send certificates in: the leaf, then the certificate
// that issued it, and so on. Returns null when there is no single place to start.
export function orderChain(certs: Decoded[]): Chain | null {
	if (!certs.length) return null;
	// Identical copies are counted once.
	const unique = certs.map((cert, i) => certs.findIndex((other) => sameBytes(other.der, cert.der)) === i);
	const issuerOf = (i: number) => certs.findIndex((other, j) => j !== i && unique[j] && !sameBytes(other.der, certs[i].der) && issuedBy(certs[i], other));
	// The start is a certificate that issued none of the others.
	const starts = certs.map((_, i) => i).filter((i) => unique[i] && !certs.some((other, j) => j !== i && unique[j] && !isSelfIssued(other) && issuedBy(other, certs[i])));
	const leaves = starts.filter((i) => !isSelfIssued(certs[i]) || certs.filter((_, j) => unique[j]).length === 1);
	if (leaves.length !== 1) return null;

	const order = [leaves[0]];
	while (!isSelfIssued(certs[order.at(-1)!])) {
		const next = issuerOf(order.at(-1)!);
		if (next < 0 || order.includes(next)) break;
		order.push(next);
	}
	const extra = certs.map((_, i) => i).filter((i) => !order.includes(i));
	return {
		order,
		extra,
		inOrder: !extra.length && order.every((index, position) => index === position),
		complete: isSelfIssued(certs[order.at(-1)!]),
	};
}
