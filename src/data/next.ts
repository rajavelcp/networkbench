// Where the work often goes on after a tool, in one line on its page. Only a step that takes what this
// tool gave or answers what it leaves open; the config tools hand their paste on by themselves
// (src/lib/config-share.ts), so they are not here for that.
const to = (path: string, words: string) => `<a href="/tools/${path}/">${words}</a>`;

export const NEXT: Record<string, string> = {
	'/tools/subnet/': `If the sites need different sizes, the ${to('vlsm', 'VLSM planner')} fits them into one block.`,
	'/tools/vlsm/': `To summarize the plan or turn it into a prefix-list, paste the subnets into the ${to('prefixes', 'prefix calculator')}.`,
	'/tools/prefixes/': `To see what a prefix-list on the device already covers, use the ${to('acl-analyzer', 'ACL and prefix-list analyzer')}.`,
	'/tools/mtu/': `To see what this MSS allows over a long path with loss, use the ${to('throughput', 'throughput calculator')}.`,
	'/tools/throughput/': `If the path has a tunnel, the ${to('mtu', 'MTU calculator')} gives the MSS to enter here.`,
	'/tools/link-check/': `If the settings match and traffic still takes another way, see which route it follows in ${to('route-lookup', 'route lookup')}.`,
	'/tools/route-lookup/': `To see why the router chose that route, use the ${to('bgp-best-path', 'BGP best-path explainer')} or the ${to('ospf', 'OSPF explainer')}.`,
	'/tools/bgp-best-path/': `To change which path wins with a route-map, try it first in the ${to('route-policy', 'route policy simulator')}.`,
	'/tools/ospf/': `To follow one address through a router’s whole table, use ${to('route-lookup', 'route lookup')}.`,
	'/tools/diff/': `For the commands that lead from one configuration to the other, use ${to('config-remediation', 'config remediation')}.`,
	'/tools/config-remediation/': `To compare the two line by line, or <code>show</code> output from before and after the change, use ${to('diff', 'config and text compare')}.`,
	'/tools/automation-playground/': `To see the commands that bring a device to the rendered configuration, use ${to('config-remediation', 'config remediation')}.`,
	'/tools/dns/': `For all of a domain’s records checked at once, run the ${to('health', 'domain health check')}.`,
	'/tools/whois/': `For the domain’s DNS, email and certificates, run the ${to('health', 'domain health check')}.`,
	'/tools/headers/': `If SPF, DKIM or DMARC failed, check the sender’s records with the ${to('health', 'domain health check')}.`,
	'/tools/myip/': `For the registration and routing behind an address, use ${to('ip-whois', 'IP WHOIS')}.`,
};
