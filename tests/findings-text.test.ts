import { describe, expect, it } from 'vitest';
import { SIMPLE_CONFIG } from '../src/lib/acl/examples';
import { handle as acl } from '../src/lib/acl/report';
import { NO_FINDINGS as NO_ACL_FINDINGS, findingsText as aclText } from '../src/lib/acl/words';
import { SIMPLE_AUDIT } from '../src/lib/config/examples';
import { audit } from '../src/lib/config/references';
import { NO_FINDINGS as NO_AUDIT_FINDINGS, findingsText as auditText } from '../src/lib/config/words';
import { summaryText } from '../src/lib/acl/report';
import { BEST_PATH_SAMPLES } from '../src/lib/bestpath/examples';
import { defaultSettings } from '../src/lib/bestpath/decide';
import { parseBgpOutput } from '../src/lib/bestpath/parse';
import { explain as explainPaths, findingsText as pathText } from '../src/lib/bestpath/view';
import { OSPF_SAMPLES } from '../src/lib/ospf/examples';
import { explainAny, parseAny } from '../src/lib/ospf/versions';
import { findingsText as ospfText } from '../src/lib/ospf/view';
import { analyzePolicy } from '../src/lib/policy/analyze';
import { parsePolicy } from '../src/lib/policy/cisco';
import { SIMPLE_POLICY } from '../src/lib/policy/examples';
import { NO_FINDINGS as NO_POLICY_FINDINGS, findingsText as policyText } from '../src/lib/policy/words';

const aclFindings = (text: string) => {
	const r = acl({ kind: 'analyze', text, platform: 'auto' });
	if (r.kind !== 'analyzed') throw new Error(r.kind);
	return aclText(r.parsed, r.reports);
};
const policyFindings = (text: string) => policyText(analyzePolicy(parsePolicy(text, 'auto'), text));

describe('Copy findings', () => {
	it('gives the ACL analyzer’s findings a line each', () => {
		const lines = aclFindings(SIMPLE_CONFIG).split('\n');
		expect(lines[0]).toBe(
			'OFFICE-IN, seq 30 (shadowed): “30 deny tcp host 203.0.113.66 host 192.0.2.10 eq 443”: Never matches: seq 10 takes all of its traffic first, some with the opposite action, so this deny never applies.',
		);
		expect(lines).toHaveLength(3);
		expect(aclFindings('ip access-list extended A\n 10 permit ip any any')).toBe(NO_ACL_FINDINGS);
	});

	it('names a line that blocks neighbor discovery', () => {
		expect(aclFindings('ipv6 access-list A\n sequence 10 deny ipv6 any any')).toContain('Blocks IPv6 neighbor discovery (');
	});

	it('gives the reference audit’s findings a line each', () => {
		const a = audit(SIMPLE_AUDIT, 'auto');
		const lines = auditText(a, SIMPLE_AUDIT).split('\n');
		expect(lines).toHaveLength(a.findings.length);
		expect(lines).toContain('Line 42 (Different case): “ip access-group Guest-In in”: IPv4 ACL Guest-In is not defined, but GUEST-IN is (line 9). Names are case-sensitive.');
		expect(auditText(audit('hostname r1', 'auto'), 'hostname r1')).toBe(NO_AUDIT_FINDINGS);
	});

	it('gives the route policy simulator’s findings a line each', () => {
		const text = policyFindings(SIMPLE_POLICY);
		expect(text).toMatch(/^FROM-CUSTOMER, seq 40 \(line \d+, shadowed\): Seq 30 takes every route this sequence matches first/);
		expect(text).toContain('Not used by anything in the paste: prefix-list OLD-CUSTOMER (line 6).');
		expect(policyFindings('route-map A permit 10')).toBe(NO_POLICY_FINDINGS);
		expect(policyFindings('route-map A permit 10\n match ip address prefix-list GONE')).toMatch(/^A, seq 10 \(line \d+, missing\): /m);
	});

	it('says the ACL analyzer’s outcome in a line', () => {
		const r = acl({ kind: 'analyze', text: SIMPLE_CONFIG, platform: 'auto' });
		expect(r.kind === 'analyzed' && summaryText(r.parsed, r.reports)).toMatch(/^2 lists, \d+ lines\. Shadowed: 2, redundant: 1/);
		const clean = acl({ kind: 'analyze', text: 'ip access-list extended A\n 10 permit ip any any', platform: 'auto' });
		expect(clean.kind === 'analyzed' && summaryText(clean.parsed, clean.reports)).toBe(`1 list, 1 line. ${NO_ACL_FINDINGS}`);
	});

	it('gives the best path with its reasons', () => {
		const parsed = parseBgpOutput(BEST_PATH_SAMPLES[0].config);
		const view = explainPaths(parsed, defaultSettings(parsed.platform), [], {});
		const lines = pathText(view, parsed.prefix).split('\n');
		expect(lines[0].startsWith(`${parsed.prefix}: ${view.headline.text}`)).toBe(true);
		expect(lines).toEqual(expect.arrayContaining(view.sentences));
	});

	it('gives the OSPF routes, and what moved after a change', () => {
		const parsed = parseAny(OSPF_SAMPLES[0].config);
		const before = explainAny(parsed, {});
		expect(ospfText(before).split('\n').filter((l) => /^O /.test(l))).toHaveLength(before.routes.length);
		const after = explainAny(parsed, { changes: [JSON.parse(before.whatIf!.fail[0].value)] });
		expect(ospfText(after)).toContain(`Change: ${after.whatIf!.changes[0].label}`);
		expect(ospfText(after)).toContain('Routes after the changes:');
	});
});
