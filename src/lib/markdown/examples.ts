// Two made-up comments, as they are kept with a VLAN or a site in NetBox. The second has the faults the tool
// finds, each of which shows wrongly in NetBox until it is fixed.

const SIMPLE = `**Applies to:** every branch office.

| Category | Subnet |
|---|---|
| Small / Medium | \`10.20.5.0/24\`, \`2001:db8:20:5::/64\` |

| Category | Addresses | Use |
|---|---|---|
| Small / Medium | \`10.20.5.1\` | Default gateway (VRRP) |
| Small / Medium | \`10.20.5.2\` | Layer 3 switch 1 |
| Small / Medium | \`10.20.5.3\` | Layer 3 switch 2 |
| Small / Medium | \`10.20.5.21 - 10.20.5.254\` | DHCP scope |

Large offices use \`10.21.5.0/24\`. This is the template: the real VLAN is the one at the site.
`;

const COMPLEX = `## Uplinks of dist-01
Checked during the last change:
| Port | Neighbor | VLANs | Speed |
|:---|:---|:---|---:|
| Te1/0/1 | core-01 | 10,20,30 | 10G |
| Te1/0/2 | core-02 | 10,20,30 | 10G |
| Te1/0/3 | fw-01 | 99 | 1G | spare |
Ports 4 to 8 are free.

Commands to check them:

| Command | Shows |
|---|---|
| \`show interfaces trunk | include Te1/0\` | Trunks and their VLANs |
| show vlan id <vlan-id> | Ports in one VLAN |

Before a change:
- Tell the service desk
- Save the running configuration
  - on dist-01
  - on both core switches
`;

export const MARKDOWN_SAMPLES = [
	{ id: 'simple', config: SIMPLE },
	{ id: 'complex', config: COMPLEX },
] as const;
