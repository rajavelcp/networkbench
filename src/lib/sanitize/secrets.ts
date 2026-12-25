// Where IOS-XE and NX-OS commands hold a secret. Each rule marks the secret with the group `s`; the
// sanitizer replaces what it marks and reads the rest of the line as usual. A secret is hidden here
// even when it is a number or a command word ("password cisco", "community public"), which the
// reading word by word would leave alone.
//
// The forms come from the documents in src/data/sources.ts. A line with a word such as "password"
// that no rule knows falls to LAST_RESORT, which hides everything after the word.

// Any run of spaces matches a space in a pattern (and " ?" none or more), and T is the encryption type before a secret (0, 5,
// 6, 7, 8, 9...), kept as it tells a reader how the secret was stored.
const rule = (pattern: string) => new RegExp(pattern.replaceAll('<T>', '(?:\\d{1,2} (?=\\S))?').replaceAll('<W>', '(?<s>"[^"]*"|\\S+)').replaceAll('<REST>', '(?<s>\\S.*)').replaceAll(' ?', '\\s*').replaceAll(' ', '\\s+'), 'di');

const AFTER_SERVER_KEY = 'port|timeout|auth-port|acct-port|authentication|accounting|test|single-connection|directed-request|retransmit';

// Every rule is tried on every line, as one line can hold two secrets.
export const SECRET_RULES: RegExp[] = [
	// SNMP. The community comes after the version and before the options.
	rule('^snmp-server community (?:[0-9] (?!(?:ro|rw|view|group|use-))(?=\\S+(?: (?:ro|rw|view|group|use-)| ?$)))?<W>'),
	rule('^snmp-server host \\S+(?: (?:(?:vrf|use-vrf|filter-vrf) \\S+|source-interface [a-z-]+ ?[\\d/.]+|traps|informs|version (?:1|2c|3(?: (?:auth|noauth|priv))?)(?=\\s)))* (?!(?:vrf|use-vrf|filter-vrf|source-interface|traps|informs|version|udp[-_]port)\\b)<W>'),
	rule('^snmp(?:-server)? mib community-map <W>'),
	rule('^snmp-server engineid (?:local|remote \\S+(?: udp-port \\d+)?(?: vrf \\S+)?) <W>'),
	rule('^snmp-server user .*\\bauth (?:md5|sha(?:-?2)?(?:-\\d+)?)(?: (?:224|256|384|512)(?= \\S+))? <W>'),
	rule('^snmp-server user .*\\bpriv(?:acy)? (?:(?:des(?:56)?|3des|aes(?:-\\d+)?)(?: (?:128|192|256)(?= \\S+))? )?<W>'),
	rule('^snmp-server user .*\\bengineid <W>'),
	rule('^rmon event \\d+(?: log)? trap <W>'),
	// AAA servers.
	rule(`^(?:tacacs|radius)-server .*\\bkey <T>(?<s>"[^"]*"|\\S.*?)(?= (?:${AFTER_SERVER_KEY})\\b|\\s*$)`),
	rule('\\bserver-key <T><REST>'),
	rule('^server-private .*\\bkey <T><REST>'),
	rule('^(?!s?ntp (?:server|peer) )(?:.*?[^\\w-])?key [05-9] <W>'),
	rule('\\bmap-server \\S+ key <T>(?<s>\\S.*?)(?= (?:hash-function|proxy-reply)\\b|\\s*$)'),
	// A type 7 password made of digits only.
	rule('(?:^| )7 (?<s>[01]\\d{7,})(?!\\S)'),
	rule('^pac key <T><REST>'),
	// "password" where nothing but the password follows it.
	rule('^(?:(?:neighbor|ppp|mpls ldp neighbor|set aggressive-mode|isis|ip msdp|ip ftp|ip http client|vtp|cts credentials|l2tp tunnel|bind authenticate|ldap-server|(?:tacacs|radius)-server|test username)\\b.* )?password (?:peer \\S+ )?<T><REST>'),
	rule('^mpls ldp (?:vrf \\S+ )?password (?:fallback|option \\d+ for \\S+) <T>(?!key-chain\\b)<REST>'),
	// Users and lines. NX-OS writes the role after the password.
	rule('^username \\S+ .*?\\b(?:password|secret|masked-secret) <T>(?<s>\\S.*?)(?= role \\S+$|\\s*$)'),
	rule('^username \\S+ sshkey <REST>'),
	rule('^secret <T><REST>'),
	rule('\\buser(?:name)? \\S+ pass <REST>'),
	rule('^enable (?:algorithm-type \\S+ )?(?:password|secret)(?: level \\d+)? <T><REST>'),
	// Routing protocols and first-hop redundancy.
	rule('\\bmessage-digest-key \\d+ \\S+ <T><REST>'),
	rule('(?<!ntp )\\bauthentication-key <T><REST>'),
	rule('^ntp authentication-keys? \\d+ \\S+ (?:\\d (?=\\S{3,}))?<W>'),
	rule('^(?:ipv6 |ip )?(?:ospfv?3? |area \\S+ |encryption |authentication ).*\\b(?:md5|sha1|sha-?256) <T>(?!key-string\\b|key-?chain\\b)<W>'),
	rule('\\besp (?:null|3des|des|aes-cbc|aes-gcm)(?: (?:128|192|256))? <T>(?!null\\b|md5\\b|sha1\\b)<W>'),
	rule('^(?:standby|vrrp|glbp)(?: \\d+)? authentication (?:md5 key-string <T>|text <T>)?(?!md5\\b|key-?chain\\b)<W>'),
	rule('^authentication (?:text|md5 key-string) <T><REST>'),
	rule('^authentication mode hmac-sha-256 <T><REST>'),
	rule('\\b(?:area|domain)-password <T>(?<s>\\S.*?)(?= authenticate snp|\\s*$)'),
	rule('^ip nhrp authentication <REST>'),
	rule('^ip pim .*\\bhello-authentication ah-md5 <T><REST>'),
	rule('(?<![\\w-])key \\d+ (?:md5|sha\\S*) <T><REST>'),
	rule('^tunnel key <REST>'),
	// Key chains.
	rule('^key-string <T><REST>'),
	rule('^key-octet-string <T>(?<s>\\S.*?)(?= cryptographic-algorithm |\\s*$)'),
	rule('\\bkey-string <T><REST>'),
	// VPNs.
	rule('\\bisakmp key <T>(?<s>\\S.*?)(?= (?:address|hostname) |\\s*$)'),
	rule('\\bpre-shared-key (?:address (?:ipv6 )?\\S+(?: \\d\\S+)? |hostname \\S+ )key <T>(?:hex )?<REST>'),
	rule('\\bpre-shared-key (?!address |hostname )(?:(?:local|remote) )?<T>(?:hex )?<REST>'),
	rule('\\bpre-share key <T>(?:hex )?<REST>'),
	rule('^group \\S+ key <T><REST>'),
	rule('^ppk .*\\bkey (?:hex )?<T><REST>'),
	rule('\\bsession-key (?:in|out)bound (?:ah|esp) \\d+ <REST>'),
	rule('^key config-key \\S+ <REST>'),
	rule('^cts .*\\bpmk <T><W>'),
	rule('^ppp chap hostname <REST>'),
	rule('^ppp pap sent-username <W>'),
	// Scripts: a value under a name of the owner's, and a number typed at a prompt.
	rule('^event manager environment \\S+ <REST>'),
	rule('^action \\S+ cli command "?(?<s>\\d{3,})"?(?!\\S)'),
	rule('^key-hash \\S+ <REST>'),
	rule('^license smart trust idtoken <T><REST>'),
	// Wireless.
	rule('\\bstatic-wep-key .*\\b(?:ascii|hex) <T><REST>'),
	rule('\\b(?:set-key|wpa-psk) (?:ascii|hex) <T><REST>'),
];

// "key X" on its own is the secret of a AAA server or a VPN group, but the number of a key in a key
// chain; the sanitizer knows which section the line is in.
export const SECTION_KEY = rule('^key <T><REST>');

// "authentication X" under a group of HSRP on NX-OS.
export const HSRP_KEY = rule('^authentication (?!md5\\b|text\\b)<W>');

// Lines with a word of LAST_RESORT that hold no secret.
export const NO_SECRET = [
	/^(no\s+)?(service|feature)\s+password[\s-](encryption|recovery)/i,
	/^(no\s+)?password\s+(strength-check|prompt-username|secure-mode|encryption\s+aes|logging)$/i,
	/^security\s+passwords?\s+min-length\s+\d+$/i,
	/^username\s+\S+\s+passphrase\s+(lifetime|warntime|gracetime)\s+[\d\s\w]*$/i,
	/^(no\s+)?enable\s+(password|secret)$/i,
	/^aaa\s+(authentication|authorization)\s/i,
	/^aaa\s+password\s+restriction$/i,
	/^mpls\s+ldp\s+(password\s+(required|rollover|fallback\s+key-chain)|.*\bpassword\s+option\s+\d+\s+for\s+\S+\s+key-chain)\b/i,
	/^cts\s+sxp\s.*\spassword\s+(none|default)\b/i,
	/^ip\s+ssh\s+(server|client)\s+algorithm\s/i,
];

// Everything after one of these words is hidden, whatever the command.
export const LAST_RESORT = rule('(?:^|[^\\w-]|[a-z][-_])(?:password|passwd|passphrase|passcode|pwd|secret|shared-secret|pre-shared-key|psk|pmk|key-string|credentials?|api-?key|auth-?key|private-key|encryption-key|token|bearer|pin)["\']?(?: ?[=:>] ?| )<T><REST>');

// NTP servers name a key by its number, which is no secret.
export const NTP_KEY_ID = /^s?ntp\s+(?:server|peer|trusted-key)\s/i;

// A number right after one of these may be a secret too.
export const KEY_WORDS = new Set(['key', 'md5', 'hash', 'auth', 'pass', 'psk', 'sha1', 'sha256', 'hex', 'code']);
