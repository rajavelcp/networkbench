// Where IOS-XE and NX-OS commands hold a secret. Each rule marks the secret with the group `s`; the
// sanitizer replaces what it marks and reads the rest of the line as usual. A secret is hidden here
// even when it is a number or a command word ("password cisco", "community public"), which the
// reading word by word would leave alone.
//
// The forms come from the documents in src/data/sources.ts. A line with a word such as "password"
// that no rule knows falls to LAST_RESORT, which hides everything after the word.

// Any run of spaces matches a space in a pattern (and " ?" none or more), and T is the encryption type before a secret (0, 5,
// 6, 7, 8, 9...), kept as it tells a reader how the secret was stored.
// "<pass:word>" is a word a device also takes cut short: here "pass", "passw", "passwo"...
const cutShort = (_: string, start: string, end: string) => `${start}${[...end].map((c) => `(?:${c}`).join('')}${')?'.repeat(end.length)}`;
const rule = (pattern: string) => new RegExp(pattern.replace(/<([a-z-]+):([a-z-]+)>/g, cutShort).replaceAll('<T>', '(?:\\d{1,2} (?=\\S))?').replaceAll('<W>', '(?<s>"[^"]*"|\\S+)').replaceAll('<REST>', '(?<s>\\S.*)').replaceAll(' ?', '\\s*').replaceAll(' ', '\\s+'), 'di');

const AFTER_SERVER_KEY = 'port|timeout|auth-port|acct-port|authentication|accounting|test|single-connection|directed-request|retransmit';

// Every rule is tried on every line, as one line can hold two secrets.
export const SECRET_RULES: RegExp[] = [
	// SNMP. The community comes after the version and before the options.
	rule('^snmp(?:-s\\w*)? <com:munity> (?:(?:[0-9]|encrypted|clear) (?!(?:ro|rw|view|group|use-))(?=\\S+(?: (?:ro|rw|view|group|use-)| ?$)))?<W>'),
	rule('^snmp(?:-s\\w*)? <h:ost> \\S+(?: (?:(?:vrf|use-vrf|filter-vrf) \\S+|source-interface [a-z-]+ ?[\\d/.]+|traps|informs|version (?:1|2c|3(?: (?:auth|noauth|priv))?)(?=\\s)))* (?!(?:vrf|use-vrf|filter-vrf|source-interface|traps|informs|version|udp[-_]port)\\b)<W>'),
	rule('^snmp(?:-server)? mib community-map <W>'),
	rule('^snmp(?:-server)? mib community-map .*\\bengineid <W>'),
	rule('\\bsnmp-community-string <REST>'),
	rule('^snmp-server engineid (?:local|remote \\S+(?: udp-port \\d+)?(?: vrf \\S+)?) <W>'),
	rule('^snmp-server user .*\\bauth (?:md5|sha(?:-?2)?(?:-?\\d{3})?)(?: (?:224|256|384|512)(?= \\S+))? <W>'),
	rule('^snmp-server user .*\\bpriv(?:acy)? (?:(?:des(?:56)?|3des|aes(?:-\\d+)?)(?: (?:128|192|256)(?= \\S+))? )?<W>'),
	rule('^snmp-server user .*\\bengineid <W>'),
	rule('^rmon event \\d+(?: log)? trap <W>'),
	// AAA servers.
	rule(`^(?:tacacs|radius)-s\\w* (?:.* )?<k:ey> <T>(?<s>"[^"]*"|\\S.*?)(?= (?:${AFTER_SERVER_KEY})\\b|\\s*$)`),
	rule('\\bserver-key <T><REST>'),
	rule('^address ipv[46] .*\\bkey <T><REST>'),
	rule('^(?:test aaa|aaa test) (?:group|server) (?!.* (?:auth-port|acct-port) )(?:(?:radius|tacacs\\+?|ldap) (?:server \\S+ )?)?(?:(?:vrf \\S+|\\d+\\.\\S+) )*\\S+ <W>'),
	rule('^(?:test aaa|aaa test) (?:group|server) .* (?:auth-port|acct-port) \\d+ \\S+ (?!acct-port\\b)<W>'),
	rule('^user \\S+ nthash <T><W>'),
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
	rule('^user(?:<n:ame>)? \\S+ (?:<p:rivilege> \\d+ )?(?:<p:assword>|<s:ecret>) <T>(?<s>\\S.*?)(?= role \\S+$|\\s*$)'),
	rule('^<pas:sword> <T>(?!log$)<REST>'),
	rule('^(?:<nei:ghbor> \\S+|vtp|ip ftp|ip http client) <pas:sword> <T><REST>'),
	rule('^secret <T><REST>'),
	rule('\\buser(?:name)? \\S+ pass <REST>'),
	rule('^<en:able> (?:algorithm-type \\S+ )?(?:<pas:sword>|<sec:ret>)(?: level \\d+)? <T><REST>'),
	// Routing protocols and first-hop redundancy.
	rule('\\bmessage-digest-key \\d+ \\S+ <T><REST>'),
	rule('(?<!ntp )\\b<authentication-k:ey> <T><REST>'),
	rule('^ip rsvp authentication key <T><REST>'),
	rule('\\bbfd authentication .*\\b(?:hex-)?key <T><REST>'),
	rule('^ntp <auth:entication-keys> \\d+ \\S+ (?:\\d (?=\\S{3,}))?<W>'),
	rule('^(?:ipv6 |ip )?(?:ospfv?3? |area \\S+ |encryption |authentication ).*\\b(?:md5|sha1|sha-?256) <T>(?!key-string\\b|key-?chain\\b)<W>'),
	rule('\\besp (?:null|3des|des|aes-cbc|aes-gcm)(?: (?:128|192|256))? <T>(?!null\\b|md5\\b|sha1\\b)<W>'),
	rule('^(?:<st:andby>|vrrp|glbp)(?: \\d+)? <au:thentication> (?:md5 key-string |text )?<T>(?!md5\\b|key-?chain\\b)<W>'),
	rule('^authentication (?:text|md5 key-string) <T><REST>'),
	rule('^authentication mode hmac-sha-256 <T><REST>'),
	rule('\\b(?:area|domain)-password <T>(?<s>\\S.*?)(?= authenticate snp|\\s*$)'),
	rule('^(?:ip )?nhrp authentication <T><REST>'),
	rule('^ip pim .*\\bhello-authentication ah-md5 <T><REST>'),
	rule('(?<![\\w-])key \\d+ (?:md5|sha\\S*) <T><REST>'),
	rule('^tunnel key <REST>'),
	// Key chains.
	rule('^<key-s:tring> <T><REST>'),
	rule('^key-octet-string <T>(?<s>\\S.*?)(?= cryptographic-algorithm |\\s*$)'),
	rule('\\bkey-string <T><REST>'),
	// VPNs.
	rule('\\b<isa:kmp> key <T>(?<s>\\S.*?)(?= (?:<ad:dress>|hostname) |\\s*$)'),
	rule('\\bpre-shared-key (?:address (?:ipv6 )?\\S+(?: \\d\\S+)? |hostname \\S+ )key <T>(?:hex )?<REST>'),
	rule('\\bpre-shared-key (?!address |hostname )(?:(?:local|remote) )?<T>(?:hex )?<REST>'),
	rule('\\bpre-share key <T>(?:hex )?<REST>'),
	rule('^pre-shared(?!-key ) <T><REST>'),
	rule('^group \\S+ key <T><REST>'),
	// The passphrase of an exported or imported key stands at the end, with no word before it.
	rule('^crypto (?:key|pki|ca) (?:export|import) .*\\b(?:3des|des|aes) (?!url\\b|terminal\\b)<REST>'),
	rule('^crypto (?:key|pki|ca) import .*\\b(?:pem|pkcs12) (?:(?:usage-keys|check|exportable|storage \\S+) )*(?:terminal|url \\S+|(?:[a-z0-9]+:|(?:t?ftp|scp|sftp|rcp|flash|nvram|bootflash)\\b)\\S*) (?!password )<REST>'),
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
	rule('\\bidtoken <T><REST>'),
	// The license key of the web security connector, encrypted or not.
	rule('^license [067] <REST>'),
	rule('^secret-key <T><REST>'),
	rule('\\bauthorization["\']? ?[:=]? ?["\']?(?:basic|bearer) <REST>'),
	// A SIM's or a tunnel's login: the password follows the user.
	rule('\\bprofile create \\d+ .*\\b(?:chap|pap|pap_chap|mschapv?2?) \\S+ <REST>'),
	rule('\\bfingerprint (?:(?:md5|sha\\d+) )?<REST>'),
	// Wireless.
	rule('^encryption key \\d+ size \\S+ <T><W>'),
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

// The first word of the rules above that are tied to the start of a command, for a command that stands
// inside another line: in a script, a log message, the output of grep, or behind a mark of an email.
export const COMMAND_STARTS = /(?<=^|[\s"'`|:;=>([{]|-\d{1,6}-)(?=(?:(?:no|default|do)\s+)?(?:snmp(?:-s\w*)?|username|enable|tacacs-server|radius-server|test\s+aaa|aaa\s+test|ntp|crypto|key-string|key-octet-string|neighbor|standby|vrrp|glbp|vtp|cts|mpls\s+ldp|ppp|server-private|pac|license|tunnel\s+key|event\s+manager|ip\s+(?:nhrp|rsvp|pim|msdp|ftp|http|ospf)|ipv6\s+ospf|ospfv3|area|key\s+config-key)\s)/gi;

// "key: x", "community = x" and "Community name: x", as other formats and show commands write them. A
// BGP community stays.
export const LABELLED = [
	rule('\\b(?:key|pass|pw|pin|psk|[a-z_]*community(?:[ _-]*(?:name|string|index|securityname))?)["\']? ?[:=] ?(?!["\']?\\d+:\\d)<REST>'),
	rule('<(?:key|pass|psk|community)>(?<s>[^<]+)'),
];
