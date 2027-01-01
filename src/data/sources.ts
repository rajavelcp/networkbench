// The documents each tool follows, with links to the exact page, for the "Sources" list at the end
// of its page (src/layouts/Tool.astro). `source` in tools.ts is the one sentence under the title;
// this is what a visitor opens to check an answer. Kept apart from tools.ts, which the browser loads
// for the search and the contact form.
//
// List only what the tool was written from: the notes at the top of its files in src/lib say which.
// The Cisco links go to one release of a guide on purpose, the one that was read, not to "latest".
// A tool that works from arithmetic alone, or only shows what a service answered, has an empty
// list. tests/sources.test.ts checks that every tool has an entry and that every RFC named in its
// `source` sentence is linked here.

export interface SourceDoc {
	name: string;
	href: string;
	// What the tool takes from it, where the name does not say.
	use?: string;
}

const CISCO = 'https://www.cisco.com/c/en/us';
const IOS_ROUTING = `${CISCO}/td/docs/routers/ios/config/17-x/ip-routing/b-ip-routing`;
const IOS_QOS = `${CISCO}/td/docs/routers/ios/config/17-x/qos/b-quality-of-service`;
const IOS_SECURITY = `${CISCO}/td/docs/routers/ios/config/17-x/sec-vpn/b-security-vpn`;
const NX_ROUTING = `${CISCO}/td/docs/dcn/nx-os/nexus9000/106x/configuration/unicast-routing-configuration/cisco-nexus-9000-series-nx-os-unicast-routing-configuration-guide`;
const NX_QOS = `${CISCO}/td/docs/dcn/nx-os/nexus9000/104x/configuration/qos/cisco-nexus-9000-series-nx-os-quality-of-service-configuration-guide-104x`;
const NX_ACL = `${CISCO}/td/docs/dcn/nx-os/nexus9000/104x/configuration/security/cisco-nexus-9000-series-nx-os-security-configuration-guide-release-104x/m-configuring-ip-acls.html`;
const NX_VXLAN = `${CISCO}/td/docs/dcn/nx-os/nexus9000/104x/configuration/vxlan/cisco-nexus-9000-series-nx-os-vxlan-configuration-guide-release-104x`;
const NX_INTERFACES = `${CISCO}/td/docs/dcn/nx-os/nexus9000/104x/configuration/interfaces/cisco-nexus-9000-series-nx-os-interfaces-configuration-guide-release-104x`;
const NX_SECURITY_103 = `${CISCO}/td/docs/dcn/nx-os/nexus9000/103x/configuration/security/cisco-nexus-9000-nx-os-security-configuration-guide-103x`;
const ANSIBLE = 'https://docs.ansible.com/projects/ansible/latest';

const rfc = (number: number, title: string): SourceDoc => ({ name: `RFC ${number}, ${title}`, href: `https://www.rfc-editor.org/rfc/rfc${number}` });

const IOS_BGP_FILTERS: SourceDoc = { name: 'IOS XE 17: Connecting to a Service Provider Using External BGP', href: `${IOS_ROUTING}/m_irg-external-sp-0.html`, use: 'prefix-lists, AS-path and community lists, route-maps' };
const NX_ROUTE_POLICY: SourceDoc = { name: 'Nexus 9000 10.6(x): Configuring Route Policy Manager', href: `${NX_ROUTING}/m_configuring_route_policy_manager.html`, use: 'prefix-lists, lists and route-maps' };
const SPF = rfc(7208, 'SPF');
const DMARC = rfc(7489, 'DMARC');

const CLOUD_SUBNETS: SourceDoc[] = [
	{ name: 'Azure Virtual Network FAQ', href: 'https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-faq', use: 'subnet sizes and reserved addresses' },
	{ name: 'Amazon VPC: Subnet CIDR blocks', href: 'https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html', use: 'subnet sizes and reserved addresses' },
	{ name: 'Google Cloud VPC: Subnets', href: 'https://docs.cloud.google.com/vpc/docs/subnets', use: 'subnet sizes and reserved addresses' },
	{ name: 'Oracle Cloud: Networking Overview', href: 'https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/overview.htm', use: 'the reserved IPv4 addresses' },
	{ name: 'Oracle Cloud: IPv6 Addresses', href: 'https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/ipv6.htm', use: 'IPv4 and IPv6 subnet sizes, and the reserved IPv6 addresses' },
];

export const SOURCES: Record<string, SourceDoc[]> = {
	'/tools/acl-analyzer/': [
		{ name: 'IOS XE 17: Creating an IP Access List and Applying It to an Interface', href: `${IOS_SECURITY}/m_sec-create-ip-apply-0.html` },
		{ name: 'IOS XE 17: IP Access List Entry Sequence Numbering', href: `${IOS_SECURITY}/m_sec-acl-seq-num.html` },
		{ name: 'IOS XE 17: IP Access List Overview', href: `${IOS_SECURITY}/m_sec-access-list-ov-0.html` },
		{ name: 'IOS XE 17: Refining an IP Access List', href: `${IOS_SECURITY}/m_sec-refine-ip-al-0.html`, use: 'fragments' },
		{ name: 'IOS XE 17: Object Groups for ACLs', href: `${IOS_SECURITY}/m_sec_zbf_ogacl-xe.html` },
		{ ...IOS_BGP_FILTERS, use: 'prefix-lists' },
		{ name: 'Nexus 9000 10.4(x): Configure IP ACLs', href: NX_ACL },
		{ ...NX_ROUTE_POLICY, use: 'prefix-lists' },
	],
	'/tools/qos/': [
		{ name: 'IOS XE 17: Applying QoS Features Using the MQC', href: `${IOS_QOS}/m_qos-mqc-0.html` },
		{ name: 'IOS XE 17: QoS Scheduling', href: `${IOS_QOS}/m_qos-scheduling.html` },
		{ name: 'IOS XE 17: QoS Hierarchical Scheduling', href: `${IOS_QOS}/m_qos-hierarchical_scheduling.html` },
		{ name: 'IOS XE 17: Low Latency Queueing with Priority Percentage Support', href: `${CISCO}/td/docs/ios-xml/ios/qos_conmgt/configuration/xe-17/qos-conmgt-xe-17-book/qos-conmgt-llq-pps.html` },
		{ name: 'Catalyst 9300, IOS XE 17.9.x: Configuring QoS', href: `${CISCO}/td/docs/switches/lan/catalyst9300/software/release/17-9/configuration_guide/qos/b_179_qos_9300_cg/configuring_qos.html` },
		{ name: 'Nexus 9000 10.4(x): Configure QoS Classification', href: `${NX_QOS}/configuring-classification.html` },
		{ name: 'Nexus 9000 10.4(x): Configuring Marking', href: `${NX_QOS}/configuring-marking.html` },
		{ name: 'Nexus 9000 10.4(x): Configuring Policing', href: `${NX_QOS}/m-configuring-policing.html` },
	],
	'/tools/route-policy/': [
		IOS_BGP_FILTERS,
		{ name: 'IOS BGP Command Reference: O through show bgp', href: `${CISCO}/td/docs/ios-xml/ios/iproute_bgp/command/irg-cr-book/bgp-n1.html`, use: 'set comm-list delete' },
		{ name: 'IOS XE 17: BGP Route-Map Continue', href: `${CISCO}/td/docs/ios-xml/ios/iproute_bgp/configuration/xe-17/irg-xe-17-book/bgp-route-map-continue.html` },
		{ name: 'Cisco: Use Regular Expressions in BGP', href: `${CISCO}/support/docs/ip/border-gateway-protocol-bgp/13754-26.html`, use: 'AS-path lists' },
		{ name: 'Cisco: Examine Border Gateway Protocol Case Studies', href: `${CISCO}/support/docs/ip/border-gateway-protocol-bgp/26634-bgp-toc.html`, use: 'communities' },
		NX_ROUTE_POLICY,
	],
	'/tools/bgp-best-path/': [
		{ name: 'Cisco: Select BGP Best-path Algorithm', href: `${CISCO}/support/docs/ip/border-gateway-protocol-bgp/13753-25.html`, use: 'IOS-XE' },
		{ name: 'Cisco: How the bgp deterministic-med Command Differs from the bgp always-compare-med Command', href: `${CISCO}/support/docs/ip/border-gateway-protocol-bgp/16046-bgp-med.html`, use: 'IOS-XE' },
		{ name: 'Nexus 9000 10.6(x): BGP', href: `${NX_ROUTING}/configuring-bgp.html`, use: 'path selection and multipath' },
		{ name: 'IOS XE 16: BGP Origin AS Validation', href: `${CISCO}/td/docs/ios-xml/ios/iproute_bgp/configuration/xe-16/irg-xe-16-book/bgp-origin-as-validation.html`, use: 'RPKI states' },
		{ name: 'IOS BGP Command Reference: show ip through Z', href: `${CISCO}/td/docs/ios-xml/ios/iproute_bgp/command/irg-cr-book/bgp-s1.html`, use: 'the format of show ip bgp' },
	],
	'/tools/ospf/': [
		rfc(2328, 'OSPF Version 2'),
		rfc(5340, 'OSPF for IPv6'),
		rfc(3101, 'the OSPF Not-So-Stubby Area Option'),
		rfc(6987, 'OSPF Stub Router Advertisement'),
		{ name: 'IOS OSPF Command Reference: show ip ospf through T', href: `${CISCO}/td/docs/ios-xml/ios/iproute_ospf/command/iro-cr-book/ospf-s1.html`, use: 'the format of the OSPFv2 database' },
		{ name: 'IOS IPv6 Command Reference: show ipv6 na to show ipv6 pr', href: `${CISCO}/td/docs/ios-xml/ios/ipv6/command/ipv6-cr-book/ipv6-s4.html`, use: 'the field names of the OSPFv3 database' },
	],
	'/tools/route-lookup/': [
		{ name: 'Cisco: Route Selection in Cisco Routers', href: `${CISCO}/support/docs/ip/enhanced-interior-gateway-routing-protocol-eigrp/8651-21.html`, use: 'longest prefix, administrative distance and ip classless' },
		{ name: 'Cisco: Configure a Gateway of Last Resort', href: `${CISCO}/support/docs/ip/routing-information-protocol-rip/16448-default.html`, use: 'ip default-network' },
		{ name: 'Catalyst 1000 15.2(7)E: Configuring IP Unicast Routing', href: `${CISCO}/td/docs/switches/lan/catalyst1000/software/releases/15_2_7_e/configuration_guides/rtng/b_1527e_routing_c1000_cg/configuring_ip_unicast_routing.html`, use: 'show ip route' },
		{ name: 'Configure VRF Leaks on IOS XE', href: `${CISCO}/support/docs/ip/ip-routing/216541-vrf-configuration-examples-on-ios-xe.html`, use: 'show ip route vrf' },
		{ name: 'Configure VXLAN eBGP Peering with External Node on Nexus 9000', href: `${CISCO}/support/docs/switches/nexus-9000-series-switches/221712-configure-vxlan-ebgp-peering-with-extern.html`, use: 'NX-OS show ip route' },
	],
	'/tools/config-references/': [
		{ name: 'Nexus 9000 10.4(x): Configure VXLAN', href: `${NX_VXLAN}/m_configuring_vxlan_93x.html`, use: 'the VLAN and VNI mappings' },
		{ name: 'Nexus 9000 10.4(x): Configure VXLAN BGP EVPN', href: `${NX_VXLAN}/m_configuring_vxlan_bgp_evpn.html`, use: 'the EVPN and L3 VNI mappings' },
	],
	'/tools/config-remediation/': [
		{ name: 'Cisco: Configure IP Access Lists', href: `${CISCO}/support/docs/security/ios-firewall/23602-confaccesslists.html`, use: 'editing an access list in place' },
		{ name: 'IOS XE 17: IP Access List Entry Sequence Numbering', href: `${IOS_SECURITY}/m_sec-acl-seq-num.html`, use: 'moving an entry' },
		{ ...IOS_BGP_FILTERS, use: 'editing a prefix-list' },
		{ name: 'Nexus 9000 10.4(x): Configure IP ACLs', href: NX_ACL, use: 'changing and moving a rule' },
		{ name: 'Catalyst 9300, IOS XE 17.9.x: Configuring VLAN Trunks', href: `${CISCO}/td/docs/switches/lan/catalyst9300/software/release/17-9/configuration_guide/vlan/b_179_vlan_9300_cg/configuring_vlan_trunks.html`, use: 'the allowed VLANs' },
		{ name: 'Catalyst 9300, IOS XE 17.16.x: Configuring Private VLANs', href: `${CISCO}/td/docs/switches/lan/catalyst9300/software/release/17-16/configuration_guide/vlan/b_1716_vlan_9300_cg/configuring_private_vlans.html`, use: 'adding and removing private VLANs' },
		{ name: 'IOS BGP Command Reference: neighbor commands', href: `${CISCO}/td/docs/ios-xml/ios/iproute_bgp/command/irg-cr-book/bgp-m1.html`, use: 'removing a neighbor or a peer group' },
		{ name: 'IOS Protocol-Independent Routing Command Reference: redistribute', href: `${CISCO}/td/docs/ios-xml/ios/iproute_pi/command/iri-cr-book/iri-cr-a1.html`, use: 'what “no redistribute” removes under each protocol' },
		{ name: 'IOS QoS Command Reference: class (policy-map)', href: `${CISCO}/td/docs/ios-xml/ios/qos/command/qos-cr-book/qos-a1.html`, use: 'where a new class goes in a policy' },
		{ name: 'IOS IP SLAs Command Reference: ip sla', href: 'https://www.cisco.com/en/US/docs/ios-xml/ios/ipsla/command/sla_i1.html', use: 'changing a scheduled operation' },
		{ name: 'IOS Security Command Reference: enable secret', href: `${CISCO}/td/docs/ios-xml/ios/security/d1/sec-d1-cr-book/sec-cr-e1.html` },
		{ name: 'IOS Security Command Reference: username', href: `${CISCO}/td/docs/ios-xml/ios/security/s1/sec-s1-cr-book/sec-cr-t2-z.html` },
		{ name: 'Ansible: cisco.ios.ios_user', href: `${ANSIBLE}/collections/cisco/ios/ios_user_module.html`, use: 'changing a user in place' },
		{ name: 'Ansible: cisco.nxos.nxos_user', href: `${ANSIBLE}/collections/cisco/nxos/nxos_user_module.html`, use: 'changing a user in place' },
		{ name: 'Nexus 9000 10.4(x): OSPFv2', href: `${CISCO}/td/docs/dcn/nx-os/nexus9000/104x/unicast-routing-configuration/cisco-nexus-9000-series-nx-os-unicast-routing-configuration-guide/m_configuring_ospfv2.html`, use: 'area numbers and passive interfaces' },
		{ name: 'Nexus 3000: Configuring Route Policy Manager', href: 'https://www.cisco.com/en/US/docs/switches/datacenter/nexus3000/sw/unicast/l3_rpm.html', use: 'an empty prefix-list' },
		{ name: 'Cisco: node utils for NX-OS', href: 'https://github.com/cisco/cisco-network-node-utils', use: 'changing VNIs, the NVE source, HSRP groups and vPC' },
		{ name: 'Ansible: cisco.nxos.nxos_route_maps', href: `${ANSIBLE}/collections/cisco/nxos/nxos_route_maps_module.html`, use: 'changing a match' },
		{ name: 'Nexus 9000 10.4(x): Configuring HSRP', href: `${CISCO}/td/docs/dcn/nx-os/nexus9000/104x/unicast-routing-configuration/cisco-nexus-9000-series-nx-os-unicast-routing-configuration-guide/m_configuring_hsrp.html`, use: 'the order in a group' },
		{ name: 'Ansible: cisco.nxos.nxos_vpc', href: 'https://github.com/ansible-collections/cisco.nxos/blob/main/plugins/modules/nxos_vpc.py', use: 'the vPC domain' },
		{ name: 'IOS EIGRP Command Reference', href: `${CISCO}/td/docs/ios-xml/ios/iproute_eigrp/command/ire-cr-book/ire-a1.html`, use: 'named EIGRP' },
		{ name: 'IOS IS-IS Command Reference: net', href: `${CISCO}/td/docs/ios-xml/ios/iproute_isis/command/irs-cr-book/irs-l1.html`, use: 'changing a NET' },
		{ name: 'hier_config', href: 'https://github.com/netdevops/hier_config', use: 'its NX-OS rules for changing users and vty lines in place' },
		{ name: 'Ansible: cisco.ios.ios_config', href: `${ANSIBLE}/collections/cisco/ios/ios_config_module.html`, use: 'the Ansible tasks' },
		{ name: 'Ansible: cisco.nxos.nxos_config', href: `${ANSIBLE}/collections/cisco/nxos/nxos_config_module.html`, use: 'the Ansible tasks' },
	],
	'/tools/link-check/': [
		{ name: 'Catalyst 9300, IOS XE 17.13.x: Configuring VLAN Trunks', href: `${CISCO}/td/docs/switches/lan/catalyst9300/software/release/17-13/configuration_guide/vlan/b_1713_vlan_9300_cg/configuring_vlan_trunks.html`, use: 'trunk modes, native and allowed VLANs' },
		{ name: 'Catalyst 9000, IOS XE 17: EtherChannels', href: `${CISCO}/td/docs/switches/lan/c9000/lyr2-fwd/etherchannel/etherchannel-configuration-guide/etherchannels.html`, use: 'LACP and PAgP modes' },
		{ name: 'Nexus 9000 10.4(x): Configuring Layer 2 Interfaces', href: `${NX_INTERFACES}/m_configuring_layer_2_interfaces_9x.html`, use: 'trunks and default modes' },
		{ name: 'Nexus 9000 10.4(x): Configuring Port Channels', href: `${NX_INTERFACES}/m_configuring_port_channels_93x.html`, use: 'channel modes' },
		{ name: 'Nexus 9000 10.4(x): Configuring Basic Interface Parameters', href: `${NX_INTERFACES}/m_configuring_basic_interface_parameters_93x.html`, use: 'ports that start shut down, MTU' },
		{ name: 'Cisco: Troubleshoot FEC on Catalyst 9000 Switches', href: `${CISCO}/support/docs/switches/catalyst-9500-series-switches/222829-troubleshoot-fec-on-catalyst-9000-switch.html`, use: 'FEC names' },
		{ name: 'Cisco: Configure Jumbo/Giant Frame Support on Catalyst Switches', href: `${CISCO}/support/docs/switches/catalyst-6000-series-switches/24048-148.html`, use: 'system mtu jumbo' },
		{ name: 'Nexus 9000 7.x: Configuring STP Extensions', href: `${CISCO}/td/docs/switches/datacenter/nexus9000/sw/7-x/layer2/configuration/guide/b_Cisco_Nexus_9000_Series_NX-OS_Layer_2_Switching_Configuration_Guide_7x/configuring_stp_extensions_using_nx_os.html`, use: 'Bridge Assurance and BPDU Guard' },
		{ name: 'Cisco: Troubleshoot MTU on Catalyst 9000 Series Switches', href: `${CISCO}/support/docs/switches/catalyst-9500-series-switches/217233-troubleshoot-mtu-on-catalyst-9000-series.html` },
		{ name: 'Cisco: Configure and Verify Maximum Transmission Unit on Cisco Nexus Platforms', href: `${CISCO}/support/docs/switches/nexus-9000-series-switches/118994-config-nexus-00.html`, use: 'network-qos MTU' },
		{ name: 'Nexus 7000: Configuring VLANs', href: `${CISCO}/td/docs/switches/datacenter/sw/nx-os/layer2/configuration/guide/b_Cisco_Nexus_7000_Series_NX-OS_Layer_2_Switching_Configuration_Guide/m_configuring_vlans.html`, use: 'suspended and deleted VLANs' },
		rfc(2328, 'OSPF Version 2'),
		rfc(5340, 'OSPF for IPv6'),
		rfc(6286, 'AS-Wide Unique BGP Identifier for BGP-4'),
		{ name: 'NetworkLessons: OSPF TTL Security Check', href: 'https://networklessons.com/ospf/ospf-ttl-security-check' },
		{ name: 'Cisco: OSPF Support for Fast Hello Packets', href: 'https://www.cisco.com/en/US/docs/ios/12_0s/feature/guide/fasthelo.html' },
		{ name: 'Cisco: Troubleshoot OSPF Neighbor Problems', href: `${CISCO}/support/docs/ip/open-shortest-path-first-ospf/13699-29.html` },
		{ name: 'Cisco: Troubleshoot Border Gateway Protocol Basic Issues', href: `${CISCO}/support/docs/ip/border-gateway-protocol-bgp/218027-troubleshoot-border-gateway-protocol-bas.html` },
		{ name: 'IOS XE 17: Configuring BGP Neighbor Session Options', href: `${IOS_ROUTING}/m_irg-neighbor-0.html`, use: 'TTL security' },
		{ name: 'Nexus 9000 10.6(x): Configuring BGP', href: `${CISCO}/td/docs/dcn/nx-os/nexus9000/106x/configuration/unicast-routing-configuration/cisco-nexus-9000-series-nx-os-unicast-routing-configuration-guide/configuring-bgp.html`, use: 'address families, neighbors on an interface' },
	],
	'/tools/config-sanitizer/': [
		{ name: 'Cisco: Understand Cisco IOS Password Encryption', href: `${CISCO}/support/docs/ios-feature-sets/ios-security-feature-sets/220127-understand-cisco-ios-password-encryption.html`, use: 'why encrypted passwords are removed too' },
		{ name: 'IOS XE 16.10: Controlling Switch Access with Passwords and Privilege Levels', href: `${CISCO}/td/docs/ios-xml/ios/sec_usr_cfg/configuration/xe-16-10/sec-usr-cfg-xe-16-10-book/sec-cfg-sec-4cli.html`, use: 'enable, user and line passwords' },
		{ name: 'IOS XE 17: Configuring SNMP Support', href: `${CISCO}/td/docs/ios-xml/ios/snmp/configuration/xe-17-x/snmp-xe-17-book/nm-snmp-cfg-snmp-support.html` },
		{ name: 'IOS XE 17: Encrypted Preshared Key', href: `${CISCO}/td/docs/ios-xml/ios/sec_conn_ikevpn/configuration/xe-17/sec-ike-for-ipsec-vpns-xe-17-book/sec-encrypt-preshare.html`, use: 'VPN keys' },
		{ name: 'Nexus 9000 10.4(x): Configuring SNMP', href: `${CISCO}/td/docs/switches/datacenter/nexus9000/sw/104x/config-guides/cisco-nexus-9000-series-nx-os-system-management-configuration-guide-release-104x/m-configuring-snmp-10x.html` },
		{ name: 'Nexus 9000 10.4(x): Configuring TACACS+', href: `${CISCO}/td/docs/dcn/nx-os/nexus9000/104x/configuration/security/cisco-nexus-9000-series-nx-os-security-configuration-guide-release-104x/m-configuring-tacacs.html` },
		{ name: 'Nexus 9000 10.3(x): Configuring Keychain Management', href: `${NX_SECURITY_103}/m-configuring-keychain-management.html` },
		{ name: 'Nexus 9000 10.3(x): Configuring Password Encryption', href: `${NX_SECURITY_103}/m-configuring-password-encryption.html` },
		rfc(9637, 'Expanding the IPv6 Documentation Space'),
	],
	'/tools/automation-playground/': [
		{ name: 'Jinja: Template Designer Documentation', href: 'https://jinja.palletsprojects.com/en/stable/templates/' },
		{ name: 'Ansible: Using filters to manipulate data', href: `${ANSIBLE}/playbook_guide/playbooks_filters.html` },
		{ name: 'Ansible: Using the ipaddr filter', href: `${ANSIBLE}/collections/ansible/utils/docsite/filters_ipaddr.html` },
	],
	'/tools/diff/': [
		{ name: 'Catalyst 1000 15.2(7)E: Configuring IP Unicast Routing', href: `${CISCO}/td/docs/switches/lan/catalyst1000/software/releases/15_2_7_e/configuration_guides/rtng/b_1527e_routing_c1000_cg/configuring_ip_unicast_routing.html`, use: 'show ip route' },
		{ name: 'Configure VRF Leaks on IOS XE', href: `${CISCO}/support/docs/ip/ip-routing/216541-vrf-configuration-examples-on-ios-xe.html`, use: 'show ip route vrf' },
		{ name: 'IOS XE 17: BGP Dynamic Neighbors', href: `${IOS_ROUTING}/m_irg-bgp-dynamic-neighbors.html`, use: 'show ip bgp summary' },
		{ name: 'Understand Show IP OSPF Neighbor Command Output', href: `${CISCO}/support/docs/ip/open-shortest-path-first-ospf/13688-16.html` },
		{ name: 'Catalyst 9400 17.12: Checking Port Status and Connectivity', href: `${CISCO}/td/docs/switches/lan/catalyst9400/software/release/17-12/configuration_guide/int_hw/b_1712_int_and_hw_9400_cg/checking_port_status_and_connectivity.html`, use: 'show interfaces status' },
		{ name: 'Configure VXLAN eBGP Peering with External Node on Nexus 9000', href: `${CISCO}/support/docs/switches/nexus-9000-series-switches/221712-configure-vxlan-ebgp-peering-with-extern.html`, use: 'NX-OS show ip route and show ip bgp summary' },
		{ name: 'Nexus 9000 10.4(x): Configuring the Underlay', href: `${NX_VXLAN}/m_configuring_the_underlay.html`, use: 'NX-OS show ip ospf neighbors' },
		{ name: 'Nexus 7000: Interfaces Command Reference, Show Commands', href: `${CISCO}/td/docs/switches/datacenter/nexus7000/sw/interfaces/command/cisco_nexus7000_interfaces_command_ref/show_commands.html`, use: 'show interface brief' },
		{ name: 'Troubleshoot EtherChannels on Catalyst 9000 Switches', href: `${CISCO}/support/docs/switches/catalyst-9300-series-switches/220367-troubleshoot-etherchannels-on-catalyst-9.html`, use: 'show etherchannel summary' },
		{ name: 'Nexus 7000 NX-API CLI Reference: Port-Channel Commands', href: 'https://developer.cisco.com/docs/nx-api-cli-reference-for-the-cisco-nexus-7000-series-platform/port-channel-commands', use: 'show port-channel summary' },
		{ name: 'Understand and Configure Nexus 9000 vPC with Best Practices', href: `${CISCO}/support/docs/switches/nexus-9000-series-switches/218333-understand-and-configure-nexus-9000-vpc.html`, use: 'show vpc brief' },
		{ name: 'IOS First Hop Redundancy Protocols Command Reference', href: 'https://www.cisco.com/en/US/docs/ios-xml/ios/ipapp_fhrp/command/fhp-s1.html', use: 'show standby brief and show vrrp brief' },
		{ name: 'Nexus 9000 NX-API CLI Reference: HSRP Commands', href: 'https://developer.cisco.com/docs/cisco-nexus-9000-series-nx-api-cli-reference/latest/hsrp-commands', use: 'show hsrp brief' },
		{ name: 'Nexus 9000 NX-API CLI Reference: VRRPv3 Commands', href: 'https://developer.cisco.com/docs/cisco-nexus-9000-series-nx-api-cli-reference/latest/vrrpv3-commands', use: 'show vrrpv3 brief' },
		{ name: 'Nexus 9000 NX-API CLI Reference: CDP Commands', href: 'https://developer.cisco.com/docs/nx-api-cli-reference-for-the-cisco-nexus-9000-series-platform/cdp-commands', use: 'show cdp neighbors' },
	],
	'/tools/mtu/': [
		rfc(2784, 'GRE'),
		rfc(7348, 'VXLAN'),
		rfc(8926, 'GENEVE'),
		rfc(4303, 'ESP'),
		rfc(3948, 'UDP Encapsulation of IPsec ESP Packets'),
		rfc(2516, 'PPPoE'),
		rfc(3032, 'MPLS Label Stack Encoding'),
		{ name: 'WireGuard: Next Generation Kernel Network Tunnel', href: 'https://www.wireguard.com/papers/wireguard.pdf' },
		{ name: 'wg-quick(8)', href: 'https://man7.org/linux/man-pages/man8/wg-quick.8.html' },
		{ name: 'IOS XE 17: Configuring TCP', href: `${CISCO}/td/docs/routers/ios/config/17-x/ip-addressing/b-ip-addressing/m_iap-tcp_for_xe.html`, use: 'ip tcp adjust-mss' },
		{ name: 'Nexus 9000 10.4(x): Configuring IP Tunnels', href: `${CISCO}/td/docs/dcn/nx-os/nexus9000/104x/configuration/interfaces/cisco-nexus-9000-series-nx-os-interfaces-configuration-guide-release-104x/m_configuring_ip_tunnels_9x.html` },
		{ name: 'AWS Site-to-Site VPN: Best practices for a customer gateway device', href: 'https://docs.aws.amazon.com/vpn/latest/s2svpn/cgw-best-practice.html', use: 'MTU and MSS per cipher' },
		{ name: 'AWS Site-to-Site VPN quotas', href: 'https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html', use: 'jumbo frames and path MTU discovery' },
		{ name: 'AWS Site-to-Site VPN User Guide', href: 'https://docs.aws.amazon.com/pdfs/vpn/latest/s2svpn/s2s-vpn-user-guide.pdf', use: 'the ciphers it offers' },
		{ name: 'Azure: TCP/IP performance tuning for Azure VMs', href: 'https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-tcpip-performance-tuning', use: 'the recommended MTU and MSS' },
		{ name: 'Azure: About VPN devices for connections', href: 'https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-vpn-devices', use: 'the MSS its gateway sets' },
		{ name: 'Azure: Cryptographic requirements for VPN gateways', href: 'https://learn.microsoft.com/en-us/azure/vpn-gateway/vpn-gateway-about-compliance-crypto', use: 'the ciphers it offers' },
	],
	'/tools/throughput/': [
		{ name: 'Mathis and others, 1997: The Macroscopic Behavior of the TCP Congestion Avoidance Algorithm', href: 'https://doi.org/10.1145/263932.264023' },
	],
	'/tools/subnet/': [
		{ name: 'IANA: IPv4 Special-Purpose Address Space', href: 'https://www.iana.org/assignments/iana-ipv4-special-registry' },
		{ name: 'IANA: IPv6 Special-Purpose Address Space', href: 'https://www.iana.org/assignments/iana-ipv6-special-registry' },
		...CLOUD_SUBNETS,
		{ name: 'Azure: Conceptual planning for IPv6 networking', href: 'https://learn.microsoft.com/en-us/azure/architecture/networking/guide/ipv6-ip-planning', use: 'the addresses reserved in an IPv6 subnet' },
	],
	'/tools/prefixes/': [
		{ ...IOS_BGP_FILTERS, use: 'prefix-lists' },
		{ name: 'IOS XE 17: Object Groups for ACLs', href: `${IOS_SECURITY}/m_sec_zbf_ogacl-xe.html` },
		{ ...NX_ROUTE_POLICY, use: 'prefix-lists' },
		{ name: 'Nexus 7000 Security Command Reference: O Commands', href: `${CISCO}/td/docs/switches/datacenter/nexus7000/sw/security/command/cisco_nexus7000_security_command_ref/o_commands.html`, use: 'object groups' },
	],
	'/tools/vlsm/': CLOUD_SUBNETS,
	'/tools/myip/': [],
	'/tools/ip-whois/': [
		{ name: 'AWS: IP address range JSON syntax', href: 'https://docs.aws.amazon.com/vpc/latest/userguide/aws-ip-syntax.html', use: 'services, regions and zones' },
		{ name: 'Azure: service tags', href: 'https://learn.microsoft.com/en-us/azure/virtual-network/service-tags-overview', use: 'service tags, their regions and the file for each Azure cloud' },
		{ name: 'Google: IP address ranges', href: 'https://knowledge.workspace.google.com/admin/security/obtain-google-ip-address-ranges', use: 'what the Google Cloud list covers' },
		{ name: 'Oracle Cloud: IP address ranges', href: 'https://docs.oracle.com/iaas/Content/General/Concepts/addressranges.htm', use: 'service tags and regions' },
	],
	'/tools/mac/': [
		{ name: 'Wireshark’s copy of the IEEE registries', href: 'https://www.wireshark.org/download/automated/data/manuf' },
		rfc(4291, 'IP Version 6 Addressing Architecture'),
	],
	'/tools/health/': [SPF, DMARC, rfc(8659, 'DNS Certification Authority Authorization')],
	'/tools/dns/': [SPF, DMARC],
	'/tools/whois/': [],
	'/tools/cert-decoder/': [
		rfc(5280, 'X.509 Certificates and CRLs'),
		rfc(2986, 'PKCS #10 Certification Requests'),
		rfc(6125, 'checking a host name against a certificate'),
	],
	'/tools/headers/': [rfc(5322, 'Internet Message Format')],
	'/tools/capture/': [
		{ name: 'IOS XE 17: Embedded Packet Capture Overview', href: `${CISCO}/td/docs/ios-xml/ios/epc/configuration/xe-17/epc-xe-17-book/nm-packet-capture-xe.html` },
		{ name: 'Catalyst 9300, IOS XE 17.12.x: Configuring Packet Capture', href: `${CISCO}/td/docs/switches/lan/catalyst9300/software/release/17-12/configuration_guide/nmgmt/b_1712_nmgmt_9300_cg/configuring_packet_capture.html` },
		{ name: 'Cisco: Nexus 9000 Cloud Scale ASIC NX-OS SPAN-to-CPU Procedure', href: `${CISCO}/support/docs/switches/nexus-9000-series-switches/215329-nexus-9000-cloud-scale-asic-nx-os-span-t.html`, use: 'ethanalyzer and the monitor session' },
		{ name: 'Nexus 9000 10.6(x): Switched Port Analyzer', href: `${CISCO}/td/docs/switches/datacenter/nexus9000/sw/106x/config-guides/sys-mgmt/cisco-nexus-9000-series-nx-os-system-management-configuration-guide-release-106x/m-configuring-span-10x.html` },
		{ name: 'pcap-filter(7)', href: 'https://www.tcpdump.org/manpages/pcap-filter.7.html', use: 'tcpdump' },
		{ name: 'wireshark-filter(4)', href: 'https://www.wireshark.org/docs/man-pages/wireshark-filter.html' },
	],
	'/tools/packet/': [
		rfc(791, 'IPv4'),
		rfc(8200, 'IPv6'),
		rfc(9293, 'TCP'),
		rfc(792, 'ICMP'),
		rfc(4443, 'ICMPv6'),
		rfc(4861, 'Neighbor Discovery for IPv6'),
		rfc(826, 'ARP'),
		rfc(2131, 'DHCP'),
		rfc(1035, 'DNS'),
		rfc(7348, 'VXLAN'),
		{ name: 'wireshark-filter(4)', href: 'https://www.wireshark.org/docs/man-pages/wireshark-filter.html', use: 'the display filter' },
	],
	'/tools/time/': [],
	'/tools/markdown-table/': [
		{ name: 'NetBox: Markdown', href: 'https://netboxlabs.com/docs/netbox/reference/markdown/' },
		{ name: 'NetBox source: render_markdown', href: 'https://github.com/netbox-community/netbox/blob/main/netbox/utilities/templatetags/builtins/filters.py', use: 'the library, its extensions and the tags NetBox keeps' },
		{ name: 'Python-Markdown: tables', href: 'https://python-markdown.github.io/extensions/tables/' },
		{ name: 'Python-Markdown source', href: 'https://github.com/Python-Markdown/markdown', use: 'the rules of the preview, under its BSD license' },
		{ name: 'GitHub Flavored Markdown Spec', href: 'https://github.github.com/gfm/', use: 'where GitHub reads a line in another way' },
	],
};
