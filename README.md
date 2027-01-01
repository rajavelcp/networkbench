<p align="center">
  <img src="public/favicon.svg" width="112" height="112" alt="Network Bench logo: nb and a green block cursor">
</p>

<h1 align="center">Network Bench</h1>

<p align="center">
  A workbench for network engineers, architects and automation engineers.<br>
  Paste a config or show output and see what the device will do. Each tool names its sources, and when it cannot prove an answer, it says so.
</p>

<p align="center">
  <a href="https://networkbench.net"><img alt="site: networkbench.net" src="https://img.shields.io/badge/site-networkbench.net-22a06b"></a>
  <img alt="analytics: none" src="https://img.shields.io/badge/analytics-none-22a06b">
  <img alt="platforms: IOS-XE | NX-OS" src="https://img.shields.io/badge/platforms-IOS--XE%20%7C%20NX--OS-1f4e79">
  <img alt="IPv4 and IPv6" src="https://img.shields.io/badge/IP-v4%20%7C%20v6-1f4e79">
  <img alt="license: all rights reserved" src="https://img.shields.io/badge/license-all%20rights%20reserved-555">
</p>

<p align="center">
  <a href="https://networkbench.net">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/home-dark.png">
      <img src="docs/home-light.png" width="900" alt="The home page: an access list being analyzed, with arcs joining the lines that never match to the lines that take their traffic, and the analyzer's findings beside the code">
    </picture>
  </a>
</p>

This is the source of [networkbench.net](https://networkbench.net), a static [Astro](https://astro.build)
site served by a small Cloudflare Worker. How the site and each tool work is in
[ARCHITECTURE.md](ARCHITECTURE.md); the rules and decisions for changing it are in
[AGENTS.md](AGENTS.md).

## The tools

A tool that looks something up sends your query to the services named after "Queries". The rest run
only in your browser.

| Tool | What it does |
| :--- | :--- |
| **Routing and security** | |
| [ACL and prefix-list analyzer](https://networkbench.net/tools/acl-analyzer/) | Lines that never match, and a packet tester |
| [QoS policy analyzer](https://networkbench.net/tools/qos/) | Classes that never match, and a packet tester |
| [BGP route policy simulator](https://networkbench.net/tools/route-policy/) | Run a route through a route-map |
| [BGP best-path explainer](https://networkbench.net/tools/bgp-best-path/) | Which path wins, and why each other lost |
| [OSPF path and failure explainer](https://networkbench.net/tools/ospf/) | Shortest paths from any router in an area |
| [Route lookup](https://networkbench.net/tools/route-lookup/) | Which route an address takes, and why |
| **Configuration and automation** | |
| [Config reference audit](https://networkbench.net/tools/config-references/) | Missing, misspelled and unused objects |
| [Config remediation](https://networkbench.net/tools/config-remediation/) | Commands from running to intended config |
| [Link config checker](https://networkbench.net/tools/link-check/) | What does not match between a link’s two ends |
| [Config sanitizer](https://networkbench.net/tools/config-sanitizer/) | Takes secrets and names out before you share |
| [Network automation playground](https://networkbench.net/tools/automation-playground/) | Jinja-style templates, one file per device |
| [Config and text compare](https://networkbench.net/tools/diff/) | Two configs, or show output before and after |
| **Network design** | |
| [MTU and overhead calculator](https://networkbench.net/tools/mtu/) | Tunnel overhead, and the packet size that fits |
| [Throughput calculator](https://networkbench.net/tools/throughput/) | TCP window, loss limits and transfer times |
| **Subnets and prefixes** | |
| [Subnet calculator](https://networkbench.net/tools/subnet/) | IPv4 and IPv6 details, and a visual divider |
| [Prefix calculator](https://networkbench.net/tools/prefixes/) | Summarize, exclude and find overlaps |
| [VLSM planner](https://networkbench.net/tools/vlsm/) | Subnets for a list of sites, with room to grow |
| **Addresses and ASNs** | |
| [What is my IP address](https://networkbench.net/tools/myip/) | Your public IPv4 and IPv6 addresses<br>*Queries ipify, icanhazip, RIPEstat and Cloudflare DNS* |
| [IP WHOIS, ASN and prefix lookup](https://networkbench.net/tools/ip-whois/) | Who announces it, who holds it, RPKI status<br>*Queries RIPEstat and the regional internet registries* |
| [MAC address lookup](https://networkbench.net/tools/mac/) | Vendor, formats and its IPv6 EUI-64 address |
| **Domains and email** | |
| [Domain health check](https://networkbench.net/tools/health/) | DNS, email and certificate checks, graded<br>*Queries Cloudflare or Google DNS, IANA, RDAP and crt.sh* |
| [DNS lookup](https://networkbench.net/tools/dns/) | Any record type, with reverse lookups<br>*Queries Cloudflare or Google DNS* |
| [Domain WHOIS lookup](https://networkbench.net/tools/whois/) | Registrar, dates and name servers<br>*Queries IANA, the domain registry and its registrar* |
| [Certificate decoder](https://networkbench.net/tools/cert-decoder/) | A pasted certificate, chain or CSR, decoded |
| [Email header analyzer](https://networkbench.net/tools/headers/) | Each hop, its delay, and the sender checks |
| **Operations** | |
| [Packet capture builder](https://networkbench.net/tools/capture/) | Capture commands for Cisco and tcpdump |
| [Packet decoder](https://networkbench.net/tools/packet/) | A pcap file or hex dump, header by header |
| [Time zone converter](https://networkbench.net/tools/time/) | Log timestamps and change windows |
| [Markdown table editor](https://networkbench.net/tools/markdown-table/) | Tables as a grid, with NetBox’s preview |

The config tools read Cisco IOS-XE and NX-OS. [What changed](https://networkbench.net/changes/) lists new
tools, notable changes and the wrong answers I have corrected.

<p align="center">
  <a href="https://networkbench.net/tools/packet/?example=vxlan">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/packet-dark.png">
      <img src="docs/packet-light.png" width="640" alt="The packet decoder on a ping inside VXLAN: a bar of the packet's bytes with a row for each header, from Ethernet to the inner ICMP data, and sentences saying what each field means">
    </picture>
  </a>
  <br>
  <em>The packet decoder, on a ping inside a VXLAN tunnel</em>
</p>

## Why the source is public

The site asks engineers to paste running-configs and show output, and to trust what the tools
say about them. I publish the source so that both can be checked rather than taken on my word:
what happens to what you paste, and how a tool reaches its answer.

## How it is built

I built Network Bench with Claude, Anthropic's AI model, which wrote most of the code. The idea
and the direction are mine. I have worked in networking since 2009, and the tools come from
problems I have run into on real networks. I choose what gets built, approve the plans and set the
rules the code has to follow, which are in [AGENTS.md](AGENTS.md).

AI-written code can be wrong. That is why each tool names its sources and why the tests include
worked examples from Cisco's documents and RFCs. Nothing here has been tested on a device, so
check a result before you act on it. If a tool gives a wrong answer, that is mine to fix.

## Checking the privacy claims

- Every tool is listed in [src/data/tools.ts](src/data/tools.ts). A tool that looks something up
  names the services it queries (`lookup`) and the hosts it may reach (`connect`); every other
  tool runs only in your browser.
- Each page carries a Content-Security-Policy built from that list
  ([src/lib/csp.ts](src/lib/csp.ts)), so the browser itself blocks any other host. The build fails
  when a tool page is missing from the list, and [tests/csp.test.ts](tests/csp.test.ts) checks
  that every host a page's script names is allowed.
- The home page, the tools index and `/advisories/` fetch one public file from
  `data.networkbench.net`, a list of recent network vendor CVEs
  ([src/lib/cve-feed.ts](src/lib/cve-feed.ts)). The request carries nothing the visitor typed, and
  their policy allows that host and no other.
- The only server code is the DNS relay in [worker/](worker/), for networks that block
  DNS-over-HTTPS. It keeps no record of queries.
- The contact page is the other exception: it sends your message to Web3Forms, which delivers it.
- There are no analytics or third-party scripts. The [privacy page](https://networkbench.net/privacy/)
  says the same in plain words, with steps to
  [check it yourself](https://networkbench.net/privacy/#check) with the network off.

## Checking the answers

"When an answer cannot be proven, the tool says so" is a rule in the code, not only a headline:

- A line a tool does not fully understand is reported as "not analyzed", with the reason, and is
  never counted as proof of anything else.
- Behavior follows the vendor's own documents (Cisco IOS-XE and NX-OS) and, for the automation
  playground, Ansible and Jinja2. Config remediation also follows Ansible's modules and
  hier_config for users and vty lines. Each tool page links its documents under "Sources", from
  [src/data/sources.ts](src/data/sources.ts). Where they are silent, the tool says it cannot tell.
- Findings are cross-checked in the tests against brute-force evaluation over random inputs
  (the ACL and QoS analyzers, the route policy simulator, the OSPF explainer, the capture builder),
  and every sample on the site is pinned word for word.
- Worked examples from Cisco's documents and RFCs run as tests against the results printed there,
  for the BGP, OSPF, ACL, QoS, config remediation and reference audit tools
  ([tests/published-examples.test.ts](tests/published-examples.test.ts)).
- None of this is a test on a device. The tools are checked against documents.
- Templates in the automation playground are untrusted input: they render in a locked-down Web
  Worker with its own security policy ([src/lib/automation/](src/lib/automation/)).

## Reporting a problem

Issues are welcome, especially a tool giving a wrong answer: say which tool, what you gave it,
what it printed and what the device or the document says instead. Remove passwords, keys and
real addresses first. Every tool page also has a "Report a wrong answer" link, which opens the
contact form. I do not take pull requests; I would rather fix the problem myself from a
clear report.

For a security problem, please do not open an issue; see [SECURITY.md](SECURITY.md).

## Commands

Needs Node.js 22.23.4 or later.

| Command                 | Action                                                          |
| :---------------------- | :-------------------------------------------------------------- |
| `npm install`           | Install dependencies                                            |
| `npm run dev`           | Start the dev server at `localhost:4321`                        |
| `npm run build`         | Build the site to `./dist/`                                     |
| `npm run preview`       | Preview the build locally                                       |
| `npm run check`         | Type-check the Astro and TypeScript files                       |
| `npm test`              | Run the unit tests                                              |
| `npm run test:live`     | Check that the outside services still answer                    |
| `npm run test:cves`     | Check that the vendor CVE list is current                       |
| `npm run icons`         | Render the icons from `public/favicon.svg`                      |
| `npm run update:oui`    | Refresh the MAC vendor list in `public/data/oui.txt`            |
| `npm run update:clouds` | Refresh the cloud lists in `public/data/`                       |

GitHub Actions type-checks, tests and builds every push. Scheduled workflows check the outside
services every week, refresh the cloud lists every day and the MAC vendor list every month. Pushes
to `main` are built and deployed by Cloudflare.

## License

Copyright Rajavel Pachamuthu. All rights reserved. The source is published for review: you may
read it and run it to check the site, but not reuse or redistribute it.
