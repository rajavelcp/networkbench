// Examples for the automation playground: a template, its variables, and whether to render one
// file per device. They use made-up names and documentation-style private addresses.

export interface Example {
	id: string;
	title: string;
	template: string;
	variables: string;
	// The list in the variables to render one file per device from, or null for a single render.
	deviceKey: string | null;
}

export const EXAMPLES: Example[] = [
	{
		id: 'ios-access',
		title: 'Cisco IOS access switches',
		deviceKey: 'devices',
		template: `{# One access switch: VLANs, management and access ports. #}
hostname {{ hostname }}
!
{% for vlan in vlans %}
vlan {{ vlan.id }}
 name {{ vlan.name }}
{% endfor %}
!
interface Vlan{{ mgmt.vlan }}
 description Management
 ip address {{ mgmt.ip | ipaddr('address') }} {{ mgmt.ip | ipaddr('netmask') }}
 no shutdown
!
{# The gateway is the first address in the management subnet. #}
ip default-gateway {{ mgmt.ip | ipaddr(1) | ipaddr('address') }}
!
{% for port in ports %}
interface {{ port.name }}
 description {{ port.description | default('Access port') }}
 switchport mode access
 switchport access vlan {{ port.vlan }}
{% if port.voice_vlan is defined %}
 switchport voice vlan {{ port.voice_vlan }}
{% endif %}
 spanning-tree portfast
 {{ port.enabled | default(true) | ternary('no shutdown', 'shutdown') }}
!
{% endfor %}
end
`,
		variables: `# Shared by every switch.
vlans:
  - { id: 10, name: USERS }
  - { id: 20, name: VOICE }
  - { id: 99, name: MGMT }

# One file is rendered for each device. Its own variables
# are added on top of the shared ones above.
devices:
  - hostname: acc-sw-01
    mgmt: { vlan: 99, ip: 10.10.99.11/24 }
    ports:
      - { name: GigabitEthernet1/0/1, vlan: 10, voice_vlan: 20, description: Reception desk }
      - { name: GigabitEthernet1/0/2, vlan: 10, enabled: no }

  - hostname: acc-sw-02
    mgmt: { vlan: 99, ip: 10.10.99.12/24 }
    ports:
      - { name: GigabitEthernet1/0/1, vlan: 10, voice_vlan: 20 }
`,
	},
	{
		id: 'nxos-leaf',
		title: 'Cisco NX-OS leaf VLANs and SVIs',
		deviceKey: 'devices',
		template: `{# NX-OS leaf: VLANs, SVIs with HSRP, and trunk uplinks to the spines. #}
{# Shared settings with this switch's overrides on top, as group_vars and host_vars combine. #}
{% set s = defaults | combine(overrides | default({}), recursive=true) %}
{# Only VLANs marked "uplink" are carried to the spines. #}
{% set trunk_vlans = vlans | selectattr('uplink') | map(attribute='id') | join(',') %}
hostname {{ hostname }}

feature interface-vlan
feature hsrp

{% for vlan in vlans %}
vlan {{ vlan.id }}
  name {{ vlan.name }}
{% endfor %}

{% for vlan in vlans %}
interface Vlan{{ vlan.id }}
  description {{ vlan.name }}
  no shutdown
  mtu {{ s.mtu }}
  no ip redirects
  ip address {{ vlan.subnet | ipaddr(svi_host) }}
  hsrp version {{ s.hsrp.version }}
  hsrp {{ vlan.id }}
{% if s.hsrp.preempt %}
    preempt
{% endif %}
    priority {{ s.hsrp.priority }}
    ip {{ vlan.subnet | ipaddr(1) | ipaddr('address') }}

{% endfor %}
{% for port in uplinks %}
interface {{ port }}
  description Uplink to spine
  switchport
  switchport mode trunk
  switchport trunk allowed vlan {{ trunk_vlans }}
  mtu {{ s.mtu }}
  no shutdown

{% endfor %}
`,
		variables: `# Settings every leaf shares, like an Ansible group_vars file.
defaults:
  mtu: 9216
  hsrp:
    version: 2
    priority: 100
    preempt: yes

vlans:
  - { id: 10, name: APP, subnet: 10.20.10.0/24, uplink: yes }
  - { id: 20, name: DB, subnet: 10.20.20.0/24, uplink: yes }
  - { id: 30, name: BACKUP, subnet: 10.20.30.0/24, uplink: no }

devices:
  - hostname: dc1-leaf-01
    svi_host: 2        # this switch's address in each subnet
    uplinks: [Ethernet1/49, Ethernet1/50]
    # Only what differs from the defaults, like host_vars.
    overrides:
      hsrp: { priority: 110 }

  - hostname: dc1-leaf-02
    svi_host: 3
    uplinks: [Ethernet1/49, Ethernet1/50]
`,
	},
	{
		id: 'ios-bgp',
		title: 'Cisco IOS BGP edge routers',
		deviceKey: 'devices',
		template: `{# Edge router: eBGP to transit providers, iBGP to the other edge router. #}
{# A macro for what every neighbor needs. "{%-" drops the newline before endmacro. #}
{% macro neighbor(peer, remote_as) %}
 neighbor {{ peer.ip }} remote-as {{ remote_as }}
 neighbor {{ peer.ip }} description {{ peer.description }}
{%- endmacro %}
{# Adjacent and overlapping networks are joined into the fewest prefixes. #}
{% set announce = networks | cidr_merge %}
hostname {{ hostname }}
!
router bgp {{ local_as }}
 bgp router-id {{ router_id | mandatory('Every edge router needs a router_id.') }}
 bgp log-neighbor-changes
 no bgp default ipv4-unicast
{% for peer in ibgp_peers %}
{{ neighbor(peer, local_as) }}
 neighbor {{ peer.ip }} update-source Loopback0
{% endfor %}
{% for peer in ebgp_peers %}
{{ neighbor(peer, peer.remote_as) }}
{% endfor %}
 !
 address-family ipv4
{% for prefix in announce %}
  network {{ prefix | ipaddr('network') }} mask {{ prefix | ipaddr('netmask') }}
{% endfor %}
{% for peer in ibgp_peers %}
  neighbor {{ peer.ip }} activate
  neighbor {{ peer.ip }} next-hop-self
{% endfor %}
{% for peer in ebgp_peers %}
  neighbor {{ peer.ip }} activate
  neighbor {{ peer.ip }} prefix-list ANNOUNCE out
  neighbor {{ peer.ip }} maximum-prefix {{ peer.max_prefixes | default(1100000) }} 90 restart 30
{% endfor %}
 exit-address-family
!
{% for prefix in announce %}
ip prefix-list ANNOUNCE seq {{ loop.index * 10 }} permit {{ prefix }}
{% endfor %}
!
{# Null routes keep the announced networks in the routing table, so BGP advertises them. #}
{% for prefix in announce %}
ip route {{ prefix | ipaddr('network') }} {{ prefix | ipaddr('netmask') }} Null0 name BGP-ANNOUNCE
{% endfor %}
end
`,
		variables: `# Our AS and the address space we announce. The two /25s are
# joined into one /24 by cidr_merge in the template.
local_as: 64512
networks:
  - 198.51.100.0/25
  - 198.51.100.128/25
  - 203.0.113.0/24

devices:
  - hostname: edge-rtr-01
    router_id: 10.255.0.1
    ibgp_peers:
      - { ip: 10.255.0.2, description: edge-rtr-02 }
    ebgp_peers:
      - { ip: 192.0.2.1, remote_as: 64496, description: Transit A }

  - hostname: edge-rtr-02
    router_id: 10.255.0.2
    ibgp_peers:
      - { ip: 10.255.0.1, description: edge-rtr-01 }
    ebgp_peers:
      - { ip: 192.0.2.5, remote_as: 64497, description: Transit B, max_prefixes: 1200000 }
`,
	},
];
