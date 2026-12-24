# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Network engineers and architects are the core users. They paste real Cisco IOS-XE or NX-OS
configs and show output, and want a proven answer before they touch production: in a change
window, a design review or a config cleanup. Network automation engineers rely on the faithful
Ansible and Jinja behavior and on the playbook output.

The same weight goes to a broader group doing everyday network work: students learning
addressing and routing, NOC and operations staff, and anyone running a quick IP, DNS, WHOIS,
MAC or certificate lookup. A tool must serve the expert without shutting out the learner.

## Product Purpose

networkbench.net is growing, step by step, into a Network Engineering Workbench: tools that answer
network questions with output that is deterministic, tested and never guessed. Success is an
engineer trusting the result enough to act on it, and, later, people who do not know Rajavel
using and recommending the tools.

## Positioning

"A workbench for network engineers" (the headline since 2026-12-14; it says what the site is,
so it cannot become untrue). The promise is in the lead and on every tool page: the calculators
work from the arithmetic, the lookups from the registries and resolvers they ask, the config
tools from Cisco's own documents, each tool names its sources on its page, and where an answer
cannot be proven, the tool says so (the headline had been that promise: "Network tools that
never guess" until 2026-12-13, then "Network tools that name their sources"). Each tool does what a generic calculator site or a chat
answer cannot: a real engineering workflow, behavior faithful to Ansible or the vendor's own
documentation, proven findings (a line that is not fully understood is "not analyzed", with the
reason), structured multi-device output, live data or validation. Tests pin every sample and
cross-check findings against brute-force evaluation. Fewer, excellent tools are preferred over
many generic ones.

## Operating Context

- Visitors paste running-configs, show output, email headers and certificates. Pasted material
  stays in the browser and out of the address bar; short typed queries may be kept in the URL.
- Most tools run entirely in the browser (heavy analysis in Web Workers). Lookup tools send only
  the visitor's query to named outside services, and each page's Content-Security-Policy
  allows only those hosts.
- Output is often copied straight into a device CLI, an Ansible playbook, tcpdump or Wireshark,
  so exactness matters more than brevity.
- Groups: Routing and security, Configuration and automation, Network design, Subnets and
  prefixes, Addresses and ASNs, Domains and email, Operations. The full list is in `src/data/tools.ts`.

## Capabilities and Constraints

- Astro static site on Cloudflare Workers, plus a DNS relay at `/api/dns`. Pushes to `main`
  deploy.
- Platforms modelled: Cisco IOS-XE and NX-OS. Cisco ASA is out of scope; Juniper is not planned.
  Where vendor documentation is silent, the tools say "not modelled" rather than guess.
- IPv6 alongside IPv4 in every tool wherever possible, from the first milestone.
- No third-party scripts, analytics, ratings or reviews. No blog, Projects page or CV.
- Navigation is Tools, About and Contact; the footer holds only Contact and Privacy.
- The site is publicly reachable but not announced. After launch, renamed URLs need redirects.
- The detailed rules and their reasons live in `AGENTS.md`; how each tool works is in
  `ARCHITECTURE.md`.

## Brand Commitments

- Name: Network Bench, at networkbench.net (since 2026-12-07). The logo is "networkbench#", a
  privileged-mode prompt, and a block cursor in mono (the favicon: "nb" and the block). Built by Rajavel Pachamuthu, network architect, credited as the author; rajavel.me
  is his personal site (background, certifications, contact) and holds the CV detail.
- Headline: "A workbench for network engineers."
- Voice: plain and first person, in Rajavel's voice; no contractions in prose; US spelling;
  "Infrastructure as Code" capitalized; sentence-case tool titles. Avoid wording that sounds
  templated or AI-written.
- The site must never look like "another tools website" that anyone can generate with AI.

## Evidence on Hand

- The tools' own output: every featured sample and example is produced by the tool's engine and
  pinned by tests (`tests/featured.test.ts`, `tests/home.test.ts` and the per-tool tests).
- No outside users, testimonials, usage numbers, customers or press yet. Do not imply any.
  Never add made-up ratings or reviews.

## Product Principles

1. Never report a finding that is not proven; say what is not understood and why.
2. Follow the vendor and Ansible exactly, not what is convenient to implement.
3. Show the tool's real output, never output it does not print.
4. Keep the visitor's data private by default, and say plainly where anything goes.
5. Each tool has to earn its place: a workflow a generic site or a chat answer cannot match.

## Accessibility & Inclusion

WCAG 2.2 AA is the required floor. Already enforced: text contrast of at least 4.5:1 in both
light and dark themes (including `--faint`, `--warn` and `--bad` on page, code and badge
backgrounds), marks and stripes at least 3:1, and every link, button and checkbox label at
least 24px tall to tap (2.5.8). Pages are checked at phone width and in both themes.
