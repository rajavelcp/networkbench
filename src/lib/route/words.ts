// The letters before a route in IOS "show ip route" and "show ipv6 route", in words. From the legend
// the command prints; letters that are not here are shown as they are.
const CODES: Record<string, string> = {
	L: 'local',
	C: 'connected',
	LC: 'connected host route',
	S: 'static',
	U: 'per-user static',
	R: 'RIP',
	M: 'mobile',
	B: 'BGP',
	D: 'EIGRP',
	EX: 'EIGRP external',
	'D EX': 'EIGRP external',
	O: 'OSPF',
	'O IA': 'OSPF inter-area',
	'O N1': 'OSPF NSSA external type 1',
	'O N2': 'OSPF NSSA external type 2',
	'O E1': 'OSPF external type 1',
	'O E2': 'OSPF external type 2',
	OI: 'OSPF inter-area',
	OE1: 'OSPF external type 1',
	OE2: 'OSPF external type 2',
	ON1: 'OSPF NSSA external type 1',
	ON2: 'OSPF NSSA external type 2',
	i: 'IS-IS',
	'i su': 'IS-IS summary',
	'i L1': 'IS-IS level 1',
	'i L2': 'IS-IS level 2',
	'i ia': 'IS-IS inter-area',
	I1: 'IS-IS level 1',
	I2: 'IS-IS level 2',
	IA: 'IS-IS inter-area',
	IS: 'IS-IS summary',
	ND: 'neighbor discovery default',
	NDp: 'neighbor discovery prefix',
	o: 'on-demand routing',
	P: 'periodic downloaded static',
	H: 'NHRP',
	l: 'LISP',
	a: 'application',
	m: 'OMP',
};

// "O*E2" is "O E2" that is a candidate for the default route; "+", "%", "&" and "p" are marks too.
export const plainCode = (code: string) =>
	code
		.replace(/[*%+&]/g, ' ')
		.trim()
		.replace(/\s+/g, ' ')
		.replace(/(?<=\S) p$/, '');

export function codeWords(code: string): string {
	const plain = plainCode(code);
	return CODES[plain] ? `${CODES[plain]} (${plain})` : code;
}
