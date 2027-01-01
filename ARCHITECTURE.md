# Architecture

How networkbench.net is built and how each tool works, in one place, so that nobody has to piece it
together from the code. AGENTS.md holds the rules and the decisions behind them, with their
dates; this file explains how things work and points to AGENTS.md for the reasons. Paths are
from the root of the repository.

Keep this file true: a change to the site that changes anything described here updates this
file in the same commit. `tests/architecture.test.ts` checks that every tool in
`src/data/tools.ts` has a section under "The tools", and nothing more; the rest is kept true by
reading.

## Contents

1. [Overview](#overview)
2. [Hosting and request flow](#hosting-and-request-flow)
3. [Technologies](#technologies)
4. [Repository map](#repository-map)
5. [Shared building blocks](#shared-building-blocks)
6. [Privacy and security model](#privacy-and-security-model)
7. [Outside services](#outside-services)
8. [The tools](#the-tools)
9. [Testing and automation](#testing-and-automation)
10. [Adding a tool](#adding-a-tool)
11. [Runbook](#runbook)

## Overview

networkbench.net is a Network Engineering Workbench: tools for network engineers, architects and
automation engineers, plus a home page, an About page, a contact form, a privacy page and a dated list of changes.

The whole site is a set of static files, built once from this repository. There is no
application server and no database. Every tool does its work in the visitor's browser:

- Tools that only need what the visitor gives them (a config, a subnet, a pcap file) never send
  anything anywhere. Their pages are not even allowed to.
- Lookup tools (DNS, WHOIS, RIPEstat routing data) call the public services directly from the
  browser. The page's security policy lists exactly which hosts it may contact.
- The one piece of server code is `/api/dns`, a small relay for networks that block
  DNS-over-HTTPS.

Heavy analysis (the ACL analyzer, the route policy simulator, the config tools, template
rendering) runs in a Web Worker, a background thread in the browser, so the page stays
responsive and a pasted template cannot reach the page or the network.

## Hosting and request flow

```mermaid
flowchart LR
  dev[Commit pushed to main on GitHub] --> gha[GitHub Check workflow:<br/>type-check, tests, build]
  dev --> cfb[Cloudflare build:<br/>astro build to dist/]
  cfb --> worker[Cloudflare Worker<br/>networkbench]
  visitor[Visitor's browser] -->|networkbench.net| edge[Cloudflare edge:<br/>bot detection, rate limit rule]
  edge --> worker
  worker -->|"/api/dns"| relay[worker/dns.ts] --> doh[Cloudflare or Google<br/>DNS-over-HTTPS]
  worker -->|everything else| assets[Static files from dist/]
  visitor -.->|lookup tools call directly| services[RIPEstat, RDAP registries,<br/>DoH resolvers, crt.sh, ipify]
```

**Source and deploy.** The code is on GitHub. A push to `main` does two independent things:

- GitHub runs the Check workflow (`.github/workflows/check.yml`): type-check, tests and build.
  It reports problems but does not deploy.
- Cloudflare's Git integration builds the site and deploys it to the Worker named
  `networkbench` (`wrangler.jsonc`). A push to `main` is therefore a deploy. A push to any
  other branch is built too and uploaded as a preview with `npx wrangler preview`, which needs
  the (empty) `previews` block in `wrangler.jsonc`; it does not change the live site.

**The Worker.** `worker/index.ts` is a few lines long. Cloudflare serves the static build in
`dist/` itself (the `assets` block in `wrangler.jsonc`), and runs the Worker's code only when a
page asks for something that is not a file there. The only route is `/api/dns`
(`worker/dns.ts`): it takes a name, a record type and a resolver (Cloudflare or Google), checks
them, asks that resolver over DNS-over-HTTPS and returns its JSON answer, cached for the
answer's shortest TTL (between 30 seconds and 5 minutes). Unknown paths get the site's 404 page.
Workers Logs are off, so the relay keeps no record of queries.

**Response headers.** `public/_headers` gives every file HSTS, `nosniff`, `X-Frame-Options:
DENY`, a referrer policy, a permissions policy that turns off camera, microphone, location and
the like, and `Cross-Origin-Opener-Policy`. Files under `/_astro/` have a content hash in their
names and are cached for a year; a missing one is answered through the Worker with `no-store`,
so that a browser does not keep a 404 it got while a deploy was spreading. Web Workers, under
`/_astro/workers/`, get their own strict policy (see [Privacy and security
model](#privacy-and-security-model)). The build adds each page's own Content-Security-Policy to
`dist/_headers` (below).

**security.txt.** `/.well-known/security.txt` (RFC 9116) sends security reports to GitHub's private
vulnerability reporting. `src/pages/.well-known/security.txt.ts` writes it at build time from
`src/lib/security-txt.ts`, with an expiry date 180 days after the build, so every deploy renews it;
the scheduled list updates below deploy often enough on their own. The weekly live check fails when
fewer than 90 days are left.

`public/_redirects` would hold redirects for renamed URLs; none are needed before the site is
announced.

**What Cloudflare adds at the edge.** These run on Cloudflare's side and appear only on the
live site, never in a local build:

- JavaScript Detections (bot detection) inject a small inline script and set the
  `cf_clearance` cookie.
- A rate-limit rule, "DNS relay", blocks an address that sends `/api/dns` more than 100
  requests in 10 seconds, for 10 seconds.
- Web Analytics is off: its beacon broke the pages' security policy.

**Domain and mail.** The domain's DNS is on Cloudflare, signed with DNSSEC, with a
CAA record. The domain takes no mail: a null MX, `v=spf1 -all` and DMARC `p=reject`. The contact form does not use the domain's mail:
it posts to Web3Forms, which emails the message on.

## Technologies

| What | Used for |
| :--- | :------- |
| [Astro](https://astro.build) | Builds the pages into static HTML at build time. Each page is an `.astro` file: HTML with a front matter block that runs at build time, and a `<script>` that runs in the browser. |
| TypeScript | All code, in the pages' scripts, `src/lib/`, `src/ui/` and the Worker. `npm run check` type-checks it. |
| No UI framework | Pages build their results with small DOM helpers (`src/lib/dom.ts`), not React or similar. Less to download, nothing to keep up to date. |
| Web Workers | Background threads for heavy analysis and for running untrusted templates. |
| Cloudflare Workers | Hosting, and the `/api/dns` relay. |
| [Vitest](https://vitest.dev) | Unit tests in `tests/`. |
| CodeMirror 6 | The code editors in the automation playground. |
| Nunjucks | The template engine under the automation playground, made to behave like Jinja2 and Ansible. |
| js-yaml | Reading YAML variables (as PyYAML would) and writing Ansible playbooks. |
| satori and resvg | Drawing each tool's preview image (`/og/<tool>.png`) at build time. |
| IBM Plex Sans and Mono | The site's fonts, downloaded at build time by Astro's font support and served from the site itself. Every page preloads the upright sans and the mono (`BaseHead.astro`); the italic is fetched only by a page that shows it. The preview images use the `@fontsource` copies. |
| `@astrojs/sitemap` | `sitemap-index.xml` for search engines; leaves out `/contact/sent/`, which also has `noindex` (the `noindex` prop of `Base.astro`). |

There are no third-party scripts, no analytics and no cookies of the site's own. Two things are
kept in the browser's `localStorage`: the light or dark theme choice, and, if the visitor asks,
the automation playground's work and the time zone converter's sites.

## Repository map

```text
.github/workflows/  Check (every push), Check outside hosts (weekly), Check vendor CVEs (hourly), Update MAC vendor list (monthly),
                    Update cloud ranges (daily)
public/             Served as they are: _headers, robots.txt, icons, data/ (MAC vendors, cloud ranges)
scripts/            update-oui.mjs, which rebuilds public/data/oui.txt from the IEEE lists; update-cloud-ranges.mjs,
                    which rebuilds the cloud lists beside it; icons.mjs
                    (`npm run icons`), which renders the favicon.ico and PNG icons from favicon.svg
src/components/     Page parts: header, footer, theme toggle, tool icons, the "where it runs" label,
                    the blocked-request notice, the config input box, the platform field
src/data/           tools.ts (the list of tools: the heart of the site), featured.ts (the eight tools
                    the home page lists with their output, and their examples), ports.ts, profile.ts, and sample files
src/integrations/   csp-headers.ts: after the build, writes each page's policy into dist/_headers
src/layouts/        Base.astro (every page) and Tool.astro (every tool page)
src/lib/            The logic behind the tools; one file or folder per tool, plus shared helpers
src/pages/          One file per page: index, about, advisories, changes, contact/, privacy, 404, og/ (preview images), .well-known/ (security.txt),
                    tools/ (the tools index and one page per tool)
src/ui/             What the larger pages draw with the results of src/lib/: a folder per tool, and the
                    parts two tools share (packet-test.ts, reference.ts)
src/styles/         global.css (the whole site, light and dark colors) and tools.css (tool pages)
tests/              Unit tests for src/lib/ and the site-wide rules
worker/             The Cloudflare Worker: index.ts, and dns.ts for /api/dns
astro.config.mjs    Site URL, sitemap, the policy headers, fonts, where Web Workers are written, and
                    compressHTML off (see AGENTS.md, Hosting)
wrangler.jsonc      The Worker's name, the static files, logging (off) and branch previews
AGENTS.md           Rules and decisions for whoever changes the site
```

A tool's page (`src/pages/tools/<name>.astro`) holds its form, its explanatory text and a
script that reads the input, calls the logic and draws the result. The logic itself, the part
worth testing, is in `src/lib/`, so the tests can run it without a browser. On a large page the
drawing is in `src/ui/<tool>/`, a file for each part of the result (the home page's in
`src/ui/home/`): the page keeps its state, its events and the order things run in, and passes each
part what it needs. Nothing in `src/lib/` imports from `src/ui/`.

## Shared building blocks

### The tool list: `src/data/tools.ts`

Every tool has one entry here, in its group, in the order of the tools index. An entry holds the
tool's address, title, icon, description (`text`), the short line for the index (`short`),
search keywords, and, for a tool that queries outside services, `lookup` (their names) and
`connect` (the hosts it may reach). The two DNS tools also have `relay: true`, so the label under
their title says their DNS queries may go through this site's relay. From this one list the site
builds:

- the home page's list of tools (`src/pages/index.astro`): first a line naming the everyday
  tools, linked, then the eight in `src/data/featured.ts`
  under their group's name, each name linking to the tool, with what each does, a few rows of
  what it prints for its example (`home` in `featured.ts`, pinned by `tests/featured.test.ts`), a
  the rows linking to that example, and what it follows, then one line linking to the tools index for the rest. The home page also runs the ACL analyzer live, in its Web Worker, on `HOME_ACL`
  (`src/lib/acl/examples.ts`, pinned by `tests/home.test.ts`), and draws an arc from each line
  that never matches to the lines that take its traffic. The analyzer's sentence about each line
  (`explain`, with `FINDING_WORD`, `NO_LIST`, `findingStatus` and `oneAtATime` from `src/lib/acl/words.ts`) sits
  beside the code on a wide screen, as near its line as the sentences around it allow (`stack` in
  `src/lib/stack.ts`, which lets a crowded run share the rows around its lines), with a hairline
  leader to it, and in a list under the code on a narrower one. After an edit that makes a line
  match which never did, the comment line above the code and the status say so (`nowMatching`
  and `nowMatch` in `words.ts`). A line written without a
  sequence number gets the router's number drawn after it as a comment ("! seq 20", an overlay,
  never part of the text), and the comment line above the code says what state the box is in
  (`REMARK` and `boxState` in `words.ts`). The list goes under the code past ten findings (past three on a phone),
  or when a sentence would sit more than two rows below its line (with many findings,
  lines with the same sentence share one item, and the arcs become one bracket per line that
  takes traffic). Each finding word links to the analyzer's reference (`#findings`; the analyzer
  page opens the fold a hash points into); a result with no line (no finding, said in green, no
  list, or an error) goes in the key's place, under the code beside the arcs (on a narrow screen
  after the sentences, through CSS order). It
  draws prefix-lists as well as ACLs, and takes a dropped text file (`onDrop`), read in the page. A pasted list (`startsList` in
  `words.ts`) replaces the sample wherever the caret is, through the browser's undo; a pasted line
  joins it. An empty box says nothing. A screen reader hears one status sentence, a second after
  the findings settle. The link always says it opens a longer sample. Once the box is edited, "Restore the
  sample" and "Clear" replace the text through the browser's undo; "Undo clear" brings the
  visitor's cleared text back until the next edit, from the page's memory (whether a line's
  sequence number was written is `seqWritten` in `words.ts`, tested in `tests/home.test.ts`);
- the tools index (`src/pages/tools/index.astro`): groups, search, and the "queries" line on
  the tools that look things up (the rest run in the browser, said once above the list, under the category filters);
- the list of a tool's own group at the bottom of its page;
- each tool page's security policy (`toolCsp`), from `connect`;
- the structured data for search engines (`src/lib/structured.ts`);
- each tool's preview image for shared links (`src/lib/og.ts`);
- the list of lookup tools on the privacy page.

### Layouts

- `src/layouts/Base.astro` is every page: head (title, description, preview image, security
  policy, structured data), header, main content, footer. A page that passes no security
  policy gets the strictest one, which allows contact with this site only.
- `src/layouts/Tool.astro` wraps Base for a tool page. It looks the page up in `tools.ts` and
  **fails the build** if the page is not listed there, or if `lookup` and `connect` do not go
  together, or if the tool has no `source`. It adds the "Tools" breadcrumb, the title, the
  "where it runs" label (`ToolWhere.astro`) with the tool's sources after it in the same line
  (`source` in `tools.ts`, which the home page, About and the tools index promise on every tool
  page; with `sourceRef` it links to the page's own section on them, and a small script opens the
  closed reference that holds it), the blocked-request notice for lookup tools
  (`BlockedNotice.astro`), the "Sources" list with links to the exact documents
  (`src/data/sources.ts`, one entry per tool, or the build fails) with "Report a wrong answer" under
  it, the line on the next tool (`src/data/next.ts`), and the list of the tool's group. `tabTitle` gives the tab and search results
  a longer title than the heading (the config tools' start with "Cisco").

### Web Workers: `src/lib/worker-client.ts`

The ACL analyzer, the route policy simulator, the config reference audit, config remediation
and the automation playground each run their engine in a Web Worker
(`src/lib/<tool>/*.worker.ts`). The page side, `LatestWorker`, sends a job and waits for the
answer. While a job runs, only the newest request waits behind it, so fast typing never builds a
queue. A job that runs past its time limit is stopped by ending the worker, and a fresh worker
starts for the next request. In the worker, `serve()` answers each message.

The build writes workers to `/_astro/workers/` (`astro.config.mjs`), where `public/_headers`
gives them a policy that allows no network access at all.

### Talking to outside services: `src/lib/service.ts`

`fetchJson` and `fetchText` wrap `fetch` with a timeout that covers reading the answer, and turn
a failure into a `ServiceError` of one kind: no answer in time, no connection, an HTTP error, or
an answer that cannot be read. `describeFailure` turns it into a sentence for the visitor. Only
an HTTP 5xx says the service itself has a problem; "no connection" may be the visitor's network
or an extension blocking it. The pages show the failure where the data is missing, with a "Try
again" button (`retryButton` in `src/lib/dom.ts`). RDAP lookups (`rdap()` and `bootstrap()` in
`src/lib/rdap.ts`) use it too: a registry's failure is named after its server's host, a
failure to load IANA's list of servers after IANA, and a 404 means "no such record".

### Page helpers

- `src/lib/dom.ts`: `make` (create an element), `makeButton`, `link` and `outsideLink`, `checkbox`,
  `table`, `facts`, `stat`, `filterChips`, `chipSwitch` (one choice of a few), `wireTabs`,
  `onSubmit` and `busyButton` (a lookup form), `replaceText` (a box's text, so undo works),
  `copyButton`, `copier` and `iconCopier` (a Copy beside one value, in words or as a drawn icon), `download`, `retryButton`, file pickers and drop zones (`onPick`, `onDrop`), and
  `params`/`setParams` for the address bar.
- `src/lib/svg.ts`: `svg` (create an SVG element) and `lineIcon`. `src/lib/debounce.ts`: run once
  typing pauses. `src/lib/form-state.ts`: a form's fields to and from the address bar.
- `src/ui/packet-test.ts`: the form for a packet to test and the packets handed over by the
  decoder, shared by the ACL and QoS analyzers. `src/ui/reference.ts`: links into a page's
  reference that open the fold they lead to.
- `src/components/ConfigInput.astro` with `src/lib/config-box.ts`: the configuration box of the
  config tools, with example buttons, Open a file, Clear, Undo, drag and drop, and `?example=` links.
  Its `label` prop names the box ("Output" in the BGP best-path explainer), and `platform={false}`
  leaves out the Platform field (the OSPF explainer). Pasted text never goes into the address bar.
- `src/components/Outcome.astro` with `src/lib/outcome.ts`: the line under a large input box that says
  what the tool found, with "See the result" (or another link or none, `say`). It is also what a screen reader hears, in place of the
  whole result; the small tools have a hidden status line (`statusLine`) for that. After an example or
  a file the page scrolls to the result; after typing it stays where it is.
- `src/lib/keep-text.ts`: "Undo clear" and "Back to your text" beside Clear, for the visitor's own text
  that Clear, an example or a file replaced. It is kept in the page's memory until the next edit, and
  never stored. `leaveGuard` there has the browser ask before a reload loses a long text.
- `src/components/PlatformField.astro` with `src/lib/platform.ts`: the IOS-XE, NX-OS or Detect
  choice. `readPlatform` is the only place a configuration's platform is detected, for every config
  tool: it counts the kinds of lines only one platform has, then, where those do not decide, the
  faint signs, and says when nothing does (`sure: false`). The hint then says so, and config
  remediation asks instead of giving commands. Tests: `tests/platform.test.ts`.
- `src/lib/config-share.ts`: "Open this configuration in" under the box of the ACL analyzer, the QoS
  analyzer, the route policy simulator, the reference audit and config remediation (its running
  side). It offers the tools that have something to read in the text. The other tool opens in a new
  tab, asks the tab that opened it (`window.opener`) for the text, and gets it once by
  `postMessage`; both ends check the origin and the window. Nothing is stored, and nothing goes in
  the address bar. `configBox()` does both ends for a page that passes `tool`. It needs the pages'
  `Cross-Origin-Opener-Policy` to stay `same-origin` and the link not to use `noopener`.
  Tests: `tests/config-share.test.ts`; the hand-over itself is checked in a browser.
- `src/lib/vendor.ts`: names a pasted configuration that is another platform's (Junos, IOS-XR, ASA,
  Arista EOS and others), from lines IOS-XE and NX-OS never have. With the Platform field on
  Detect, the ACL analyzer, the QoS analyzer, the route policy simulator, the reference audit and
  config remediation then refuse the paste and name the line, instead of reading it as IOS-XE.
  Choosing a platform skips the check. A paste with none of those lines is still read as Cisco's.
  Tests: `tests/vendor.test.ts`, which also holds that no sample is refused.
- "Copy findings" in the ACL analyzer, the QoS analyzer, the route policy simulator, the reference
  audit, the BGP best-path explainer and the OSPF explainer copies the findings as text, a line each:
  `findingsText` in each tool's `words.ts` or `view.ts`. Tests: `tests/findings-text.test.ts` and the QoS tests.
- `src/lib/format.ts`: plurals, lists and durations in words. `src/lib/findings.ts`: the
  badges for findings. `src/lib/zip.ts`: a small ZIP writer for downloading several files.
- `src/styles/global.css` defines the colors as variables, with light and dark values;
  `tools.css` holds the shared tool styles (`.reference`, `.breakout` and others).

### Search engines and shared links

- `src/lib/structured.ts` writes schema.org data: the site and its author on the home page, the
  list of tools on `/tools/`, and a WebApplication with a breadcrumb on each tool page.
- `src/lib/og.ts` with `src/pages/og/[tool].png.ts` draws a 1200×630 preview image per tool at
  build time: the logo as the header draws it, the group as a config comment, title, description,
  where it runs, the domain. Other pages share one card,
  `/og.png` (`siteCard`, `src/pages/og.png.ts`). The names come from `SITE_NAME`, `SITE_DOMAIN`
  and `AUTHOR` in `src/consts.ts`.

### The tools index

`src/pages/tools/index.astro` is the directory: under the search, "All tools" lists every tool
from `tools.ts` by group (group names written as config comments), in two columns, each row
linking to the tool, with its `short` line and, in mono after "takes", what it takes (`takes`).
The eight tools in `src/data/featured.ts` (the ones the home page shows with their output) add
one line after "prints": the row of their pinned sample named by `listed`, linking to its example. The category
filters sit right above the list (each group's short `label`, its full name for screen readers), with
the note on which tools query under them (hidden during a search or category); while either is
on, the label reads "Matching tools" and each row shows its full description. The search folds case, keeps a word written
with hyphens, dots or underscores both joined and in its parts, and cuts each typed word to its
stem (`src/lib/tool-search.ts`, tests in `tests/tool-search.test.ts`). Each typed word must start
a word of the tool's text, never sit inside one, so "nxos", "vlans" and "subnetting" find what
they mean and "ssl" does not find "access-list"; a search naming another vendor says the
configuration tools follow Cisco IOS-XE and NX-OS, above the matches or in place of them. While
a search is typed the matches are one list, best first (`score` over `searchFields`: the title,
then the short line and what it takes, the description, the keywords and group, and last the
services queried), each naming its group, and the category chips count their matches (a chip
with none is dashed and faint); the first (the one Enter opens, in a new tab with Ctrl, Cmd or
Shift) is marked, and the status line names it. Enter does nothing until a word is typed, the
down arrow goes from the search to the list and up and down move along it, and a search with no
match offers to clear it, and names the tool it was a slip of the keys from, if there is one
(`nearest`: one letter off in a word of 4 or 5, two in a longer one). The ACL analyzer's printed line carries its finding's word.

## Privacy and security model

The promise each tool makes is in its label under the title: "Runs in your browser", or "Sends
only your query to" followed by the services it contacts. The tools index marks only the second
kind, and says once above the list that the rest run in the browser. The browser enforces that promise through the page's
Content-Security-Policy, built by `src/lib/csp.ts` and set as a `<meta>` tag in the page head.
After the build, `src/integrations/csp-headers.ts` copies each page's policy from that tag into
`dist/_headers` (`src/lib/csp-headers.ts`), so Cloudflare also sends it as a response header,
with `frame-ancestors 'none'` added (browsers ignore that in a `<meta>` tag). There is one rule
per page at its exact path: Cloudflare merges every rule that matches a path, and two policies
would both be enforced, so `public/_headers` may set a policy only under `/_astro/`. The build
fails for a page without a policy, for an HTML file other than `404.html` that is not a
folder's `index.html` (it would get no rule), and past Cloudflare's limits (100 rules, 2,000 characters a
line). The 404 page, served at unknown addresses, has only its `<meta>` tag, as does
`astro dev`. Under `astro dev` only, `BaseHead.astro` adds `http://localhost:8400` to
`script-src` and `connect-src`, for the helper of a design tool's live mode (set up
in `.impeccable/live/config.json`); a build never carries it. `BaseHead.astro` also has an
inline script that, on iOS only, adds `maximum-scale=1` to the viewport, so a focused code box
under 16px does not zoom the page (iOS still allows pinch zoom).

- **Every page** may load scripts, styles, images and fonts only from this site, so nothing
  loaded from elsewhere can carry data out. Forms may be sent nowhere.
- **A tool without `connect`** may contact this site only. That covers every local tool, and
  every other page not named below: a new page gets this policy without doing anything.
- **A lookup tool** may also contact the hosts in its `connect` list, and nothing else, not even
  the target of a redirect. Domain WHOIS and the domain health check allow any `https:` host,
  because a domain's registry can be any of hundreds of servers in IANA's list, and they then
  ask the registrar's RDAP server the registry names. A fixed list would not fit: IANA's 379
  hosts alone come to about 9,100 characters, and Cloudflare reads 2,000 a line of `_headers`.
- **The contact page** may also send to Web3Forms (`CONTACT_CSP`). Like a tool's label, a line
  under its button says the message goes through Web3Forms, linking to `/privacy/#contact-form`.
  Its checks, counter and failure wording are in `src/lib/contact.ts` (tests in
  `tests/contact.test.ts`): the page checks the fields itself (the browser's checks stay without
  JavaScript), counts characters from 4,000 of 5,000 and says when a paste was cut, and a failed
  send names Web3Forms' own reason or what the browser saw (`describeFailure`), keeping the
  message in the form.
- **The home page, the tools index and `/advisories/`** may also fetch the public file of vendor
  CVEs from `data.networkbench.net` (`CVE_FEED_CSP`), described in the next section.
- **Web Workers** get `default-src 'none'`: they can load and contact nothing. The automation
  playground's worker also allows `unsafe-eval`, because Nunjucks compiles templates into
  functions; the worker locks down its own globals as well (`src/lib/automation/lockdown.ts`).

If a service moves and a request is blocked, `BlockedNotice.astro` names the blocked host and
asks the visitor to report it; its link opens the contact form with the page and the hosts
(`?tool=&blocked=&redirect=`), which `blockedMessage()` turns into the message's first line (only
a listed tool and real host names) before the page clears the address bar. When more than one
service redirects at once, the notice suggests a browser extension or the network (a VPN's
filter, a captive portal) before a move, as the services rarely move together. Only an enforced
policy's violations count: a report-only policy, such as one Cloudflare may add, blocks nothing. The weekly host check (see
[Testing and automation](#testing-and-automation)) is meant to catch that first.

Other rules that follow from the promise:

- Pasted configurations, certificates and headers never go into the address bar, so they are not
  kept in history or sent in a shared link. Short typed values (an address, a prefix) do, so a
  result can be linked.
- IP WHOIS and What is my IP query on page load, for the visitor's own address; the privacy page
  names them.
- `script-src` keeps `'unsafe-inline'`, because Cloudflare's bot detection injects an inline
  script whose content changes on every request (AGENTS.md has the history).

`src/pages/privacy.astro` says all of this in plain words. Its lists of lookup tools and of local
tools come from `tools.ts`; the rest is written by hand, and is checked by reading before every commit (the
privacy check in AGENTS.md).

## Network vendor advisories

`https://data.networkbench.net/cve/latest.json` is a public file of at most ten recent CVEs from
network vendors, newest first: those in CISA's KEV catalog or with CVSS 9.0 or higher. Rajavel's
Lantern app writes it to an R2 bucket every 15 minutes. `generated_at` is how far Lantern has read
NVD (since 2026-12-26; before, when the file was written, so an old list could pass for a current
one): a quiet week moves it, an NVD outage does not. The same content is in `cve/latest.txt`. This repository only reads it. The bucket's CORS rules let only networkbench.net read it,
so a local or preview build shows the plain link and the list's failure message.

- `src/lib/cve-feed.ts` fetches the file and checks every field (tests in `tests/cve-feed.test.ts`):
  version 1 only, unknown fields ignored, links only over https (a bad `url` falls back to
  `nvd_url`), entries it cannot use left out and counted. `stale` is a `generated_at` more than six
  hours off.
- `src/components/AdvisoryLine.astro` is the line under the intro of the home page and under
  the list of the tools index. It is built as a plain link to the list, and the script swaps in the newest CVE after the
  page has loaded. A file that fails, is empty or is stale leaves the plain link, as does a first
  entry that cannot be used: the second is not the newest. The line's height is kept from the start
  (one row, two on a phone, more on the narrowest and with large text), so nothing below it moves.
- `src/pages/advisories.astro` lists every entry, with the sources, NVD's notice and the note that
  the list is not complete in the page itself. A stale file is listed under "Not updated since".
- The "Check vendor CVEs" workflow fails when the list is stale or unreadable.

## Outside services

Every service any page contacts. All calls go from the visitor's browser, except the DNS relay.

| Service | Hosts | Used by | What is sent | Notes |
| :------ | :---- | :------ | :----------- | :---- |
| RIPEstat | `stat.ripe.net` | IP WHOIS, What is my IP | The address, prefix or AS asked about; for IP WHOIS also the AS numbers of neighbours and graph nodes, to fetch their names and countries | Calls used: `whats-my-ip`, `prefix-overview`, `rpki-validation`, `as-overview`, `announced-prefixes`, `asn-neighbours`, `rir-stats-country`, `bgp-state`, `network-info`, `maxmind-geo-lite`. Every call carries `sourceapp=rajavel-dev`. A call that times out is tried once more, as RIPEstat is now and then slow on data it has not cached. |
| Regional registries (RDAP) | `rdap.arin.net`, `rdap.db.ripe.net`, `rdap.apnic.net` and `*.rdap.apnic.net`, `rdap.lacnic.net`, `rdap.registro.br`, `rdap.afrinic.net` | IP WHOIS | The address, prefix or AS number | The registries redirect some queries to each other or to national registries (JPNIC, KRNIC, registro.br, and others), so all of these hosts are allowed. |
| IANA | `data.iana.org` | IP WHOIS, Domain WHOIS, Domain health check | Nothing but the request | The RDAP bootstrap lists: which server holds which addresses, AS numbers and TLDs. |
| Domain registries (RDAP) | Any `https:` host | Domain WHOIS, Domain health check | The domain name | The server comes from IANA's list, or from `UNLISTED_DOMAIN_RDAP` in `src/lib/rdap.ts` for registries that run RDAP without listing it (.me, .io, .ch, .li). |
| Cloudflare DNS | `cloudflare-dns.com` | DNS lookup, Domain health check, What is my IP | The name and record type (a PTR name for reverse lookups) | DNS-over-HTTPS, JSON API. |
| Google Public DNS | `dns.google` | DNS lookup, Domain health check | The name and record type | Chosen by the visitor, or the health check's fallback. |
| DNS relay (this site) | `/api/dns` | DNS lookup, Domain health check | The name, type and resolver | Only when the browser cannot reach the resolver directly. The Worker asks the same resolver. |
| crt.sh | `crt.sh` | Domain health check | The domain (`%.domain`) | Certificate Transparency search for certificates still valid. Slow and often busy; a failure is a note, never a failing grade. |
| ipify | `api.ipify.org`, `api6.ipify.org` | What is my IP | Nothing but the request | Returns the address the request came from, once over IPv4 and once over IPv6. |
| icanhazip | `ipv4.icanhazip.com`, `ipv6.icanhazip.com` | What is my IP | Nothing but the request | Fallback when a blocker stops ipify. |
| Web3Forms | `api.web3forms.com` | Contact form | The visitor's name, address and message | Emails the message on. Blocks server-side submissions, so it can only be tested from a browser. |

The MAC address lookup reads its vendor list from this site (`/data/oui.txt`), not from an
outside service. IP WHOIS reads the AWS, Azure, Google Cloud and Oracle Cloud address lists from this site too
(`/data/aws-ranges.txt`, `azure-ranges.txt`, `azure-government-ranges.txt`,
`azure-china-ranges.txt`, `google-ranges.txt` and `oracle-ranges.txt`).

## The tools

Each tool has a section here, in the order of the tools index. "Runs" says where its data goes.

### Routing and security

#### ACL and prefix-list analyzer

- **Page:** `/tools/acl-analyzer/` (`src/pages/tools/acl-analyzer.astro`)
- **Runs:** in the browser, in a Web Worker
- **Logic:** `src/lib/acl/`; tests in `tests/acl.test.ts`. The reader is `cisco.ts` (blocks and
  lines) with `match.ts` (what one line matches), `fields.ts` (addresses, ports, protocols),
  `groups.ts` (object groups), `prefix-list.ts` and `tokens.ts`; `model.ts` is what it returns
- **What it does:** finds access-list and prefix-list lines that never match or can be removed,
  and tests which line a packet or route meets. Cisco IOS-XE and NX-OS.

**How it works.**

1. **Input.** The visitor pastes access lists, prefix-lists or a whole configuration into the
   config box, or opens a sample (`?example=simple` or `?example=complex`, from
   `src/lib/acl/examples.ts`). As they type, the page sends the text to the analyzer's Web Worker
   (`analyze.worker.ts`, through `client.ts`). The text never leaves the browser.
   A link from the packet decoder may carry one packet as `packet` (`packet-param.ts`): the page
   clears it from the address bar and fills and runs the packet test under each access list of
   that family.
2. **Reading** (`cisco.ts`). It finds every numbered and named IPv4 ACL, IPv6 ACL and IPv4 or
   IPv6 prefix-list, and the object groups they use, and skips every other line. Each ACL line
   becomes one or more **boxes**: a range or bit pattern in each dimension of a packet
   (protocol, source, destination, ports, ICMP type and code, `established`, DSCP). `dscp` is
   one DSCP value and `precedence` (IPv4) the eight under its top three bits. Addresses are bit
   patterns rather than ranges, because a wildcard mask need not be contiguous
   (`10.0.0.1 0.255.255.254` matches the odd addresses). `names.ts` turns protocol, port and
   ICMP names into numbers, per protocol, and DSCP and precedence names. Each list ends with the lines the router adds without
   showing them: the implicit deny, and in IPv6 ACLs the permits for
   neighbor solicitations and advertisements (not router ones, on either platform). A list with no
   line the router accepts gets a hidden permit instead, as an empty list permits everything. Lines
   are added, numbered and taken out (`no 20`) in the order they are written.
3. **Never guessing.** A line that is not fully understood is kept and marked "not analyzed",
   with the reason. A line the router itself would refuse (a repeated sequence number, an
   invalid `ge` or `le`) is "rejected" and left out, as it is not in the router's list. Options
   that narrow a match but are not modelled (`tos`, `time-range`, `fragments`, TCP flags, and
   `dscp` with `precedence` on one line or `precedence` on an IPv6 line, which Cisco does not
   document) make a line "conditional": it can still be found dead, but never counts as proof
   that another line is dead. An NX-OS DSCP mask (`dscp 33 30`) is "not analyzed". The packet
   test takes an optional DSCP; without one, a line that matches by DSCP is named as one that
   may decide first, never decided by guessing a DSCP.
4. **Analysis** (`analyze.ts`, with the set arithmetic in `space.ts`). For each line, the boxes
   of the earlier lines are subtracted from its own:
   - nothing left, some of it taken by a line with the opposite action: **shadowed** (usually a
     mistake, such as a deny after a broader permit);
   - nothing left, all of it taken with the same action: **redundant**;
   - something left, but the later lines would decide all of it the same way: **unneeded**.
     Never said of a line with `log`; the implicit deny does not count, so an explicit final
     deny kept for its hit counter is not flagged.

   Later fragments carry no ports, so a second pass (`withoutLayer4`) checks a finding for them.

   Several earlier or later lines can take a line's traffic together, not only one at a time.
   Prefix-lists are worked out the same way, one prefix length at a time, which is exact because
   routes of one length are aligned blocks. For IPv6 ACLs it also reports a line that would
   block neighbor discovery.
5. **Clean up** (`removableLines`). It removes unneeded lines one at a time, analyzing again
   after each, since removing one can make another one needed, and then the redundant lines.
   Shadowed lines stay, because they point to a mistake to fix. `listText` writes the cleaned
   list back as configuration.
6. **Testing a packet or route.** The visitor enters a packet (protocol, addresses, ports) or a
   route (prefix and length). `testPacket` and `testRoute` return the line that decides, plus
   the earlier lines that might match if their unmodelled conditions hold or if they had been
   understood.
7. **Output.** Above the lists, a row of counts (`summaryOf` in `report.ts`): lists and lines
   always, each kind of finding only when there is one, and when no line has a finding, the
   sentence `NO_FINDINGS` instead of a row of zeros. Then each list line by line, with its finding badge and the lines that cause it, in
   the sentences of `words.ts`. Those live outside the page so the home page can quote them and
   `tests/featured.test.ts` can check them.
8. **Comparing two versions** (`compare.ts`). For each line, the traffic that reaches it is
   walked through the other version's lines in order. Where the first line it meets does the
   opposite, that traffic is a change, named with both lines. Traffic that both versions leave
   to the implicit deny is never worked out, as it cannot be a change. Lines that are not
   analyzed or are conditional are left out of both versions and named, and the verdict says so.
9. **Testing a list of flows** (`flows.ts`). `parseFlow` reads a line of a firewall request (source,
   destination, protocol, ports) into boxes, or says why it cannot. `testFlow` takes those boxes through
   the list, each line taking its part, so a flow for a whole network gets an exact answer: permit, deny,
   or partly with the line for each part. A line that is not analyzed or is conditional makes it "cannot
   tell", but only where the line that decides after it has the other action.

**How it is tested.** `tests/acl.test.ts` pins every finding of both samples and covers the
syntax. Random cross-checks generate lists and compare every finding with a brute-force
first-match over a set of packets and routes that covers every boundary, and check that the
cleaned-up list decides every packet and route exactly as the original does. `tests/acl-compare.test.ts`
checks the comparison the same way on random pairs of lists, and `tests/acl-flows.test.ts` checks the
answers for random flows against the packet test.

**Not covered.** Cisco ASA, Juniper and other vendors (the box arithmetic is vendor-neutral, so a
parser could be added). Reflexive ACLs and unknown options are "not analyzed". The packet test
assumes a packet that is not a fragment.

#### QoS policy analyzer

- **Page:** `/tools/qos/` (`src/pages/tools/qos.astro`)
- **Runs:** in the browser, in a Web Worker
- **Logic:** `src/lib/qos/`; tests in `tests/qos.test.ts`, `tests/qos-analyze.test.ts`,
  `tests/qos-checks.test.ts` and `tests/qos-examples.test.ts`
- **What it does:** finds QoS classes that never match and match lines that change nothing, and
  tests which class of a policy-map a packet falls into. Cisco IOS-XE MQC and NX-OS `type qos`.

**How it works.**

1. **Input.** The visitor pastes class-maps, policy-maps and the access lists they use, or opens
   a sample (`?example=simple`, IOS-XE, or `?example=complex`, NX-OS, from `examples.ts`). The
   page sends the text to the worker (`analyze.worker.ts`, through `client.ts`, which runs
   `handle` in `report.ts`). A link from the packet decoder may carry one packet as `packet`,
   read as the ACL analyzer reads it, with its CoS: the page clears it from the address bar and
   fills and runs the packet test under every policy.
2. **Reading** (`cisco.ts`, with `config/tree.ts` for the sections and the ACL analyzer's parser
   for the access lists). Each class-map's match lines become criteria (DSCP, precedence, CoS,
   access-group, a nested class-map, any), each with `not`; a line it does not model keeps its
   reason. Each policy-map's classes are kept in order, class-default last, with a child
   `service-policy` and the lines under them, each read by `actions.ts` (priority, bandwidth,
   shape, police, set, queue lines; anything else "not read" with the reason). Interfaces'
   `service-policy input|output` lines are kept as attachments. Queuing and other types of
   class-map and policy-map are skipped and named. The readings from Cisco's documents, and where they differ by platform, are in the
   file's header.
3. **Classifying a packet** (`classify.ts`). Each match line says yes, no or "cannot tell" with
   the reason; a class combines them as Kleene logic does (match-any or match-all), and the first
   class that surely matches takes the packet, with earlier classes that cannot tell named. A
   child policy classifies again. The packet's DSCP and CoS may be left out, and then a line that
   needs them cannot tell.
4. **Findings** (`sets.ts`, `analyze.ts`, on the ACL analyzer's box arithmetic in `space.ts`,
   which has DSCP and CoS dimensions). Each class-map becomes, per family, the packets surely in
   it and those that may be. A policy class that earlier classes surely take all of is "never
   matches"; one that no packet meets is "matches nothing", naming the lines that cannot hold
   together; a match line without which the class matches the same packets, whatever the lines it
   cannot read match, "changes nothing"; a child policy's class that nothing reaching its parent class reaches is
   "out of reach". Missing names, near misses in case, other types and loops are problems; past
   `MAX_BOXES` a policy is "too complex".
5. **Checks** (`checks.ts`). Each check is a sentence quoted from a Cisco document named in the
   file's header, run only on the platform family that document covers: IOS-XE routers, the
   Catalyst 9300, or NX-OS. The request names the IOS-XE family (`hardware`); without it those
   checks wait and say to choose one. Rules about input and output run for attached policies
   only.
6. **Output.** "N policy-maps with M classes" (`inventory` in `words.ts`), a row of counts
   (`summaryOf`), each a link to the first row it counts, and "Copy findings" (`findingsText`,
   copied in the page only); problems and notes on how lines are read; one packet test with a
   Policy-map choice; then each policy-map, roots first, class by class: its match lines, its own
   lines in fainter type, the finding in the sentences of `words.ts`. The packet test says the
   class the packet falls into, or "unless" the classes that might take it first
   (`decisionWords`, `unlessWords`), what each class does (`actionWords`), and outlines the
   decided rows. Class-maps no policy uses are named in one line. Checks about a class sit in
   its row, those about a whole policy above its table, each naming its document; for IOS-XE a
   "Device" field (kept in the page only) chooses which document's checks run, and "Other
   Catalyst" runs none.

**How it is tested.** `tests/qos.test.ts` covers the reading and classification and compares
every decision with an evaluator written in the test, and access-group matches with brute force.
`tests/qos-analyze.test.ts` holds every finding to classifying every packet of a universe that
covers each boundary. `tests/qos-checks.test.ts` reads each action form and holds each check to
both sides of its limit. `tests/qos-examples.test.ts` pins every finding, check and try of both
samples.

**Not covered.** What a child policy's percentages are a share of, so no class's rate in bits per
second is worked out; rules for Catalyst models other than the 9300. NBAR (`match protocol`), `qos-group`, `discard-class`, queuing policies and
NX-OS `system qos` are not modelled.

#### BGP route policy simulator

- **Page:** `/tools/route-policy/` (`src/pages/tools/route-policy.astro`)
- **Runs:** in the browser, in a Web Worker
- **Logic:** `src/lib/policy/`, reusing the prefix-list code in `src/lib/acl/`; tests in
  `tests/policy.test.ts` and `tests/policy-analyze.test.ts`
- **What it does:** runs a BGP route through a route-map: which sequence decides, why each match
  line matches, and the attributes the route leaves with. Cisco IOS-XE and NX-OS.

**How it works.**

1. **Input.** The visitor pastes a configuration with route-maps, prefix-lists, AS-path access
   lists and community lists, picks a route-map, and types a route: prefix, AS path,
   communities, local preference, MED, weight, origin, tag and next hop. "Test several routes"
   takes one route per line in a short form (`routes.ts`), such as
   `198.51.100.0/24 path 65010 65020 community 65010:1 med 10`. The work runs in a Web Worker
   (`policy.worker.ts`).
2. **Reading** (`cisco.ts`). Route-maps with their sequences, match and set lines; prefix-lists
   through the ACL analyzer's parser; AS-path access lists; standard community lists, with the
   well-known community names and IOS-XE's `internet` (every route). `regex.ts` translates AS-path regular expressions from Cisco's
   documented syntax, including `_` (a space, a comma, a brace, a parenthesis or either end);
   anything outside that syntax is refused rather than given JavaScript's meaning. A line the
   tool does not understand makes its sequence "not modelled", with the reason.
3. **Evaluation** (`evaluate.ts`), as Cisco documents it:
   - sequences run in order; within a sequence, different kinds of match must all match (AND),
     and several values of one kind need only one to match (OR); a sequence without match lines
     matches every route;
   - the first matching sequence decides: deny drops the route, permit applies its set lines; a
     route that matches nothing is denied;
   - IOS-XE `continue` applies the set lines and goes on to the named or the next sequence;
     additive sets (prepend, `community additive`) build up, others take the last value;
   - within a sequence, `set comm-list delete` comes before `set community`.

   Where the documentation does not settle a case (a missing list, a match on an attribute an
   earlier sequence changed, an IPv4 match on an IPv6 route, a repeated `set community`), or a line
   of the route-map was not read, the result is "cannot tell", with
   the reason, never a guess.
4. **Output.** For each route: the deciding sequence, why each match line matched or not
   ("Sequence by sequence"), and the attributes before and after ("Attributes").
5. **Findings** (`analyze.ts`). Sequences that can never match, proven with the ACL analyzer's
   box arithmetic, where prefix, prefix length, tag, local preference and MED are the dimensions
   of a box. AS-path, community and next-hop matches, missing lists and the other family's
   prefix-lists cannot be compared that way, so an earlier sequence covers them only if it uses
   the same lists or has no match of that kind. That can miss a finding but never invents one.
   Sequences after a `continue` are not analyzed. It also flags match lines that name a list not
   in the paste, and lists that nothing uses.

**How it is tested.** `tests/published-examples.test.ts` runs worked examples from Cisco's
documents and RFCs, with the results they state, through this tool, the best-path explainer, the ACL
analyzer, config remediation, the QoS analyzer, the OSPF explainer and the reference audit. `tests/policy.test.ts` covers reading and evaluation, and pins every try of
both samples (`?example=simple`, `?example=complex`, from `examples.ts`).
`tests/policy-analyze.test.ts` runs random cross-checks of every finding against the evaluator.
`tests/bgp-hard.test.ts` has awkward pastes for this tool and the best-path explainer.

**Not covered.** There is no lab to check against, so the engine follows Cisco's documentation for
IOS-XE and NX-OS, and the page says so. Dual-stack route-maps are strict: an IPv4 match on an
IPv6 route is "cannot tell". There are no "unneeded" findings and no clean-up, because set lines
make "decides the same way" hard to prove.

#### BGP best-path explainer

- **Page:** `/tools/bgp-best-path/` (`src/pages/tools/bgp-best-path.astro`)
- **Runs:** in the browser, on the page (no Web Worker: a few paths are compared in milliseconds)
- **Logic:** `src/lib/bestpath/`; tests in `tests/bestpath.test.ts`,
  `tests/bestpath-parse.test.ts`, `tests/bestpath-view.test.ts` and `tests/bestpath-whatif.test.ts`
- **What it does:** reads the paths of one prefix from show output and says which path wins, at
  which step, why each other path lost, which paths multipath installs, and whether the router
  chose the same. Cisco IOS-XE and NX-OS, IPv4 and IPv6.

**How it works.**

1. **Input.** The visitor pastes `show ip bgp <prefix>` (IOS-XE) or `show bgp ipv4|ipv6 unicast
   <prefix>` (NX-OS) into the shared config box, or opens a sample (`?example=simple` or
   `?example=complex`, from `examples.ts`). The settings the output does not show
   (`always-compare-med`, `deterministic-med`, `maximum-paths` and the rest) come from
   checkboxes, which a pasted `router bgp` section fills in (`settingsFromConfig`, which reads only
   that section and leaves a setting with two values unset). Each platform's checkboxes are only
   the options its documentation has.
2. **Reading** (`parse.ts`). Each path's AS path, origin, MED, local preference, weight, peer
   type, next hop and IGP metric, neighbor, router ID, originator and cluster list, validity, and
   the router's best and multipath marks (and on NX-OS its "not best reason"). The formats come
   from Cisco's published samples. A line it does not read is named under the result; AIGP and
   cost communities, and RPKI states that differ, make the decision "not modelled". A path that
   could not be read is counted (`unreadPaths`), and the headline says it could win. IOS-XE lists the paths newest first, so
   without deterministic-med that gives the order of arrival (`withArrival`).
3. **Deciding** (`decide.ts`). Each platform's steps from its own document: weight, local
   preference, locally originated, AS path length, origin, MED (only between paths from the same
   neighboring AS, with each MED option), eBGP over iBGP, IGP metric, then IOS-XE's oldest eBGP
   path or NX-OS's current best, router ID or originator, cluster list and neighbor address.
   Without deterministic MED the paths are compared newest first; with it they are grouped by
   neighboring AS first. Because MED makes the comparison non-transitive, it tries every order
   of arrival of up to seven paths and lists every path that could win; when the order is not
   known and it matters, it does not choose. Multipath follows each platform's list of
   attributes that must be equal. Where a document is silent, the comparison is "not modelled",
   with the reason.
4. **Output** (`view.ts`). The headline (with the router's agreement as its second line), the
   checks against the router's best and multipath marks, a table with a column per path and a row per step with the cell each path loses at
   marked, a sentence per path, and the comparisons in the router's order.
5. **What-if** (`whatif.ts`). "How could it win?", in the table's last row under a losing path, lists the single changes
   that make it the best: weight, local preference, origin, MED or IGP metric on the path, or
   prepending the paths that beat it. Each lever is tried at every value where the outcome can
   change, so the value given is the smallest that works, and each is checked by running the
   engine again in every order of arrival. Changes made by inbound policy come with their
   prefix-list, match and set lines, and "Try it in the table" applies a change. "Change values"
   turns the editable rows into inputs (`parseEdit`); `explain()` decides again with the edits,
   marks the changed cells and lists the changes, and the router's marks are then shown as a
   fact about the real values, not a check. It runs on the page, on a click: about a quarter of
   a second for seven paths.

**How it is tested.** `tests/bestpath.test.ts` goes to each side of every step, pins Cisco's four
deterministic-med examples, and runs random checks: with grouping the result never depends on
the order, and every path listed as a possible winner wins in some order.
`tests/bestpath-parse.test.ts` reads outputs in the shapes of Cisco's samples, and the engine
agrees with the router in the command reference's deterministic-med example in both orders.
`tests/bestpath-view.test.ts` pins both samples and every try.
`tests/bestpath-whatif.test.ts` pins the samples' suggestions, runs each suggestion's route-map
lines through the route policy simulator on both platforms, and checks at random that every
suggestion wins in every order and one step less does not.

**Not covered.** No device has been checked yet, so the formats and a few readings (listed at
the top of `parse.ts`) follow Cisco's documents. AIGP, the cost community, add-path and
best-external are not modelled; NX-OS confederation peers and some confederation MED cases are
"not modelled" because the documents do not settle them.

#### OSPF path and failure explainer

- **Page:** `/tools/ospf/` (`src/pages/tools/ospf.astro`)
- **Runs:** in the browser: one calculation on the page (over an area of hundreds of routers it
  takes milliseconds), the every-single-failure sweep, one calculation per link and router, in a
  Web Worker (`sweep.worker.ts`, through `client.ts` and `src/lib/worker-client.ts`)
- **Logic:** `src/lib/ospf/`; tests in `tests/ospf.test.ts`, `tests/ospf-paths.test.ts`, `tests/ospf-parse.test.ts`,
  `tests/ospf-table.test.ts`, `tests/ospf-view.test.ts` and `tests/ospf-whatif.test.ts`, with the random areas they share in
  `tests/fixtures/ospf-random.ts`. `database-text.ts` holds what the readers of both versions share,
  `area.ts` the checks on links both trees make; OSPFv3's in `tests/ospf3.test.ts`, `tests/ospf3-parse.test.ts` and
  `tests/ospf3-view.test.ts`, with `tests/fixtures/ospf3-random.ts` and `tests/fixtures/ospf3-write.ts`
- **What it does:** reads an OSPFv2 or OSPFv3 area's link-state database from show output and runs the
  shortest-path calculation from any router in it: each route's cost, every equal-cost path and
  next hop, the paths that lost and what they would have cost; then what moves when a link or a
  router is taken away or a cost changed, and every single failure ranked by what its loss does.
  Routes from other areas (summary LSAs) and from outside the AS (external and NSSA LSAs) are
  calculated too. Cisco IOS-XE and NX-OS; OSPFv2 for IPv4, OSPFv3 (RFC 5340) for IPv6.

**How it works.**

1. **Input.** The visitor pastes `show ip ospf database router` and `network` (NX-OS: with
   `detail`) into the shared config box, without its Platform field (`platform={false}`), as the
   reader takes both platforms' output alike; or opens a sample (`?example=simple` or
   `?example=complex`, or `?example=areas`, an area border router's database with an NSSA, or
   `?example=ipv6`, an OSPFv3 leaf-spine underlay with two parallel links, from `examples.ts`).
   OSPFv3 output (`show ospfv3 database`, `show ipv6 ospf database`, NX-OS with `detail`) goes in
   the same box: `versions.ts` tells the two apart by lines only one prints, and refuses a paste
   holding both. Area, the router to calculate from (the router the
   output was taken on, at first) and an optional `maximum-paths` are fields under the box; none
   go into the address bar.
2. **Reading** (`parse.ts`). Router and network LSAs per area: links of each kind with their Link
   ID, Link Data and TOS 0 metric, network masks, attached routers, ABR and ASBR flags, ages. The
   IOS-XE format is from Cisco's command reference samples; NX-OS is read as the same lines with
   other spacing, not yet checked on a device. Other LSA types are counted and skipped; lines it
   does not read are named, and a link or LSA it cannot read whole is left out with a limit.
   Summary LSAs (type 3 and 4) per area, external LSAs (type 5) once for the AS, and NSSA
   external LSAs (type 7) per area, with metric type, forwarding address, tag and the P-bit
   (read from "Type 7/5 translation" in Options, not yet checked on a device).
   OSPFv3 is read by `parse3.ts`: router, network, Link, intra-area-prefix, inter-area prefix and
   router, AS external and NSSA LSAs, by the field names in Cisco's command references (no
   sample's lines were copied; every format is a reading to confirm on a device, named in the
   file's header).
3. **Calculating** (`paths.ts`, read into by `spf.ts`). The tree and the prefixes reached
   through it are `paths.ts`'s, which knows neither version: keys are opaque apart from router
   or network, prefixes carry their family, and the version names each vertex's links and the
   next hops from the root (`Topology`). `spf.ts` reads OSPFv2's LSAs into it, so OSPFv3
   (milestone 6) can read its own. RFC 2328 16.1: the two-way check, networks joined to their
   routers at cost 0, networks before routers at equal cost, stub networks after the tree, next
   hops by 16.1.1, MaxAge LSAs left out. Virtual links and two LSAs with one ID are not modelled:
   the result is then marked incomplete, and nothing it does not reach is called unreachable.
   `spf3.ts` is OSPFv3's front end (RFC 5340): a router's several router LSAs read as one, links
   matched both ways by interface ID so parallel links stay apart, LANs keyed by the DR's router
   ID and interface ID, links to a router with the V6 or R bit clear ignored, prefixes from
   intra-area-prefix LSAs (NU left out), next hops' link-local addresses from Link LSAs, which
   only the router the output was taken on holds for its own links (from another root a next hop
   is its router and interface, and the page says the address is not in the database).
   **The routing table** (`table.ts`; `routingTableOf` takes the version, its family, tree and
   the owner of a forwarding address, and `routingTable` is OSPFv2's, `routingTable3` OSPFv3's,
   which chooses between ASBRs as if RFC 1583 compatibility were off, as RFC 5340 says). The tree of every area the router is in, joined: intra-area
   routes (RFC 2328 16.1), inter-area routes from the summaries (16.2: an area border router uses
   the backbone's only, a summary only when its router is reached and has the B bit), then
   external routes (16.4, with RFC 3101 for type 7): the ASBR reached in an area or through a type
   4 summary, or the forwarding address by longest match, E1 as distance plus metric, E2 by metric
   then distance, intra before inter before E1 before E2. Where the answer rests on what the
   database does not hold (`compatible rfc1583`, a type 5 against a type 7 of equal cost, which
   areas are stub areas) the route is "not modelled" or the result carries a limit; LSAs not used
   are listed with the reason.
4. **Output** (`view.ts`). A headline, the engine's notes (one-way links, missing LSAs, a stub
   router), a drawing of the area in columns by links from the root (the tree solid, unused links
   faint, one-way ones dashed, each end's cost by it; an SVG drawn by the page, hidden from screen
   readers, as the table says the same), the routes with next hop, neighbor router and own
   interface address and the ways each was reached that lost, and a fold of routers. Choosing a
   prefix marks its paths in the drawing and writes each one out with its costs.
5. **What if** (`whatif.ts`, shown by `view.ts`; each version is an `Adapter`, `V2` in
   `whatif.ts` and `V3` in `whatif3.ts`, which edits OSPFv3's LSAs, keys a parallel link by its
   interface ID and dispatches the worker's sweep). Taking a link, a router's link to a LAN or a
   router away, or changing one end's cost, edits the database as the other routers would see
   it (both ends' links and their stub subnets go; a router's LSA goes and the LANs stop listing
   it; a cost changes that end only), and the calculation runs again. `compare` sets each route
   before against after: unreachable, no longer advertised, cost up or down, fewer, more or other
   equal-cost next hops. The drawing keeps the area's layout as pasted, so nothing moves, and
   marks what was taken away. The changes stay in the page; a new database or area clears them.
   With more than one area the comparison is of the whole routing table (`compareTables`), so a
   failure in the backbone shows in the inter-area and external routes too. "Every single
   failure" (`sweepTable`) tries each link and router but the root in turn in the worker
   and ranks them: routes left unreachable, then routes that cost more, then fewer paths.

**How it is tested.** `tests/ospf.test.ts` has a worked case for each rule and a random
cross-check of 1,500 small areas against a search over every path, which counts how often the
cases that matter come up. `tests/ospf-parse.test.ts` reads IOS-XE and NX-OS samples through to
the engine, each case left out, and a round trip of 300 random databases written in IOS's form.
`tests/ospf-view.test.ts` pins both samples and every try, the what-if's words, and checks that
no line crosses a box and no costs touch, from every router, with and without each failure.
`tests/ospf-whatif.test.ts` pins the database edits and both samples' sweeps, and checks 800
random areas: a failure no shortest path uses changes nothing, one every shortest path uses
raises the cost or cuts the route, and one some use leaves the cost with fewer next hops.
`tests/ospf-table.test.ts` has a worked case for each rule of 16.2, 16.4 and RFC 3101 and a
random cross-check of 1,500 sets of areas, summaries and external LSAs against a plain reading of
the RFC, with coverage counts (ties, E2 decided by distance, forwarding addresses, unused LSAs).
The view tests pin the areas sample from each of its routers. `tests/ospf3.test.ts` has worked
cases for RFC 5340's rules and a random cross-check of 1,500 OSPFv3 areas against brute force
(LANs, equal-cost and parallel links, split LSAs, missing Link LSAs, V6 and R bits clear, damaged
LSAs counted); `tests/ospf3-parse.test.ts` reads IOS-XE and NX-OS forms, refusals and a round trip
of 300 random databases; `tests/ospf3-view.test.ts` pins the OSPFv3 sample, its tries, the
parallel links' what-if and drawing, and its sweep.

**Not covered.** No device has been checked yet, and the OSPFv3 output formats are read from
field names, not checked against a device's output. Virtual links are not modelled, and OSPFv3's
IPv4 address family (RFC 5838) is not read.

#### Route lookup

- **Page:** `/tools/route-lookup/` (`src/pages/tools/route-lookup.astro`)
- **Runs:** in the browser, in a Web Worker
- **Logic:** `src/lib/route/`; the table is read by `src/lib/show/parse.ts`, shared with Config and text
  compare; tests in `tests/route-lookup.test.ts`. The result is drawn in `src/ui/route/result.ts`
- **What it does:** finds the route an address takes in pasted `show ip route` or `show ipv6 route`
  output, follows it to an interface, and says why the other routes are not used.

**How it works.**

1. **Input.** The output of one or more commands, and an address. With several VRFs or devices in the
   paste the visitor chooses the table. Examples: `?example=simple` (IOS-XE) and `?example=complex`
   (NX-OS, VXLAN); the visitor's paste and address never go into the address bar.
2. **Reading** (`readShow`). Each route keeps its parts apart (`RouteEntry`): prefix, code, next hops
   with their VRF, interface and metric, and line numbers. Each table keeps `facts`: its heading, the
   counts it prints, the gateway of last resort, a stop at the pager, and every line not read.
3. **Choosing** (`lookup.ts`). Of the routes that hold the address the longest prefix is used,
   whatever its distance. A next hop without an interface is looked up again, in the VRF it names,
   until an interface, Null0, a loop or the end of the paste (`follow`). NX-OS next hops count only
   with one `*`. Without a route, IOS's gateway of last resort is used when it is another network's
   (`ip default-network`).
4. **Doubts** (`doubtsOf`). A missing route could be a longer match, so the answer is "Not certain" when
   the command shows only some routes, a count is higher than the routes read, the output stops at the
   pager, the heading or every connected route is missing, or a line that could hold the address was
   not read. A match of /32 or /128 cannot be beaten, so there these do not matter.
5. **Output.** The answer in a sentence, each path with its next hop and interface, the reasons, and
   every route that holds the address with why it is not used.

**How it is tested.** Random nested tables printed in both forms are compared with a plain search over
the bits. Each line of the IOS example is removed in turn, and no address may then get another answer
that is called certain (except for one of several next hops, which IOS does not count).

**Not covered.** Policy routing, access lists, NAT, `show ip cef`, `Routing entry for` output, masks
written out in full, IOS XR and other vendors. A route deleted by hand from NX-OS output leaves no trace.

### Configuration and automation

#### Config reference audit

- **Page:** `/tools/config-references/` (`src/pages/tools/config-references.astro`)
- **Runs:** in the browser, in a Web Worker
- **Logic:** `src/lib/config/` (`tree.ts`, `references.ts`, `removal.ts`); tests in
  `tests/config-references.test.ts` and `tests/config-removal.test.ts`
- **What it does:** finds ACLs, prefix-lists, route-maps, VRFs and other objects that are
  missing, misspelled or unused, and every line that uses an object; VXLAN EVPN VNI checks for
  NX-OS.

**How it works.**

1. **Input.** A configuration in the shared config box, with the platform (IOS-XE, NX-OS or
   Detect). Samples: `?example=simple` (an IOS-XE branch router) and `?example=complex` (an NX-OS
   VXLAN leaf), from `examples.ts`. The audit runs in a Web Worker (`references.worker.ts`).
2. **Reading** (`tree.ts`). The configuration becomes a tree by indentation: `interface Vlan10`
   is the parent of the lines under it. Comments, blank lines and a pasted prompt are skipped,
   banners are kept whole, and every line keeps its number in the paste.
3. **Definitions and references** (`references.ts`). From a fixed list of command forms, it
   collects the objects the configuration defines (ACLs, prefix-lists, route-maps, AS-path and
   community lists, object groups, class-maps, policy-maps, VRFs, key chains, tracks, IP SLAs,
   interfaces, VLANs, VNIs, OSPF processes, BGP peer-groups and templates, AAA servers, groups and
   login lists, IKE and IPsec objects, crypto maps, flow objects, time ranges, interface
   templates) and every line that
   uses one (interface ACLs and policies, route-map match and set lines, BGP neighbors, NAT,
   SNMP, NTP, `vrf member`, source interfaces, `channel-group` and more). Other lines are not
   read.
4. **Findings.**
   - **Missing**: a line uses an object that is not defined. The tool does not say what the
     router does then, as that differs by command and platform.
   - **Different case**: the object exists with other capitals (names are case-sensitive,
     interface names are not).
   - **Wrong kind**: the name exists as another kind, such as `match ip address CUSTOMERS` where
     `CUSTOMERS` is a prefix-list.
   - **Unused**: nothing in the paste uses it. Interfaces, VLANs and OSPF processes are never
     called unused, nor are AAA servers, IKE profiles and keyrings and interface templates, which
     can be in use without a line naming them; NX-OS `default` and `management` VRFs and VLAN 1
     are built in.
   - **VXLAN** (NX-OS): each VLAN's `vn-segment`, nve membership and `evpn` entry, and each L3
     VNI's VLAN, SVI and `associate-vrf` line, must line up.
5. **Removal commands** (`removal.ts`), shown only after the visitor ticks "This is the whole
   running-config of one device". Step 1 removes the objects nothing uses, step 2 the objects only
   step 1's objects used (a prefix-list used only by an unused route-map), and so on. An object is
   held back when its name appears on any other line (a use the tool may not read), when a line
   in it has a fault, or when a reference of its kind is missing (it may be the misspelled one).
   Commands are given only for the forms the tool is sure of; the rest are listed for removal by
   hand. Each item carries its original lines as the rollback.
6. **Output.** The findings with the line numbers involved, where each object is used, and the
   removal steps.

**How it is tested.** `tests/config-references.test.ts` pins every finding of both samples, and
`tests/config-removal.test.ts` covers the removal steps and what is held back.
`tests/config-login-crypto.test.ts` breaks each AAA, IPsec, flow, time-range and template reference
of a valid configuration in turn.

**Not covered.** Only Cisco IOS-XE and NX-OS, and only the command forms listed in
`references.ts`. Real configurations are never committed.

#### Config remediation

- **Page:** `/tools/config-remediation/` (`src/pages/tools/config-remediation.astro`)
- **Runs:** in the browser, in a Web Worker
- **Logic:** `src/lib/config/remediate-read.ts` (brings both sides to one form),
  `src/lib/config/remediate.ts` and `remediate-ansible.ts`; tests in `tests/config-remediate.test.ts`,
  `tests/remediate-hard.test.ts` and `tests/config-ansible.test.ts`
- **What it does:** gives the commands that turn a running Cisco IOS-XE or NX-OS configuration
  into the intended one, in a safe order, with the commands to undo them, or the same as an
  Ansible playbook.

**How it works.**

1. **Input.** Two configurations, running and intended, with the platform. Samples
   (`?example=simple` IOS-XE, `?example=complex` NX-OS VXLAN) are in `remediate-examples.ts`. The
   work runs in a Web Worker (`remediate.worker.ts`).
2. **Reading.** Both become trees (`tree.ts`) and are compared section by section: a line is
   matched by the lines it sits under, and interfaces by name in any spelling (`Gi0/0/1` is
   `GigabitEthernet0/0/1`). The intended configuration also goes through the reference audit
   (`references.ts`), and faults it has that the running one does not are reported.
3. **Rules**, in tables at the top of `remediate.ts`:
   - a line that sets one value (`description`, `mtu`, `ip address`, `switchport access vlan`) is
     replaced by setting the new value, and removed without its value (`no description`);
   - lines people log in with (users, `enable secret`, AAA method lists, vty lines) are set over the
     old value too, never `no` first; an IOS user going between `password` and `secret` is the
     exception, with a warning;
   - a trunk's allowed VLANs over several lines (`… vlan 1-10`, `… vlan add 20`) are one list,
     and a change to it sends only the VLANs that differ, with `add` and `remove` (so do the pruning
     and private VLAN lists);
   - an IOS BGP neighbor is removed with one line (its `remote-as` or its peer group membership, or
     its group's own line), which takes its other lines with it, also under the address families;
     lines the intended configuration keeps are set again, with a warning;
   - `no X` and `X` are two states of one setting, each undoing the other;
   - lines known to be removed with `no` and the whole line are negated that way;
   - a line no rule covers is negated the same way but marked **check**, never silently;
   - a section that goes away is removed with the command for its kind; a physical interface is
     reset with `default interface`.
4. **Ordered lists.** NX-OS ACLs and prefix-lists change entry by entry, by sequence number. An
   IOS ACL or a prefix-list without sequence numbers can only gain entries at the end or lose
   entries in place, and is compared without the numbers one side may show. An entry that moves to
   another number is removed first on IOS, which takes no second copy, and last in an NX-OS ACL.
   Any other change to it, and any change to a numbered, AS-path or community list other than an
   addition at the end, removes and recreates the list, with a warning.
5. **Order.** Features and definitions (VRFs, VLANs, ACLs, prefix-lists, class-maps, route-maps,
   policy-maps) are added before the sections that use them and removed after those stop using
   them. Changing an interface's VRF clears its layer-3 lines, so they are set again afterwards.
6. **Output.** The commands, indented under the section lines they belong to, to paste in
   configuration mode, and the undo commands, worked out the same way in reverse. A line not
   valid in the current section falls to the section above, as with any pasted configuration.
   There are no `exit` lines, since one too many would leave configuration mode.
7. **Ansible** (`remediate-ansible.ts`). The same changes as tasks for `cisco.ios.ios_config` or
   `cisco.nxos.nxos_config`: one task per block with `parents` and `lines`, always `match: none`
   (with `match: line`, a second run would resend `no 20` and skip the re-added `20 ...`),
   banners through `ios_banner` or `nxos_banner`, a backup task first and a
   `save_when: modified` task last. Options: the hosts name (kept in the page only), tasks only,
   backup and save. js-yaml writes YAML 1.1, as Ansible reads it, so values such as `no`, `on`
   and `: ` are quoted. The apply and undo playbooks can be downloaded.

**How it is tested.** `tests/config-remediate.test.ts` pins both samples' commands, and runs a
random round trips, one of them on lists that take no entry twice: the commands applied to the running configuration, with a small model built
from the same rules, must give the intended one. That checks structure and order, not that the
rules match a device. `tests/config-ansible.test.ts` covers the playbooks.

**Not covered.** Only IOS-XE and NX-OS. The rules are the usual Cisco forms, tested against each
other rather than a device; the page advises keeping the undo commands at hand and trying a change
in a lab first.

#### Link config checker

- **Page:** `/tools/link-check/` (`src/pages/tools/link-check.astro`)
- **Runs:** in the browser, in a Web Worker
- **Logic:** `src/lib/link/`; tests in `tests/link.test.ts`. The result is drawn in
  `src/ui/link/result.ts`
- **What it does:** compares the configurations of the two ends of a link, IOS-XE or NX-OS on
  either side, and names the settings that do not fit.

**How it works.**

1. **Input.** Two configurations, each with its own platform and interface. Samples
   (`?example=simple`, two Catalysts; `?example=complex`, a Catalyst and a Nexus) are in
   `examples.ts`. The work runs in a Web Worker (`link.worker.ts`, called through `report.ts`).
2. **Choosing the link** (`pair.ts`). A pair is offered when the ports share a subnet, when their
   descriptions name each other, or when each paste has one port. A tie offers none, and the
   visitor chooses. Members that tie inside one port-channel become the port-channel.
3. **Reading** (`read.ts`, on the tree of `config/tree.ts`). Each setting is a value with its line,
   or without one when it is the platform's default, which the page shows as “(default)”. A member
   uses its port-channel's lines for VLANs and MTU. Whether a port switches or routes comes from its
   own lines; a Nexus port with none is “not known”, as the default differs by model. Interface ranges
   are written out, the lines of an interface template or port profile come before the interface's own,
   and a later “no” takes a setting back. A paste is refused when lines are lost in it: without
   indentation, with `--More--`, with a line cut in two, or with short commands.
4. **Comparing** (`compare.ts`). Port, port-channel mode and members, trunk or access (with what DTP
   makes of a dynamic mode), native, access and allowed VLANs, spanning tree, MTU. Then the routed
   interfaces that meet on the wire: the port itself, subinterfaces by tag, and the VLAN interfaces
   of each VLAN both ends carry. For each pair, addresses, OSPF and OSPFv3 (`ospf.ts`).
5. **BGP** (`bgp.ts`). Sessions are found from neighbor lines that name an address of the other
   device, on any interface, and paired by the address each end calls from. Peer groups, peer
   templates, listen ranges, `local-as` and confederations are read.
6. **Results** (`result.ts`, `words.ts`). Each row is a mismatch, something to check, “cannot tell”
   or a fit. Lines on the compared interfaces that no row covers are listed as not compared.
7. **Secrets** (`secret.ts`). Keys and passwords are compared when both are plain or type 7, and
   never leave the worker: a row says only that they match, differ or cannot be compared, and lines
   listed as not compared have theirs masked.

**How it is tested.** `tests/link-hard.test.ts` holds the wrong answers two bug searches found.
`tests/link.test.ts` pins every finding of both samples, checks every pair of
channel modes and the trunk modes against the tables in Cisco's guides, breaks each OSPF and BGP
setting in turn, and compares 1,500 random links from both ends: swapping the two must give the
same answer.

**Not covered.** Spanning-tree modes and priorities, first-hop redundancy, EIGRP, IS-IS, BFD, UDLD,
tunnels, private VLANs, VLAN mapping, service instances, VXLAN, double VLAN tags and BGP between link-local addresses.

#### Config sanitizer

- **Page:** `/tools/config-sanitizer/` (`src/pages/tools/config-sanitizer.astro`)
- **Runs:** in the browser, in a Web Worker
- **Logic:** `src/lib/sanitize/`; tests in `tests/sanitize.test.ts` and
  `tests/sanitize-secrets.test.ts`. The result is drawn in `src/ui/sanitize/result.ts`
- **What it does:** takes the secrets out of an IOS-XE or NX-OS configuration or `show` output and replaces
  its names, addresses and texts, so that it can be shared and still be followed.

**How it works.**

1. **Input.** One configuration, or several one after the other. Three groups can be left alone: names,
   addresses with AS numbers, and descriptions. Secrets cannot. The visitor can add words of their own
   to hide. Samples (`?example=simple`, IOS-XE; `?example=complex`, NX-OS) are in `examples.ts`.
   Another vendor's configuration is refused, as the rules would miss its secrets.
2. **Names** (`sanitize.ts`). Every name that `namesIn()` of `config/references.ts` finds, and those
   of users, devices, domains and the like, get a replacement such as `ACL-1`, one for the whole paste.
3. **Addresses** (`addresses.ts`). Each bit of the network part is kept or flipped by a random choice
   made once for the bits before it, so two addresses share as many leading bits afterwards as before.
   Private addresses stay in their block; public ones move to 240.0.0.0/4 and 3fff::/20. Masks,
   multicast, loopback and documentation addresses stay. Public IPv6 prefixes keep what they hold from
   /28 on; a shorter one is changed too, and listed as it may not. Then the tool compares, for
   every prefix in the paste, which of its addresses it holds before and after, and lists the lines
   where that differs.
4. **Line by line.** What stands before a command (a prompt, `no`, `do`, the `+` or `-` of a
   comparison, the `>` of an email, a terminal's `--More--`) is set aside first, as the rules read from
   its start. Banners, certificates, comments and any text between `^C` marks go whole. `SECRET_RULES`
   (`secrets.ts`) mark the secret in the commands known to hold one, also when a word is cut short
   (`enable sec`), and `LAST_RESORT` removes all that follows a word such as "password" in a command
   no rule knows. `COMMAND_STARTS` finds a command inside another line (a script, a log message, the
   output of grep), and the rules read it from there. Each word left must then be a command word
   (`vocabulary.ts`), a number, a mask or an interface name, or it is replaced and listed.
5. **Show output** (`show.ts`). `readShow` of the compare tool says which lines are in a table it knows, and
   the detail of a BGP prefix and an OSPF database are found by their headings. On those lines only, the
   words the device prints stay; names, addresses, AS numbers and the owner's text are found by their place.
   The next column keeps its place where the replacement leaves room. A command whose output is not known
   is listed.
6. **A second look.** The output is searched once more for every secret and name found, in case one
   stands inside a kept description. One that is also a command word or a number is only listed.
7. **Results.** The list of what to check, then the output with each replaced part marked. A word the
   visitor chooses to keep is kept for that paste only.

**How it is tested.** `tests/sanitize-secrets.test.ts` plants six kinds of secret, among them command
words and plain numbers, in about 280 forms of command, and none may be in the output.
`tests/sanitize-show.test.ts` sanitizes every sample of show output and checks that the compare tool, the route
lookup, the best-path explainer and the OSPF explainer read the same in it as in the original.
`tests/sanitize.test.ts` checks that random addresses share as many leading bits as before, that nothing
of the owner is left in the samples, and that the reference audit finds the same faults in the output as
in the configuration.

**Not covered.** A secret made only of digits, or one that is a command word, in a command no rule
knows. The page says so, and never calls the output safe.

#### Network automation playground

- **Page:** `/tools/automation-playground/` (`src/pages/tools/automation-playground.astro`)
- **Runs:** in the browser, in a locked-down Web Worker
- **Logic:** `src/lib/automation/`; tests in `tests/automation.test.ts`
- **What it does:** renders Jinja-style config templates from YAML or JSON variables, one file
  per device, with Ansible's network filters.

**How it works.**

1. **Input.** Two CodeMirror editors (`editor.ts`): variables in YAML or JSON, and a Jinja-style
   template. "One file per device" names a list in the variables (`devices` by default) to
   render once per item. Samples come from `examples.ts`.
2. **Variables** (`variables.ts`). YAML is read as Ansible's PyYAML reads it: `yes`, `no`, `on`
   and `off` are booleans (YAML 1.1), merge keys (`<<: *defaults`) work, and js-yaml's limits stop
   alias bombs. An error points at its line in the editor.
3. **Rendering** (`render.ts`), in a Web Worker (`render.worker.ts`), on every change, with the
   newest request winning and a two-second limit (`client.ts`). The engine is Nunjucks, patched
   to behave like Jinja2 and Ansible where they differ:
   - an undefined variable fails the render, as in Ansible, instead of printing nothing;
   - `trim_blocks` is on, as in Ansible, and Python's string, list and dict methods work;
   - Python's truth rules (`python.ts`), patched into the compiler: an empty list, dict or string,
     zero and None are false in `if`, inline `if`, `not`, `and`, `or`, `default(..., true)`,
     `ternary`, `select` and `selectattr`, and `and` and `or` return one of their operands;
   - `{{ }}`, `~`, `join` and `string` write values as Python's `str()` does (`[1, 'a']`,
     `{'a': 1}`, `True`), with None printed as nothing, as Ansible's templar does, and
     `to_json` spaced as Python's `json.dumps`;
   - comparisons as Python makes them, also patched into the compiler: `==`, `!=` and `in`
     compare lists and dicts by their contents, a string never equals a number, `<` and the
     rest order strings, numbers and lists and refuse other pairs with Python's error, and
     `a < b < c` is a chain; the `eq`, `ne`, `lt` and other comparison tests use the same rules;
   - a loop condition, `{% for x in items if x.up %}`, which Nunjucks would read as an inline
     `if`: the parser takes it as the condition, and the items are filtered before the loop, so
     `loop.index`, `loop.length` and `{% else %}` count only those kept, as in Jinja2;
   - Jinja2's `select`, `reject`, `selectattr`, `rejectattr`, `map`, `sum`, `min` and `max` replace
     Nunjucks' weaker versions (`jinja.ts`), with Ansible's `match`, `search` and `regex` tests; a
     test takes several arguments and keywords, which Nunjucks compiles wrongly;
   - Ansible filters `regex_replace`, `regex_search`, `regex_findall`, `bool`, `flatten`,
     `mandatory`, `to_json`, `to_yaml` and their `nice` forms, and `from_json` (`filters.ts`),
     written from Ansible's own `core.py`: each regex filter's own argument order, Python's
     `re.sub` replacement syntax, and `bool` true only for `yes`, `on`, `true`, `1` and True;
   - the `ansible.utils` network filters `ipaddr`, `ipv4`, `ipv6`, `ipmath`, `nthhost` and
     `cidr_merge` (`ipaddr.ts`), whose queries follow that collection's code on netaddr: a value
     with a prefix is a network and one without an address, a network of more than two
     addresses has a broadcast address (the last one, for IPv6 too), and a list keeps only the
     items with an answer. `public` and `private` use netaddr's `is_global()` lists (IANA's
     globally reachable blocks), copied into the file with their date, not the site's own range
     table in `src/lib/ip.ts`. The file header says which version was read.

   With "one file per device", each render sees all the variables with that device's own on top.
   Limits: at most 2,000 devices and 20 million characters of output.
4. **Output.** One rendered file per device, with copy, download, and "Download all" as a ZIP
   (`src/lib/zip.ts`).
5. **Saving.** Nothing goes into the address bar except `?example=`. "Remember on this device",
   off unless ticked because variables can hold passwords, keeps the work in `localStorage`.
   When the browser refuses (storage full or blocked), the page says so, and the browser asks before
   the work is lost, as it does with the box unticked.

**Security.** A template may be written by someone else, so it is treated as hostile:

- `render.ts` blocks `.constructor` lookups, the known way from a Nunjucks template to
  JavaScript's `Function`.
- `lockdown.ts` removes network and storage access from the worker before any template runs.
- The worker file is served with `default-src 'none'; script-src 'unsafe-eval'`
  (`public/_headers`): it can compile templates, but load or contact nothing.
- The two-second limit stops a runaway loop by ending the worker.

**How it is tested.** `tests/automation.test.ts` checks output against what Ansible would print,
the YAML rules, the filters, and the lockdown and the `.constructor` block.

**Not covered.** It is "Jinja-style", not Python Jinja2. The page's reference section lists the
syntax it does not support.

#### Config and text compare

- **Page:** `/tools/diff/` (`src/pages/tools/diff.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/diff.ts` and, for show output, `src/lib/show/` (`parse.ts`, `lan.ts`, `compare.ts`), drawn by
  `src/ui/diff/show.ts`; tests in `tests/diff.test.ts`, `tests/show-parse.test.ts` and `tests/show-compare.test.ts`
- **What it does:** compares two configurations or texts line by line, ignoring timestamps. With
  Cisco `show` output, lists the routes, neighbors, interfaces, port-channel members, vPCs and HSRP or VRRP
  groups lost, added or changed.

**How it works.**

1. **Input.** Two texts, Before and After, typed, pasted or dropped as files. Options: ignore
   timestamps and other save-time lines (on by default), spacing, case or blank lines; show
   changes only, changes with nearby lines, or everything; show the section each change is
   under; side by side or one column. The options go into the address bar, the texts never do.
2. **Preparing** (`prepare` in `src/lib/diff.ts`). Each line is reduced to what is compared.
   Save-time lines are dropped by patterns for each platform (IOS and IOS-XE, NX-OS and Arista
   EOS, IOS XR, Junos, ASA, FortiOS), and spacing or case are folded if asked. The original line
   numbers are kept.
3. **Comparing** (`diffLines`). Lines that appear exactly once on each side, in the same order,
   are pinned together first (as in patience diff), so `interface Vlan10` lines up with itself
   rather than with one of many `!` lines. Between those anchors, Myers' algorithm finds the
   smallest set of added and removed lines. A region with more than 1,500 edits is shown as
   replaced whole, which keeps memory bounded when the texts share almost nothing.
4. **Output.** Lines marked `+` and `−`, the changed words inside a changed line highlighted
   (`changedParts`), the section line above each change (`visibleRows`), counts of added and
   removed lines, and the result as unified text to copy (`toText`).

**Show output.** When both texts hold a table it knows, the page compares the tables first.

1. **Reading** (`readShow`). A text is split into runs, one for each prompt and command, and its
   tables are found by their heading lines (routes also by their shape). Each row becomes a name
   and labeled fields; ages, timers, counters and the order of next hops are dropped there. The
   numbers of the lines read are kept. `lan.ts` reads port channels, vPC, HSRP, VRRP, CDP and LLDP; it
   gives a port-channel member a row of its own, so that one that went down is named.
2. **Matching** (`compareShow`). Tables are matched by kind and VRF, address family or OSPF process,
   and by device when a text has several; rows by name. A command that ran and printed nothing is
   an empty table. A table found on one side only is named and not compared.
3. **Output.** Lost, went down, changed, came up and added rows, with only the fields that differ.
   Notes say when the two commands differ, or when a neighbor is up on both sides but for a shorter
   time after. Every line not read into a table goes through the line by line comparison above and
   is shown as "Other lines". "Plain text" (`?read=text`) compares every line instead.

**How it is tested.** `tests/diff.test.ts` covers the preparation rules, the anchoring, the edit
limit and the visible rows. `tests/show-parse.test.ts` and `tests/show-lan.test.ts` hold each form of output, and
`tests/show-compare.test.ts` prints random route tables with random ages and order and expects
exactly the changes made to them; it also checks that no example configuration is taken for show
output.

**Not covered.** Show output is read for IOS-XE and NX-OS only. For a configuration it compares lines, not what the configuration means. For the commands that turn
one configuration into the other, the page links to Config remediation.

### Network design

#### MTU and overhead calculator

- **Page:** `/tools/mtu/` (`src/pages/tools/mtu.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/mtu.ts` and `src/lib/mtu-config.ts`; tests in `tests/mtu.test.ts` and
  `tests/mtu-config.test.ts`
- **What it does:** tunnel and encryption overhead for GRE, VXLAN, GENEVE, WireGuard, IPsec,
  MPLS and PPPoE, with the MTU and MSS to set, and the config to paste.

**How it works.**

1. **Input.** Common setups (presets) fill the form, or the visitor sets each part: what to solve
   for (the inner MTU from the underlay MTU, or the underlay MTU needed for an inner MTU), outer
   and inner IP version, MPLS labels, 802.1Q tags, the overlay (GRE, IP-in-IP, VXLAN, GENEVE,
   WireGuard), IPsec ESP in tunnel or transport mode with its cipher, and PPPoE. The settings go
   into the address bar. An MTU is 68 to 65535; a number outside its range gets the range instead of
   an answer (`src/lib/number-field.ts`, shared with the throughput calculator).
2. **Building the packet** (`src/lib/mtu.ts`). The packet is built header by header, outside in:
   PPPoE (8 bytes), MPLS labels, the delivery IP header, ESP, the overlay, the inner IP header.
   ESP is worked out per cipher, never as a fixed figure: its IV, its integrity check, and the
   padding of payload plus two trailer bytes up to a whole number of cipher blocks (4 bytes for
   GCM and ChaCha20, 16 for the CBC ciphers). Because of that padding, the inner MTU is found as
   the largest that still fits, and the underlay MTU as the smallest that carries the inner one.
   Transport mode without an overlay adds no IP header: the packet keeps its own, outside ESP.
3. **Output.** Each header with its size, the total overhead, the inner MTU, the TCP MSS for IPv4
   and IPv6, and, with PPPoE, the PPP MTU (8 less than the access link's Ethernet MTU).
4. **Config** (`src/lib/mtu-config.ts`). The lines to paste for Cisco IOS-XE (`ip mtu`,
   `ip tcp adjust-mss`, `ipv6 tcp adjust-mss`), Cisco NX-OS, and WireGuard on Linux (wg-quick's
   `MTU`, and an MSS clamp for iptables and for nftables), with fixed example interface names.
   Commands and ranges follow the vendors' documents, noted at the top of the file. What a
   platform cannot do is said, with the reason, never guessed: NX-OS has no MSS adjustment for
   traffic through the switch, no IPsec, no PPPoE and no GRE keys. The first platform with
   something to paste is shown until one is chosen, and a note to solve for the underlay MTU does
   it when pressed.

**How it is tested.** `tests/mtu.test.ts` checks every combination of layers and ciphers: the
inner MTU is the largest that fits and the underlay MTU the smallest that carries it.
`tests/mtu-config.test.ts` covers the config for each platform.

**Not covered.** Other vendors' config, and encapsulations not in the list.

#### Throughput calculator

- **Page:** `/tools/throughput/` (`src/pages/tools/throughput.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/throughput.ts`; tests in `tests/throughput.test.ts`
- **What it does:** bandwidth-delay product, TCP window and packet loss limits, and transfer
  times over a WAN.

**How it works.**

1. **Input.** Link bandwidth, round-trip time, TCP window, packet loss, MSS and the amount of data
   to move, with units. The settings go into the address bar. A number that cannot be, such as a
   loss of 100% or more, is named with its range and gives no result (`src/lib/number-field.ts`).
2. **Calculation** (`src/lib/throughput.ts`):
   - bandwidth-delay product: bandwidth × RTT ÷ 8, the bytes in flight needed to fill the link;
   - window limit: window × 8 ÷ RTT, the most one TCP stream can carry with that window;
   - loss limit, from Mathis et al.: (MSS × 8 ÷ RTT) × 1.22 ÷ √loss;
   - one stream gets the lowest of link, window limit and loss limit, and the page names which
     one limits it; the streams needed to fill the link are the link rate divided by the
     stream's limit;
   - transfer times for the data at the link rate and at one stream's rate.
3. **Output.** The figures as bars against the link rate, and the transfer times.

**How it is tested.** The limits, the streams and the units are unit-tested; the bars are checked
in the browser.

**Not covered.** The Mathis formula is an estimate for classic loss-based TCP (Reno-like); BBR
and other congestion control behave differently under loss.

### Subnets and prefixes

#### Subnet calculator

- **Page:** `/tools/subnet/` (`src/pages/tools/subnet.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/ip.ts` (the maths), `src/lib/cloud.ts` (the Azure, AWS, Google Cloud and Oracle Cloud rules) and
  `src/lib/subnet-view.ts` (what the page shows); tests in `tests/ip.test.ts`,
  `tests/cloud.test.ts` and `tests/subnet-view.test.ts`
- **What it does:** IPv4 and IPv6 subnet details, with a visual divider to split a block into
  smaller subnets.

**How it works.**

1. **Input.** An address and prefix in any common form: `10.20.0.0/22`,
   `192.168.1.10 255.255.255.0`, `10.20.0.0 0.0.3.255` (a wildcard, said to be read as one) or
   `2001:db8::/48` (`readSubnet` in `src/lib/ip.ts`, which also names what is wrong with anything
   else: no prefix length, one too long, a number over 255, a mask with gaps). Addresses
   are held as BigInts, so the same code covers 32 and 128 bits.
2. **Facts** (`src/lib/subnet-view.ts` decides what is shown and in which order; `ip.ts` does the
   maths). Network and last address, netmask and wildcard, broadcast and usable hosts (none for
   IPv6, and none needed on an IPv4 /31, RFC 3021), the address type from the special-purpose
   ranges (RFC 6890 and others; a block that runs into another type says so), the address in binary with the network and host bits apart, in
   hex and in decimal (IPv4), and the reverse DNS zones to delegate: one zone on an octet or
   nibble boundary, the first and last of several off it (a /22 is four /24 zones), the /24 zone
   with RFC 2317 for an IPv4 block smaller than a /24, and the PTR name for one address. A
   public address links to IP WHOIS and DNS lookup. A fact with one value to paste carries a
   Copy icon (`copy` in each fact, `iconCopier` in `dom.ts`): the netmask without its "(/22)",
   none for a range, a count, the type or the hex, which shows two forms.
3. **Divide.** The block is a binary tree: each split makes two halves one bit longer, and Join
   puts them back (`divide`, `join`). "Split into" cuts the whole block into equal subnets, at
   most 256 (`MAX_SPLIT_BITS`), so a /48 is split into /56s and one /56 further into /64s. The
   Join columns beside the table are drawn like the classic visual subnet calculators.
4. **Address bar and Copy.** The typed text and the tree, written compactly in pre-order
   (`encodeTree`), go into the address bar as `s`, so a layout can be shared. Copy gives the
   current subnets, one per line.
5. **Subnet rules.** With Azure, AWS, Google Cloud or Oracle Cloud chosen (`c` in the address bar), the hosts leave
   out the IPv4 addresses the cloud reserves (five, four for Google Cloud, three for Oracle Cloud), a Reserved fact lists each with its use, and a size the cloud
   does not take says so in the facts, the divider and "Split into" (`sizeFault`, `hostsIn`).

**How it is tested.** `tests/cloud.test.ts` covers the cloud rules. `tests/ip.test.ts` covers the maths, parsing and the reverse zones;
`tests/subnet-view.test.ts` covers the facts, what each Copy takes, their order, the "Split into" choices and the
Join layout.

**Not covered.** More than 256 subnets in one split, by design.

#### Prefix calculator

- **Page:** `/tools/prefixes/` (`src/pages/tools/prefixes.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/ip.ts`, `src/lib/prefix-entries.ts` (reading the list, overlaps) and
  `src/lib/prefix-config.ts` (the summary as Cisco config); tests in `tests/ip.test.ts`,
  `tests/prefix-entries.test.ts` and `tests/prefix-config.test.ts`
- **What it does:** summarizes a list of prefixes, turns ranges into CIDR blocks, excludes
  prefixes and finds overlaps. The summary can be copied as a Cisco prefix-list or object group.

**How it works.**

1. **Input.** A list of prefixes and, optionally, a list to exclude. Each line can hold several
   entries, separated by commas or semicolons; an entry can be a prefix, an address, an IPv4
   address with a netmask or a Cisco wildcard, or a range written `start - end`. A mask of
   `0.0.0.0` after a host address is read as a wildcard (that host); `0.0.0.0 0.0.0.0` is the
   default route, and `0.0.0.0 255.255.255.255` every address. An address and its mask stay together
   with several pairs on a line or in two CSV columns. In a pasted `show ip route`, the "is subnetted"
   headings, further next hops, ages and interfaces are left out. A span from one prefix to another
   (`10.0.0.0/24 - 10.0.3.0/24`) is reported, not guessed. Lines copied
   from a config (`ip prefix-list X permit 10.0.0.0/8 le 24`) are read for their first prefix,
   and anything after `#`, `!` or `//` is a comment. IPv4 output can be in CIDR, netmask or
   wildcard form.
2. **Calculation** (range functions in `src/lib/ip.ts`). Every entry becomes an address range.
   The ranges are sorted and joined where they overlap or touch (`mergeRanges`), the excluded
   ranges are taken out (`subtractRanges`), and the result is written as the fewest prefixes
   that cover it exactly: at each step, the largest block that starts on the current address
   and does not run past the end.
3. **Output.** The summary (IPv4 and IPv6 apart), the single prefix covering everything when
   that is useful (not something like `0.0.0.0/1`), and the overlaps in the list: duplicates,
   prefixes inside another, and partial overlaps.
4. **Cisco config** (`prefixConfig`). Output can also be a prefix-list (the same lines on IOS-XE and
   NX-OS) or an object group (IOS-XE takes a netmask for IPv4, NX-OS a prefix), under the name typed.
   IPv4 and IPv6 get a list or group each, the IPv6 one with `-V6` after the name, as IOS-XE group
   names must be unique. A prefix-list matches exact prefixes unless "Also match longer prefixes"
   adds `le 32` or `le 128`; the notes under the lines say what that means for a joined summary.
5. **Address bar.** The lists never go in the address bar (they are pasted data; `l` and `x`
   from older links are cleared), nor does the name. The address looked up (`a`), the format (`f`)
   and the longer prefixes setting (`le`) do.

**How it is tested.** `tests/ip.test.ts` covers the ranges, merging, subtraction and the
conversion back to prefixes. `tests/prefix-config.test.ts` reads the config lines back with the ACL
analyzer's own parser and checks that they match the same addresses and routes. The lines have not
been checked on a device.

#### VLSM planner

- **Page:** `/tools/vlsm/` (`src/pages/tools/vlsm.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/vlsm.ts`, with `src/lib/ip.ts` and `src/lib/cloud.ts`; tests in `tests/vlsm.test.ts` and
  `tests/ip.test.ts`
- **What it does:** allocates subnets from a block for a list of sites or segments, with room to
  grow.

**How it works.**

1. **Input.** A block, a growth headroom (none, 10, 25, 50 or 100 percent), whether to use /31 for
   two-host links, and the subnets needed: one per line, a name and a number of hosts (two
   columns pasted from a spreadsheet work). A count that can be read two ways ("Users 1,500") is
   reported, not guessed. Optionally, what is already in use, read as the prefix calculator reads its
   list (`src/lib/prefix-entries.ts`), less a default route (`readInUse`).
2. **Sizing.** Each need, plus the headroom, is rounded up to the smallest subnet that holds that
   many hosts plus the network and broadcast addresses, at most a /30. Point-to-point links stay
   at two hosts, without headroom: a /30, or a /31 if chosen. By a cloud's rules, the
   addresses it reserves are left out instead of two, its smallest subnet is the smallest (a /28 for AWS, a /30
   for Oracle Cloud, a /29 for the others), there is no /31,
   every need gets the headroom, and one larger than the cloud's largest subnet is reported.
3. **Allocation** (`planSubnets` in `src/lib/vlsm.ts`). The subnets are allocated largest
   first, each in the smallest free block that holds it, and the lowest of those. In an empty
   block that is one after another, with nothing lost to alignment; around subnets in use it
   keeps the large free blocks whole. A need that does not fit in one piece is reported.
4. **Output.** The allocations in a table, a bar of the block in address order with the free
   space, and a CSV export with netmasks and broadcasts. The settings and needs go into the
   address bar.

**How it is tested.** The prefix maths is in `tests/ip.test.ts`. `tests/vlsm.test.ts` covers the
allocation, and checks on random plans that nothing overlaps and every address is accounted for.

**Not covered.** IPv4 only; IPv6 planning is usually by fixed /64s and nibble boundaries, which
the subnet calculator's divider covers.

### Addresses and ASNs

#### What is my IP address

- **Page:** `/tools/myip/` (`src/pages/tools/myip.astro`)
- **Runs:** queries ipify (icanhazip as a fallback), RIPEstat and Cloudflare DNS, on page load
- **Logic:** in the page's script, with `src/lib/ip.ts`
- **What it does:** the visitor's public IPv4 and IPv6 addresses, with reverse DNS, the network
  that announces them and a rough location.

**How it works.**

1. **On page load**, with no input. The page asks ipify for the address it sees, once at a host
   that has only an A record (`api.ipify.org`, IPv4) and once at one with only an AAAA record
   (`api6.ipify.org`, IPv6), so each answer comes over that family. icanhazip is the fallback if
   a blocker stops ipify. Every request gives up after a while, because a broken IPv6 path can
   hang rather than fail.
2. **For each address found**, separately, so one slow service does not hide the rest:
   - reverse DNS: a PTR query to Cloudflare's DNS-over-HTTPS;
   - the network: RIPEstat `network-info` for the announced prefix and origin AS, and
     `as-overview` for the AS's holder;
   - a rough location: RIPEstat `maxmind-geo-lite`.
3. **Output.** Each address with its details, links to IP WHOIS and the subnet calculator, and a
   toggle showing each service's raw answer. A failed part names the service, says what the
   browser saw, and offers "Try again". When neither ipify nor icanhazip answers over either
   family, one note says so instead of one per family.

**How it is tested.** The address helpers are in `tests/ip.test.ts`; the services are checked
weekly by `tests/hosts-live.test.ts`.

**Privacy.** It queries on page load, by design; the privacy page names it.

#### IP WHOIS, ASN and prefix lookup

- **Page:** `/tools/ip-whois/` (`src/pages/tools/ip-whois.astro`)
- **Runs:** queries RIPEstat and the regional registries (RDAP); looks up the visitor's own
  address on page load when no query is given
- **Logic:** `src/lib/rdap.ts`, `src/lib/propagation.ts` (route propagation graph) and
  `src/lib/neighbours.ts` (AS neighbours) and `src/lib/cloud-ranges.ts` (cloud
  services and regions); tests in `tests/rdap.test.ts`, `tests/propagation.test.ts`,
  `tests/neighbours.test.ts` and `tests/cloud-ranges.test.ts`; `src/lib/ripestat.ts` reads the
  prefix overview, tests in `tests/ripestat.test.ts`
- **What it does:** who announces an address or prefix, who it is registered to, the cloud region
  it belongs to (AWS, Azure, Google Cloud or Oracle Cloud, with the service for all but Google), and its RPKI status; for an AS, its holder, registration, announced prefixes, neighbors and how its
  routes spread.

**How it works.**

1. **Input.** An address, a prefix or an AS number (`AS13335` or `13335`) in `?q=`. Opened
   without `?q=`, it looks up the visitor's own address (RIPEstat `whats-my-ip`), says so under
   the box, and keeps that address out of the address bar. Clicking any AS number or prefix in
   the results looks it up in turn.
2. **An address or prefix.** Private and special-purpose space is refused with its type. For an
   address, RIPEstat `network-info` finds the most specific announced prefix covering it. Then:
   - `prefix-overview`: whether it is announced, its origin ASes, and the announced prefixes
     more and less specific than it. For a prefix that is not announced but sits inside one that
     is, RIPEstat answers about the larger one (`readOverview` in `src/lib/ripestat.ts`); the page
     says so and shows that prefix's origin, RPKI status and propagation as its own;
   - `bgp-state`, before a prefix is called not announced: `prefix-overview` leaves out prefixes
     that few RIS peers see and can be hours old, so a route that some peers have is said;
   - `rpki-validation` for each origin: valid, invalid (wrong origin or too specific), or not
     found;
   - the route propagation graph for the prefix (below);
   - registration over RDAP (below).
3. **An AS number.** In parallel: `as-overview` (holder), `announced-prefixes` (its IPv4 and IPv6
   prefixes, sorted, with a search that finds prefixes covering or inside an address or prefix),
   `asn-neighbours`, and its RDAP registration. Then:
   - **Neighbors** (`src/lib/neighbours.ts`): RIPEstat lists an AS once per position (left,
     right, uncertain), so the rows are merged into one per AS, with the routes seen through it
     in each position added up. The list is ranked per family by those routes, shows each
     position's share ("Upstream >99%, Downstream <1%"), and can be filtered by position and
     searched by AS number across the whole list. Upstream means the neighbour was seen on the
     side nearer the RIS peer; downstream, nearer the origin; uncertain, at the start of a path
     where one of the two is itself a RIS peer. For some large ASes (AS6939) RIPEstat gives no
     counts, and the list is then by AS number, not ranked. Holder names (`as-overview`) and
     registered countries (`rir-stats-country`) are fetched only for the rows on screen, five
     ASes at a time, each retried once.
   - **Route propagation** for its largest prefixes (`pickPrefixes`; a whole-AS query is too
     large for big networks).
4. **Route propagation** (`src/lib/propagation.ts`). RIPEstat `bgp-state` gives one AS path per
   RIS peer and prefix. The paths are read origin first, prepending collapsed, and paths with AS
   sets, loops or another origin left out and counted. Each AS sits in the column of its shortest
   distance from the origin; only the busiest few per column are drawn, the rest summed. The page
   draws the graph as SVG itself (`layoutGraph`), with IPv4 and IPv6 tabs and the same data as a
   table. Notes state only what the paths show, with counts: all paths to a prefix going through
   one AS, an origin prepending toward a neighbor, a prefix seen by fewer peers than the others.
5. **Registration over RDAP** (`src/lib/rdap.ts`). IANA's bootstrap lists name the regional
   registry for the address block or AS range (`ipServer`, `asnServer`). The registry's answer
   gives the holder (the first registrant that is not a maintainer object), dates, abuse contact,
   country and remarks, with the raw answer behind a toggle. The registries redirect some queries
   to each other or to national registries, which is why all of their hosts are allowed.
6. **Cloud service** (`src/lib/cloud-ranges.ts`, drawn by `src/ui/ip-whois/cloud.ts`). The page
   downloads the AWS list, Azure's three (public, US Government, China), Google Cloud's and Oracle Cloud's from this site and
   compares the address in the browser.
   Ranges sit inside each other, so the services of every range that covers the address are
   named, and the most specific range gives the region. EC2, and Oracle's OSN, are named only when no other service
   is. A prefix no single range covers gets a count of the ranges inside it. In no list:
   no row; a list that did not load is said.
   `scripts/update-cloud-ranges.mjs` rebuilds the lists from AWS's `ip-ranges.json`, Google's `cloud.json`, Oracle's
   `public_ip_ranges.json` and the
   weekly Service Tags files linked on Microsoft's download pages, one for each Azure cloud. It refuses a file that is much
   smaller than the last one or that puts a prefix in two regions, and fails when a list was
   published more than 90 days ago, as the provider may have moved its file.

**How it is tested.** `tests/rdap.test.ts` (with a made-up IANA list), `tests/cloud-ranges.test.ts`,
`tests/propagation.test.ts`,
`tests/neighbours.test.ts` and `tests/ip.test.ts`; the hosts are checked weekly.

**Not covered.** Everything routing-related is RIPE RIS's view: what its peers see, as their best
paths. A link no RIS peer sees does not show, and the page says so. AWS leaves out
addresses customers bring themselves (BYOIP), so no cloud row does not prove an address is in no
cloud.

#### MAC address lookup

- **Page:** `/tools/mac/` (`src/pages/tools/mac.astro`)
- **Runs:** in the browser, with the vendor list from this site (`/data/oui.txt`)
- **Logic:** `src/lib/mac.ts`; tests in `tests/lib.test.ts`
- **What it does:** vendor lookup, multicast and VRRP/HSRP decoding, format conversion and
  EUI-64, for one MAC or a whole table.

**How it works.**

1. **Input.** One MAC address, or a whole table: any text with MAC addresses in it, such as
   `show mac address-table` or `show ip arp` output. Addresses are found in all the usual forms
   (`aa:bb:cc:dd:ee:ff`, `aa-bb-…`, `aabb.ccdd.eeff`, `aabbccddeeff`). Another tool links here
   with one address as `?q=` (the packet decoder does), which stays in the address bar only
   until the box changes; pasted text never goes there, as it is often command output naming
   devices and ports. The format and case choices are kept as `f` and `u`.
2. **Vendor.** The page downloads `/data/oui.txt` from this site once: the IEEE MA-L, MA-M and
   MA-S registries (24-, 28- and 36-bit blocks). The most specific block wins. A group address
   is looked up with the multicast bit cleared. A locally administered address with no block is
   most often a phone's or laptop's private, randomized address, and is shown as such.
3. **Decoding** (`src/lib/mac.ts`). Unicast or multicast, universal or local, and the addresses
   with a fixed meaning: broadcast, IPv4 multicast (with the groups it maps to), IPv6 multicast
   and solicited-node addresses, the IEEE link-local groups (STP, PAUSE, LACP, 802.1X, LLDP),
   Cisco's CDP/VTP and PVST+ groups, PTP, and the virtual MACs of VRRP and HSRP with the group
   number.
4. **Output.** For one address: every format, the modified EUI-64 IPv6 link-local address (flip
   the universal/local bit, insert `ff:fe`, RFC 4291) and the decoding. For a table: each
   address with its vendor, and a filter by vendor, most common first.
5. **The vendor list.** `scripts/update-oui.mjs` rebuilds `public/data/oui.txt` from Wireshark's
   copy of the IEEE registries (IEEE's own site blocks scripted downloads). The monthly workflow
   runs it and commits only when the blocks changed; the page shows the list's date.

**How it is tested.** `tests/lib.test.ts` covers parsing, formats, EUI-64, the fixed-meaning
addresses and the vendor lookup.

### Domains and email

#### Domain health check

- **Page:** `/tools/health/` (`src/pages/tools/health.astro`)
- **Runs:** queries Cloudflare or Google DNS (through `/api/dns` if blocked), IANA, the domain's
  registry and its registrar over RDAP, and crt.sh
- **Logic:** `src/lib/health.ts`, `src/lib/caa.ts`, `src/lib/dns.ts`, `src/lib/rdap.ts`; tests in
  `tests/health.test.ts`, `tests/caa.test.ts` and `tests/rdap.test.ts`
- **What it does:** name servers, DNSSEC, CAA checked against the certificates issued, IPv6, MX,
  SPF, DMARC, DKIM and expiry, each marked pass, warning or fail.

**How it works.**

1. **Input.** A domain, as typed or pasted: a URL, an email address or `www.` are reduced to the
   domain. `healthCheck()` in `src/lib/health.ts` does every check; the page passes it the real
   DNS and RDAP lookups and only displays the result.
2. **DNS** (`src/lib/dns.ts`). Queries go to Cloudflare, then Google, over DNS-over-HTTPS, a few
   at a time; if the browser cannot reach them, through this site's `/api/dns` relay.
3. **Checks**, each graded pass, warning, fail or info:
   - name servers: more than one, each resolving, IPv6 on them, and SOA timers against the usual
     recommendations (RFC 1912, RFC 2308);
   - DNSSEC: on and validating, half set up, broken, or off;
   - CAA: whether it limits who can issue certificates;
   - IPv6 on the website;
   - mail: MX records (or a declaration that the domain receives no mail), mail servers resolving
     and on IPv6; SPF (one record, ending in `-all` or `~all`, at most 10 DNS lookups counted
     through includes, RFC 7208); DMARC as RFC 7489, 6.6.3 reads it (more than one record, or one
     with no valid policy and no report address, means no DMARC); DKIM keys under the selectors
     common mail services use; MTA-STS;
   - registration, from the registry over RDAP as in Domain WHOIS: expiry, a domain on hold, and
     the transfer lock.
   A query that no resolver answers is an info line, "not checked", never a missing record. When the
   resolver answers the name server query with an error such as SERVFAIL, there is no report: the page
   says so, and names broken DNSSEC as the likely cause if the parent zone has a DS record.
4. **Certificates** (`src/lib/caa.ts`), added when crt.sh answers, which can take a minute.
   crt.sh lists the certificates still valid for the domain and its subdomains. For each name,
   the CAA records that apply are found as RFC 8659 says (its own, then the nearest parent's,
   `issuewild` for wildcards), within a budget of DNS queries, names likely to be findings
   first. Each certificate's issuer is matched to its CA owner's CAA identifiers, copied from
   CCADB's report (`AUTHORITIES`, dated in the file). An issuer the table does not know is "not
   checked", never "not allowed". Without CAA, it suggests a record built from the CAs in use.
   A crt.sh failure is an info line, never a failing grade.
5. **Output.** A summary of grades, then each area with its checks, details and the raw answers.

**How it is tested.** `tests/health.test.ts` starts from a healthy made-up zone and changes one
record per case, on both sides of every boundary between pass, warning and fail, with a fixed
date. `tests/caa.test.ts` does the same for the CAA cross-check with made-up certificates.

**Not covered.** DKIM under an unusual selector cannot be found, since selectors cannot be
listed. Only what DNS, RDAP and crt.sh show is judged; mail server behavior is not tested.

#### DNS lookup

- **Page:** `/tools/dns/` (`src/pages/tools/dns.astro`)
- **Runs:** queries Cloudflare or Google DNS (through `/api/dns` if blocked)
- **Logic:** `src/lib/dns.ts`; the relay is tested in `tests/dns-relay.test.ts`
- **What it does:** any record type through Cloudflare or Google, with reverse lookups and an SPF
  and DMARC check.

**How it works.**

1. **Input.** A name or address, a record type (or a common set), and the resolver: Cloudflare or
   Google. An address is turned into its reverse (PTR) name. A name DNS cannot hold (a space, a
   ":" or "@", an empty or too long part) is refused before anything is sent (`nameFault`). The query, type and resolver go into
   the address bar.
2. **Query** (`src/lib/dns.ts`). DNS-over-HTTPS with the resolver's JSON API. If the browser cannot
   reach the resolver, as behind proxies that block DNS-over-HTTPS, the same query goes through
   this site's `/api/dns` relay to the same resolver; after one such fallback, the rest of the
   session goes straight to the relay. When all of it fails, the note says what the resolver did
   (`describeDnsFailure`), with "Try again".
3. **Output.** Answers grouped by type, with a line on what each type is for, and the CNAME chain a
   resolver adds left out of other types. Answers link onwards: public addresses to IP WHOIS,
   host names in NS, CNAME, PTR and MX records to a lookup of their own. TXT records are joined
   from their quoted pieces, and SPF and DMARC records are explained term by term, with the DNS
   lookups each SPF term costs. The resolver's raw JSON is behind a toggle.

**How it is tested.** `tests/dns-relay.test.ts` covers the relay's checks and answers, and
`tests/number-field.test.ts` the names refused. The
resolvers are checked weekly.

#### Domain WHOIS lookup

- **Page:** `/tools/whois/` (`src/pages/tools/whois.astro`)
- **Runs:** queries IANA and the domain's registry over RDAP
- **Logic:** `src/lib/rdap.ts`; tests in `tests/rdap.test.ts`
- **What it does:** registrar, registration and expiry dates, status, name servers and DNSSEC for
  a domain.

**How it works.**

1. **Input.** A domain, as a name, a URL or an email address, turned into its punycode form. It
   goes into the address bar.
2. **Finding the registry** (`domainServer` in `src/lib/rdap.ts`). IANA's RDAP list names the
   server for each TLD. Registries that run RDAP without listing it (.me, .io, .ch, .li) are in
   `UNLISTED_DOMAIN_RDAP`. The registered domain is the longest name the registry knows, tried
   longest first: `www.bbc.co.uk` is not registered, `bbc.co.uk` is, and `co.uk` is itself a
   domain at Nominet.
3. **Thin registries** such as .com answer only for the domain and point to the registrar's own
   RDAP server for the rest, which is asked next. Since a registry or registrar can be any of
   hundreds of servers, this page may contact any `https:` host.
4. **Output.** Registrar, dates (registered, updated, expires, with how long ago or ahead),
   status codes with what the common EPP statuses mean and which are a problem, name servers,
   DNSSEC, and contacts unless redacted, with the raw answer behind a toggle. A TLD without RDAP
   links to its registry's own lookup page where one is known, otherwise to IANA's entry.

**How it is tested.** `tests/rdap.test.ts` covers the bootstrap lookups with a made-up IANA list.
The registries in `UNLISTED_DOMAIN_RDAP` and IANA's lists are checked weekly.

**Not covered.** Registries without RDAP (DENIC for .de answers RDAP but without CORS, so a browser
cannot read it), and the port-43 WHOIS protocol, which a browser cannot speak.

#### Certificate decoder

- **Page:** `/tools/cert-decoder/` (`src/pages/tools/cert-decoder.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/x509.ts`; tests in `tests/x509.test.ts`
- **What it does:** decodes a pasted certificate, chain or CSR: names, validity, key and usage,
  and whether the chain is in the right order.

**How it works.**

1. **Input.** Pasted PEM text (one or more `-----BEGIN` blocks, or bare base64), or a file; a
   binary DER file is turned into PEM. Nothing is sent anywhere.
2. **Decoding** (`src/lib/x509.ts`). A small ASN.1 DER reader walks each certificate or CSR. Which
   one it is comes from its structure, not the PEM label, which is sometimes wrong. It reads the
   subject and issuer, validity, serial number, public key ("RSA 2048 bits", "ECDSA P-256",
   "Ed25519"), signature algorithm (SHA-1 and MD5 flagged as no longer trusted), and the
   extensions: subject alternative names, key usage, extended key usage, basic constraints, key
   identifiers, CRL and OCSP addresses, certificate policies, and SCTs. Extensions it has no
   decoder for are listed by name or number.
3. **Chain.** For several certificates, it works out the order they should be sent in (each one
   signed by the next, judged by subject, issuer and key identifiers), and says if the paste is
   in another order or has extras.
4. **Checks.** Expired or not yet valid, no subject alternative names (browsers ignore the common
   name), a weak signature algorithm, and an optional hostname checked against the names (`*`
   stands for exactly one whole first label, RFC 6125).
5. **Output.** Each certificate or CSR with its fields, SHA-256 and SHA-1 fingerprints (from the
   browser's own crypto), and the notes.

**How it is tested.** `tests/x509.test.ts` uses the sample certificates in `tests/fixtures/`: a
root, an intermediate, a leaf, an expired one and CSRs.

**Not covered.** The chain is ordered by names and key identifiers; then each signature is verified with
the browser’s own crypto (`verifySignature`), or “Not checked” for a key or algorithm the browser does not
offer. Whether a root is one that browsers trust is not checked. Revocation (CRL, OCSP) is not checked, as that would mean contacting the CA.

#### Email header analyzer

- **Page:** `/tools/headers/` (`src/pages/tools/headers.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/headers.ts`; tests in `tests/headers.test.ts`
- **What it does:** the servers an email passed through, the delay at each one, and its SPF, DKIM
  and DMARC results.

**How it works.**

1. **Input.** The pasted headers of an email; everything after the first blank line (the body) is
   ignored. Nothing is sent anywhere or put in the address bar.
2. **Reading** (`src/lib/headers.ts`). Folded lines are joined (RFC 5322), encoded words such as
   `=?UTF-8?Q?…?=` decoded, and each `Received` header read for the sending and receiving host,
   address, protocol, TLS version and time, in the shapes Gmail, Microsoft 365 and Postfix write.
3. **Analysis** (`analyzeHeaders`):
   - the hops, oldest first (Received headers are added on top), each with the time since the
     one before, so a delay stands out;
   - authentication from the topmost `Authentication-Results` only, as the receiving server added
     it; lower ones may be forged: SPF, DKIM and DMARC results, and each DKIM signature's domain
     and selector;
   - the sender's domain from the From address, never the display name, which phishing fills with
     a trusted address; Reply-To and Return-Path when they differ;
   - spam verdicts, such as Microsoft's spam confidence and bulk complaint levels.
4. **Output.** A summary, the authentication results, the hops with their delays, and the other
   headers. The page only displays what `analyzeHeaders` returns.

**How it is tested.** `tests/headers.test.ts` uses made-up headers in the shapes Gmail,
Microsoft 365 and Postfix write, and pins the page's example.

**Not covered.** It reads what the headers say; it does not look up DNS to check SPF or DKIM again.

### Operations

#### Packet capture builder

- **Page:** `/tools/capture/` (`src/pages/tools/capture.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/capture/`; tests in `tests/capture.test.ts`
- **What it does:** from one description of the traffic, the capture commands for Cisco IOS-XE,
  NX-OS and tcpdump, and the Wireshark filter, all matching the same packets.

**How it works.**

1. **Input.** One or more flows: protocol, source and destination (address or prefix, IPv4 or
   IPv6), ports, and one way or both, plus the capture settings (packet limit, duration). Each
   platform's own settings (interface or control plane, buffer, file location) are in its tab.
   Flows and settings go into the address bar (`state.ts` describes the form), since they are a
   few typed values, not a pasted config.
2. **Rules** (`rulesFor` in `src/lib/capture/build.ts`). Each flow becomes exact match rules, with
   the reverse direction added for two-way flows. Interface names, capture names and file
   locations go into commands the visitor pastes, some into a shell, so `checkSettings` is strict.
   Each error comes with the fields it is in (`wrong`), which the page marks.
3. **Outputs**, all matching exactly the same packets, written out in full rather than shortened
   to something looser:
   - **Cisco IOS-XE** (Embedded Packet Capture): an access list per address family and a capture
     each (a capture takes one filter), on an interface or the control plane, with buffer, limit,
     start, stop and export. Notes from the Catalyst 9300 guide name that switch. The IPv6 access
     list carries a note to check it, as Cisco's documents only show IPv4.
   - **Cisco NX-OS**: `ethanalyzer` on the inband interface for traffic to or from the switch, and
     for traffic through it a monitor session to `sup-eth0` with `ethanalyzer … mirror`, with the
     Wireshark filter as `display-filter`, exactly in the forms of Cisco's examples. Forms no
     Cisco document shows are "not offered", with the reason.
   - **tcpdump** on Linux, every group parenthesized, as tcpdump gives `and` and `or` the same
     precedence.
   - **Wireshark** display filter, written with `and` and `or` rather than `&&` and `||`, since
     `|` starts an output pipe on the NX-OS command line.

   The one known difference: an IOS access-list line with ports matches fragments after the
   first on their addresses alone, which tcpdump and Wireshark never do. The IOS-XE output says so.
4. **Examples.** `?example=simple` and `?example=complex`, from `state.ts`.

**How it is tested.** `tests/capture.test.ts` pins both examples and runs a random cross-check:
the IOS access list goes through the ACL analyzer's parser, and the tcpdump and Wireshark filters
through small evaluators in the test, and all must match the same packets.

**Not covered.** Commands follow Cisco's documents, not a device. Open NX-OS questions (a display
filter with `write`, `autostop` with a frame limit, VLAN tags on inband frames) are in AGENTS.md,
waiting for a test on a Nexus.

#### Packet decoder

- **Page:** `/tools/packet/` (`src/pages/tools/packet.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/packet.ts`, `hex-dump.ts`, `capture-file.ts`, `packet-time.ts`, `packet-explain.ts`, `packet-fields.ts`, `packet-map.ts`,
  `packet-examples.ts`, `packet-build.ts`, `packet-filter.ts` and `packet-pairs.ts`; tests in
  `tests/packet.test.ts`, `packet-explain.test.ts`, `packet-fields.test.ts`, `packet-map.test.ts`,
  `packet-examples.test.ts`, `packet-filter.test.ts` and `packet-pairs.test.ts`
- **What it does:** decodes a pcap file or the hex dump of a captured packet, header by header,
  and explains how the layers fit together, with an example exchange for each protocol.

**How it works.**

1. **Input.** A pcap or pcapng file (`readCaptureFile` in `src/lib/capture-file.ts`), which is turned into a hex dump in the
   box, or a pasted hex dump: Cisco monitor capture and ASA dumps, `tcpdump -x`, tshark and
   ethanalyzer, Wireshark's "copy as hex dump", or bare hex. Nothing is sent anywhere. At most
   200 packets; more is a job for Wireshark.
2. **Reading the dump** (`parseHexDump` in `src/lib/hex-dump.ts`). Lines are told apart: an offset,
   then hex groups, then perhaps the same bytes as text, which must not be read as data when it
   happens to look like hex. A heading can say where a packet starts ("starts at the IP header").
   Where a packet starts is otherwise detected, or chosen by the visitor (Ethernet, IP, or after
   a Linux "cooked" header). Hex run together on a line is read too. A
   packet's first line with no next offset to give its length is read as far as its groups are
   surely data (`sure`), so a packet on one long line is read whole. When a line holds fewer
   bytes than the next line's offset says, the result carries `short` (the line, its offset and
   the bytes missing) and the page names that line instead of decoding a packet with a gap. When
   nothing gives a line's length and hex is left after the bytes read, `isTextOf` compares it with
   those bytes: if it is not the same bytes as text, the result carries `unread` and the page
   asks for the bytes alone instead of cutting the packet unsaid. A
   dump under 14 bytes gets a quiet hint rather than an error.
3. **Decoding** (`decodePacket`), layer by layer from the outside in: Ethernet, 802.1Q VLAN,
   Cisco TrustSec, MPLS, LLC with STP, CDP, LLDP, LACP and the other slow protocols, ARP, IPv4 and
   IPv6, TCP (with the TLS server name from a ClientHello), UDP, ICMP and ICMPv6, GRE, ERSPAN
   (type I, which has no header, II and III), VXLAN (and the packet inside it), ESP, DNS and DHCP. Each layer is a list of named fields with
   their byte ranges; checksums are verified.
4. **Output.** One line per packet ("TCP 51514 → 443 [SYN]"), and when opened, its layers and
   fields beside the bytes, each row tinted by the layer it belongs to; pointing at a layer shows
   its bytes. Addresses link to the lookup tools.

5. **Explain** (`explain` in `src/lib/packet-explain.ts`). From a decoded
   packet and its bytes it builds the layers as nested envelopes (depth, header and payload
   bytes, outer, inner or quoted) and links between fields: the field that says what comes
   next, what each length and checksum covers (the pseudo-header included), fields that follow
   from one another (ARP and Ethernet addresses, multicast MACs, the solicited-node group, an
   ICMP error and the packet it quotes), and for a tunnel (VXLAN, GRE, ERSPAN, IP in IP) its
   ends, the VNI, the outer source port, TTL and DSCP, and the bytes it adds with the underlay
   MTU that needs. Each protocol's own fields are tied together too (`protocolLinks`): the
   reserved addresses that keep LACP, LLDP, STP and CDP on one link, a DNS answer's transaction
   ID and port, its section counts and name pointers, DHCP's magic cookie, client MAC,
   broadcast reply and server identifier, LACP's two states, LLDP and CDP items, the spanning
   tree's root and bridge IDs, the TCP handshake's numbers and MSS, a ping's identifier and
   data, and ESP's SPI and sequence number. It reads the fields it needs at their fixed offsets; the field names in each
   link match the decoder's, so the page can point at both the row and the bytes.
6. **Examples** (`src/lib/packet-examples.ts`). One short exchange per
   protocol (ARP, ping, neighbor discovery, traceroute, the two MTU errors, DHCP, DNS, a TCP
   handshake with a TLS client hello, VXLAN, GRE, ERSPAN, MPLS, ESP, RSTP, LLDP, LACP, CDP), in
   groups, each with what to look at. They are built field by field by `src/lib/packet-build.ts`,
   which computes lengths and checksums, with documentation addresses; `exampleDump` writes one
   as a hex dump for the box.
7. **The page.** One choice above the packets, Fields (the layers and the tinted bytes) or
   Explain, shows every opened packet that way; in Fields, "What each field is for" adds each
   field's `fieldNote` under its value, and a layer's name is a button that marks its bytes in
   the dump. Explain draws a map (`layoutMap` in
   `src/lib/packet-map.ts` places it, the page draws the SVG): a bar for the whole packet,
   numbered in bytes where each header starts, with arcs from each field that says what comes
   next to the header it names, and a row per layer, its header where its bytes are and a line
   for the bytes it carries ("carries N bytes" on the first row), named "inner" or "quoted"
   inside a tunnel or an ICMP error. A marked field is named with its value beside its row, a
   checksum with whether it is correct (`fieldLabel`, `placeBeside`); a length or checksum (`COVERS`) gets a bracket over the bytes
   it counts, with their size, and every other link an arc. Headers are to scale;
   data is drawn at most 48 bytes wide, and the key says so (the key's fixed part once above
   the packets as a drawn legend, a sample of the bar, a row, an arc and a bracket beside what
   each means, then how to use the map; what differs under each map). Map labels are 12px at
   every width. Under it the links' sentences, grouped by layer; an example's first packet opens
   with its first "what comes next" sentence marked; pointing at or tapping one marks its field and the bytes it covers, with
   an arc or a bracket, and a field on the map leads to its sentence (a row, elsewhere, to its layer's first). The map stays at the top of its
   packet while the sentences scroll, when it takes at most 60% of the window's height
   (`fitMap`, measured without what it gains while it sticks), naming its packet while
   it does, with a caption under it giving the chosen sentence's bytes and, when they are the field's
   number, how they read as it (`readAs`), or for a field that shares its bytes, the bits split
   into the fields they hold (`readBits` in `src/lib/packet-bits.ts`); a reply paired with its
   request by `relate` gets the request's own map beside its map (above it on a narrow screen,
   where the two never stay at the top), and, first among its sentences, those on the fields
   it repeats from it, swapped or the same (`mirror` in `src/lib/packet-mirror.ts`), each joining
   its fields in the two maps when marked; its headers whose sentences read word for word as in
   the request's are folded under "Explained as in packet n"; with no sentence chosen, each arc that says what comes
   next carries its field's name where it fits (`arcLabels`). The bar is broken where data is
   drawn shorter (`breaks`), and a length that counts bytes past the end of the packet
   (`beyond`), or a row cut short (`cut`), runs on dashed past the bar. A field on the map (on the bar, or in its row) leads to the
   sentence about it (`linkAt`): pointing at it shows its mark, a click marks it. One sentence per
   packet is a tab stop; arrow keys move between them, Enter marks and Escape clears, and the
   status line says which bytes were marked. In Fields a tunnel's layers say outer or inner,
   and a layer's hex and each value can be copied. Each layer ends with a closed "Every field" fold: each field's value and the
   decoder's note on it, then what the field is for (`fieldNote` in `src/lib/packet-fields.ts`,
   one table by layer and field name). The example picker, beside "Open a file" above the box, loads one into the box as a hex dump, sets `?example=`, shows
   what to look at and opens its packets in Explain; editing the box forgets it. An example or
   Clear that replaces the visitor's own text offers it back ("Back to your dump", "Undo
   clear") until the next edit, kept in the page only. The links to the capture builder and the ACL
   analyzer come first in a packet in Fields and after its sentences in Explain. Save as pcap
   (`writePcap`) writes the packets shown to a file, link type Ethernet or raw IP, with
   made-up times a millisecond apart, and says so; packets of both kinds say why they cannot
   be saved. A short status line, not the results, is read out to screen readers.

**How it is tested.** `tests/packet.test.ts` covers the dump formats, start detection, each
protocol decoder and the capture file readers. `tests/packet-explain.test.ts` pins the Explain
sentences on the example and on packets built field by field by `src/lib/packet-build.ts` (which
computes lengths and checksums, with documentation addresses), and checks on every cut-short
and randomly damaged version of them that each link names a real field, stays inside the
packet, and that a length's parts add up to what it covers; the examples are among those
packets. `tests/packet-fields.test.ts` reads the field names each decoder function writes from
`packet.ts` and fails for one without a note, and checks every field of the examples and of
damaged copies of them. `tests/packet-examples.test.ts` decodes
every example (each checksum correct, nothing flagged), pins what each packet is, and checks
each claim in its "what to look at" against the decoded fields.

**Display filter.** `src/lib/packet-filter.ts` reads a Wireshark display
filter (a subset of its syntax, the rest refused with the reason), says it back in plain words
(`describeFilter`) and tests it on a decoded packet (`testPacket`). Values are read from the
bytes at each header's offsets (`packetFacts`), and each match names its header, outer, inner
or quoted, with the roles from Explain (`layerRoles`). Where Wireshark would decode what this
decoder does not (a cut header other than TCP or UDP, whose fields are read as far as the bytes
go, a fragment's contents, UDP chosen by another port, DNS over TCP), the answer is "cannot
tell" with the reason. `!=` needs the field there, as in Wireshark (checked 2026-12-10). `tests/packet-filter.test.ts` covers the
syntax, the multi-header rules, the readings and a check that the decoder gives every field;
the capture builder's cross-check (`tests/capture.test.ts`) runs its Wireshark filter through
it on built packets. `DECODER_FIELDS` names the decoder's field for each match, so the Fields
view can mark its row.

On the page, the filter box sits above the packets once they are decoded. A filter that reads
applies as it is typed (an unreadable one shows its error and leaves the last one in force); the
reading and its notes sit under the box with a count. Packets that do not match are hidden, ones
it cannot tell about stay shown and say why, and a match in an inner or quoted header says which.
Opened in Fields, the matched fields are tinted. "Open all" and Save as pcap take only the packets
shown. The filter stays in the page: not in the address bar, not in storage. A closed "What the
display filter reads" fold lists the protocols, fields and operators, built from `FIELDS`.
A reading longer than `LONG_READING` characters, of a filter that is exactly some capture flows
(`filterFlows`, below), is said as those flows, one line each (`flowWords`), with the reading
itself in a closed fold, as it is the one exact in tunnels and ICMP errors.

**Hand-offs.** `src/lib/packet-handoff.ts` turns what the decoder shows into the capture
builder's flows, opened in a new tab as its `f` parameter (`captureLink`). `packetFlows` reads a
row's flow from the bytes: its addresses, protocol and both ports, both ways, never a port widened
to "any"; a tunnel's outer and inner headers each get a link, a header quoted in an ICMP error
none, and a fragment, a cut header or a protocol the builder does not take (GRE, ESP) gets a wider
flow with a note saying so. `filterFlows` turns a display filter into flows only when they catch
exactly the packets it matches with one IP header: protocols, address and port tests, `and` and
`or`; `not`, `!=`, layers, ranges of addresses and other fields are refused with the reason.
It reads the filter as boxes of family, protocol, prefixes and port sets, drops boxes another
contains and joins mirror pairs into two-way flows. The page says when packets matched in an
inner or quoted header, which a capture filter on a device does not read.
`tests/packet-handoff.test.ts` checks random filters against the capture builder's `captures()`
at every boundary, and that each example packet's flow catches the packet and its reply.

The other way, the capture builder's Wireshark tab links "Try this filter on a capture" to the
decoder with its flows as `f` (in a new tab). The decoder builds the filter from them with
`buildCapture`, as the builder does, puts it in the filter box, says so above the box until a
capture is decoded, and clears `f` from its address bar at once. A test turns random flows into
the builder's filter and back into flows with `filterFlows`, and checks both catch the same
packets; boxes that differ only in one port set are merged, so a flow with several ports comes
back as one.

A row's "Test against an ACL" opens the ACL analyzer in a new tab with one packet as `packet`
(`aclLink`; the format and its reader, `readTryPacket`, are in `src/lib/acl/packet-param.ts`):
protocol, addresses, ports and whether ACK or RST is set, or ICMP type and code, and the DSCP
(`dscp N` at the end; a link without it leaves the DSCP not known), from the bytes.
A tunnel offers the outer and the inner packet; a fragment, an IPv6 packet with extension
headers or a cut header gets no link, with the reason, as the packet test does not model them.
The analyzer clears `packet` from its address bar at once, says a packet is waiting, and fills
and runs the packet test under each access list of the packet's family whenever lists are
analyzed. The tests check the link both ways and that the ACL engine decides the example packets
as their bytes say. "Classify with a QoS policy" opens the QoS policy analyzer the same way
(`qosLink`), with the CoS added (`cos N`, or `cos untagged`): the priority of the outermost
802.1Q tag right after the Ethernet header, "untagged" when there is none, and left out when the
packet does not start with Ethernet or is the inner packet of a tunnel.

**Times and relations.** `readCaptureFile` reads each packet's time
(pcap in microseconds or nanoseconds by its magic number; pcapng in the interface's
`if_tsresol` unit, plus `if_tsoffset`), kept as nanoseconds since 1970 with the number of
digits the file gave (`Time`). `toHexDump` writes it into each packet's heading and
`parseHexDump` reads it back, so times survive edits to the box; `writePcap` keeps them, in
nanoseconds when any is finer than microseconds. `relate` in `src/lib/packet-pairs.ts` links a
reply to its request (ICMP and ICMPv6 echo, DNS over UDP, a TCP SYN and SYN-ACK, ARP, neighbor
discovery, DHCP) and an ICMP error to the packet it quotes, only when exactly one earlier
packet fits; `tests/packet-pairs.test.ts` pins the examples and the near misses that must stay
unlinked. Each row shows its time in seconds since the first packet (`formatSince`, with the
first packet's date and time once above the list) and its relation ("Reply to #n, 12.300 ms
later", `formatGap`), with a link to the other packet in the open row.

**Not covered.** Reassembly of TCP streams or IP fragments, and protocols beyond those listed.

#### Time zone converter

- **Page:** `/tools/time/` (`src/pages/tools/time.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/time.ts` and `src/lib/time-plan.ts`; tests in `tests/time.test.ts` and
  `tests/time-plan.test.ts`
- **What it does:** converts a log timestamp or Unix time between time zones, and plans a change
  window across sites on a 24-hour strip.

**How it works.**

1. **Input.** A timestamp typed or pasted from a log, or "now". The first timestamp in the text is
   read: ISO 8601, dates with the month as a word, numeric dates (read day first unless the
   second number can only be a day), syslog lines without a year (a date more than a day ahead is
   taken as last year's, and the hint names the year taken), and Unix time in seconds, milli-, micro- or nanoseconds, told apart by
   length. A time that names no zone is read as the first zone's time, and the hint offers the other
   listed zones to read it in instead (`readingPlace`, kept as `in` in the address bar); zone abbreviations seen in
   logs map to their most likely offsets. A range ("22:00–02:00", `splitRange`) also sets the
   window's length, counted in real time to the end's next clock time. Those used for more than one zone (`AMBIGUOUS`: CST,
   IST, BST, PST) are taken in their first meaning, and the hint names it and offers the others
   (kept as `as`). Then a list of zones, searched by zone or large city.
   While it shows now, the moment follows the clock: on each new minute and when the tab is shown
   again, keeping the strip's start and the focused button. The hint says so (`LIVE_HINT`), with
   "Keep this time", which puts the minute shown in the box, as a pick on the strip does. Text that cannot be read leaves the
   moment before it on the strip and in the results, dimmed, and the error says which time that is.
2. **Zone rules** (`src/lib/time.ts`). Offsets and daylight saving come from the browser's own
   time zone database through `Intl`; where it gives no short name, a few fixed-offset zones
   take the tz database's (`ZONE_ABBREVIATIONS`). A wall-clock time skipped when clocks go forward is moved
   on by the gap; one repeated when they go back gives the first of the two. `wallFit` says which
   of these a typed time is, and the hint under the box says so (with the offset to add for the
   second of a repeated time); a time picked in the repeated hour is written back with its
   offset, so the link keeps which one it is. `clockChanges` finds every change of a zone's offset
   in a span, read hourly and narrowed to the minute; `clockNotices` (`time-plan.ts`) words the
   changes from the start of the strip's day to a week after the moment or window, one note for
   zones that change together, and says how a window across a change runs by the clock, also
   when the change is at the window's very end, whose time is then read in the new offset.
3. **The strip** (`src/lib/time-plan.ts` holds the logic, the page draws). A 24-hour strip per zone
   from the first zone's midnight, or from its noon when the moment or window would end in the
   last hour of the day or past it (`stripStart`; a start already shown is kept while the window
   fits, so the strip does not move under the pointer), drawn as a timing diagram: the hours on top and, under them, a
   step trace read every quarter hour (high in working hours, half way early and late, low at
   night; working hours filled in a neutral ink on weekdays and hatched at weekends), so a zone at
   :30 or :45 steps where its own hours turn; that minute is written on the row's
   first hour ("18:30"), not in every cell. A clock
   change in the strip's day is an amber hairline on the zone's trace with the offset after it,
   or before it when a cursor would run through it (`spaceLabels`); the offset sits on the page's
   (or, inside the window, the band's) colour, so day lines pass behind it.
   With the 12-hour clock, am and pm show on a row's first hour and where they start. A hairline marks each
   new day, with its date ("Sat 5 Dec"), and each row's first hour has its date too. The window is two cursors, A and
   B, through every row (the lines stop short of each row's labels, so
   none runs through an hour), dragged in half-hour steps to plan a change window across sites (a single moment is one cursor
   at its exact time, while the pointer still takes the half hour it falls in); the
   controls above move by a day or half an hour or pick a date, the window's length comes from a
   list or is typed after "Other length…" (`parseLength`, half hours up to a day), and the strip's last row adds a
   zone. A row is the name with its buttons, the clock, then the zone's abbreviation and offsets
   with its distance from the first zone. When the strip fits its frame it is clipped rather than
   scrolled (`fit()`, run again on resize), so its first row, with the window's letters and
   length, is sticky while the page scrolls. The strip keeps its scroll position between drawings and scrolls the window into view
   when it is out of it (on a phone). Below 560px the timestamp box takes its own line, with Now and Copy link under it and a
   shorter placeholder, and each zone's name, clock and buttons sit on a
   line across the strip, pinned while its hours scroll under it, with the zone's abbreviation
   and offsets on the next line, so the hours take the whole width (the page redraws when the
   width crosses it); the tip right under the strip, before the legend, says "tap" on a touch screen, where a drag
   scrolls. A long name wraps rather than running under the buttons. Each zone after the first says how far it is from the
   first ("+4 h 30 m from Paris", never from UTC); hovering its abbreviation shows the zone's long
   name, which the results table also writes out. Zones are reordered by dragging a row's handle (it takes touch, so the strip still
   scrolls elsewhere) or with the arrow keys on it, Home and End too, or one place up or down with a
   row's arrows; the move is announced, and
   the top zone is the one whose day the strip shows, tagged "Reference zone". The date picker
   has the day written out beside it, as its numbers follow the browser's locale. A fold under the
   results lists the formats the box reads (the abbreviations from `ABBREVIATIONS`), and says
   that 08–17 working hours and Saturday-Sunday weekends are a convention to plan by. The clock change notes from `clockNotices`
   sit between the controls and the strip, amber with a full border; one that appears
   after the page has loaded is announced to screen readers, as is a zone removed. The day
   controls are built once, so a pressed button keeps the focus; after Remove the focus goes to
   the next zone's handle, or to the add box when one zone is left, and an Undo beside the add
   box puts the zone back until the list changes again; a change made on the strip offers an Undo
   there too, until the next change. The strip takes the keyboard focus: left and right move the
   moment or window by half an hour, with Shift they change its length. The text to copy is in
   the results only ("Copy as text" under the strip was dropped as a repeat).
4. **Output.** The moment in each zone, with its offset and abbreviation, and text to copy for
   each zone. Across a clock change each end of the window carries its own offset (`endTags`),
   in the table and in the copied text.
5. **Keeping it.** The text, window length, 12-hour clock, zones, the zone text without one is
   read in and the meaning of an ambiguous abbreviation go into the address bar, each left out when it is the default, so that link depends
   on who opens it (their own default zones and clock) and when (now, a year not given). "Copy
   link to this view", beside Now at the top, copies a link that does not (`shareParams`): the moment with its
   offset in the first zone (now becomes the minute shown), and the zones and clock always
   named. The
   list of zones and the clock choice are also kept in `localStorage`, so the next visit starts
   with them. On a first visit the list is the visitor's own zone and UTC. The own zone's city
   comes from the browser's languages (`languageZone`), else from the browser; on Windows, where
   that city can be another country's, the row is then "Local time" (`homePlace`). It is kept as
   `local` (`keepPlaces`) and worked out again on each visit, while links carry its zone and
   copied text its name ("Central European Time", `genericName`).

**How it is tested.** `tests/time.test.ts` covers parsing and daylight saving edges;
`tests/time-plan.test.ts` covers the zone list, the link, the window and the strip.

#### Markdown table editor

- **Page:** `/tools/markdown-table/` (`src/pages/tools/markdown-table.astro`)
- **Runs:** in the browser
- **Logic:** `src/lib/markdown/`; tests in `tests/markdown.test.ts`. The grid, the preview and the checks are drawn in
  `src/ui/markdown/`
- **What it does:** edits the tables of a Markdown text as a grid, shows the text as NetBox would, and names the lines that
  would not show as meant.

**How it works.**

1. **Input.** Any Markdown text, or cells copied from a spreadsheet, which become a table where they are pasted
   (`clipboardTable` and `insertBlock` in `table.ts`). Examples (`?example=simple`, `?example=complex`) are in `examples.ts`.
2. **Tables** (`table.ts`, `cells.ts`). `findTables` gives each table with its lines in the text, up to a line of text
   or another table right under it (`rowsEnd`). A line splits at each `|`
   that is not escaped and not in code, as in Python-Markdown. The edits (`addRow`, `moveColumn` and so on) return a new
   table, and `replaceTable` puts it in place of its own lines. `writeCell` escapes a `|` and a lone backtick, so that a
   cell stays one cell. "Line up the columns" pads the cells. `transpose`, `toggleBold` and `toggleNumbers` change the
   whole table; a cell that would not come out bold is left as it is.
3. **Preview** (`render.ts`). Follows NetBox: Python-Markdown with tables, fenced code, definition lists and `~~`, then
   NetBox's lists of allowed tags and link schemes. It gives a tree, which `preview.ts` turns into elements one by one.
   HTML tags other than `<br>` are shown as written, and images are named and not loaded.
4. **Checks** (`checks.ts`). Text right above or below a table, a line of dashes that is missing or does not fit, cells past
   the heading, lists with no blank line above or too small an indent, backticks and backslashes that change the cells,
   names in `<>` that disappear, code blocks that are not closed, plain web addresses and check boxes, which only GitHub
   makes links and boxes of, and lines with tabs that could be a table. Most have a fix; "Fix all" applies them one after the other.
5. **Undo** covers the box and the grid together, by button and by key, in the page's memory only. It shows the table and
   the row it changed (`changedPart` and `tableAt` in `table.ts`).

**How it is tested.** `scripts/markdown-fixture.py` ran NetBox's own code on about 300 texts, most of them random, and the
preview has to give the same structure (`tests/fixtures/markdown-netbox.json`). Random cells have to come back the same after
they were written and read, and a fix may never turn a table that shows into one that does not.

**Not covered.** Runs of four or more asterisks may show in another way. HTML is not applied, tables in quotes cannot be
opened in the grid, and texts over 200,000 characters are not read.

## Testing and automation

Run before every commit: `npm run check` (type-check), `npm test` (unit tests) and
`npm run build`. The GitHub Check workflow runs the same three on every push.

The tests fall into four kinds:

- **Engine tests**, one file per tool's logic (`tests/acl.test.ts`, `tests/mtu.test.ts` and so
  on). They use made-up inputs: documentation addresses and AS numbers, invented names. The
  analysis tools also have random cross-checks that compare every finding with a brute-force
  answer.
- **Site rules**: `csp.test.ts` (each page's security policy, and that every host a page names is
  allowed), `response-headers.test.ts` (`public/_headers`), `csp-headers.test.ts` (the policy headers), `structured.test.ts`, `og.test.ts`
  (preview images fit their layout), `featured.test.ts` (the home page's output rows match the
  engines), `architecture.test.ts` (every tool has a section in this file), `tokens.test.ts`
  (the colour tokens keep their contrast in both themes),
  `worker-client.test.ts`, `service.test.ts` and `dns-relay.test.ts`.
- **Vendor CVEs**: `cve-feed.test.ts` (the file's checks, and which pages may fetch it).
- **Live checks**: `tests/hosts-live.test.ts` (`npm run test:live`) and `tests/cve-live.test.ts`
  (`npm run test:cves`), skipped by `npm test` because they need the network.

Scheduled workflows:

- **Check outside hosts** (`.github/workflows/check-hosts.yml`), Mondays at 05:23 UTC: asks
  every outside service a real question and fails if an answer comes from, or redirects to, a
  host the tool's page does not allow, or if IANA's lists name a server IP WHOIS cannot reach. It
  also fails if the live `security.txt` is missing or has fewer than 90 days left. The
  crt.sh check is skipped, with the reason in the log, when crt.sh says it is too busy.
  A failure is retried after ten minutes; a second failure fails the run and GitHub emails it.
- **Check vendor CVEs** (`.github/workflows/check-cves.yml`), hourly, though GitHub starts
  scheduled runs hours late or skips some: fails if the vendor
  CVE list is unreadable or more than six hours behind, which is when the pages hide it. It reads
  `latest.txt`, a copy of the file that Bot fight mode lets GitHub's machines fetch; the check of
  `latest.json` itself is skipped there. Retried and emailed the same way.
- **Update MAC vendor list** (`.github/workflows/update-oui.yml`), on the 1st of each month:
  rebuilds `public/data/oui.txt` with `scripts/update-oui.mjs` and commits it if it changed,
  which deploys the site.
- **Update cloud ranges** (`.github/workflows/update-cloud-ranges.yml`), every day at 03:41 UTC:
  rebuilds the `*-ranges.txt` lists in `public/data/` with
  `scripts/update-cloud-ranges.mjs` and commits what changed, which deploys the site. If one
  list fails, the others are still committed and the run fails, so GitHub emails it.

## Adding a tool

1. Check it is worth building and does not overlap an existing tool (AGENTS.md, "Direction").
2. Put the logic in `src/lib/<tool>.ts` (or a folder), with tests in `tests/`. Use
   documentation addresses and made-up names in samples.
3. Add the page, `src/pages/tools/<name>.astro`, using the `Tool` layout. When its script draws
   more than a part or two, put each part in `src/ui/<tool>/`. Reuse the shared parts
   (`ConfigInput.astro`, `PlatformField.astro`, `worker-client.ts`, `dom.ts`) rather than
   copying from another page. Heavy work goes in a Web Worker.
4. Add the entry to `src/data/tools.ts`, in its group, with `lookup` and `connect` if it
   contacts any outside service, and an icon in `src/components/ToolIcon.astro` (not drawn on any page at present). Keep the
   title, `text`, `short` and `takes` (what the visitor gives it) within the lengths
   `tests/og.test.ts` and `tests/featured.test.ts` allow.
5. Add its section to this file under "The tools", and its notes to AGENTS.md.
6. Run the privacy check in AGENTS.md: the label, `connect` and the privacy page.
7. Run `npm run check`, `npm test` and `npm run build`, and look at the page in light and dark
   themes and at phone width.

## Runbook

**The weekly host check failed.** Open the failed run in GitHub Actions and read which service
and host failed. If a service now answers from or redirects to a new host, add the host to that
tool's `connect` in `src/data/tools.ts`, update the sample in `tests/hosts-live.test.ts` if
needed, and run `npm run test:live`. If the service was only down, run the workflow again by
hand from the Actions tab.

**The vendor CVE check failed.** The pages are showing the plain link instead of a CVE. Open
Lantern's Security view: it says when NVD last answered and what went wrong. If NVD is down, wait;
Lantern tries again on its own and catches up. If Lantern itself has stopped, look at its Worker's
logs in Cloudflare. If the message says Cloudflare's bot protection stopped the machine, the list
may be fine, and the check needs another way in.

**A visitor reports a blocked request.** The notice names the host. Same fix as above: add it to
`connect` if the service really moved there.

**Debugging the DNS relay.** Workers Logs are off on purpose. `npx wrangler tail` shows requests
to the live Worker as they happen, without storing them.

**Checking Cloudflare's injected scripts.** They appear only on the live site. After changing a
Cloudflare setting, look at the live page's HTML, not a local build.

**The MAC vendor list is stale.** Run the "Update MAC vendor list" workflow by hand, or locally
`npm run update:oui` and commit `public/data/oui.txt`.

**The cloud ranges are stale.** Run the "Update cloud ranges" workflow by hand, or locally
`npm run update:clouds` and commit the lists. If Azure fails, look first at whether
Microsoft's download page still links a `ServiceTags_Public_` file.

**Local development.** `npm install`, then `astro dev --background` (manage it with
`astro dev stop`, `status` and `logs`). The dev server does not run the Worker, so `/api/dns`
does not answer locally; the DNS tools use the resolvers directly.
