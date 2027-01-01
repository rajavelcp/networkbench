# Project notes

Decisions and conventions for networkbench.net that the code alone does not show. Read these before
changing the site, and update this file when one of them changes. How the site and each tool
work is explained in `ARCHITECTURE.md`; this file keeps the rules and the reasons for them.
What is still open (Cloudflare and DNS items, launch, device checks) is listed in `HANDOFF.md`;
keep that file, and strike items through with the date when done.

## Direction

- networkbench.net is growing, step by step, into a **Network Engineering Workbench** for network
  engineers, architects and automation engineers. Existing tools are kept and improved; the
  Tools page structure may change when that makes it clearer, as its own reviewable change.
- It must never become "another tools website" of the kind anyone can now generate with AI.
  Every new tool has to do something a generic calculator site or a chat answer cannot: a real
  engineering workflow, deterministic and tested output, behaviour faithful to Ansible or the
  vendor, structured multi-device output, live data or validation. Prefer 20 excellent tools to
  100 generic ones. Before proposing a tool, check it does not overlap an existing one
  (ip-whois, prefixes, vlsm, diff, and so on) and say what makes it worth building.
- Categories follow tools: do not add a tools group until there are tools to fill it.
- The workbench has its own domain and name, networkbench.net and "Network Bench" (decided
  2026-12-07, in place of waiting for outside use: the site was new, with few visitors, so it was
  the cheapest time to move). It moved from rajavel.dev into this repository (`networkbench`,
  with rajavel.dev's full history) and its own Worker; rajavel.dev's tool pages redirect here.
  Make changes here, not there. `SITE_NAME`,
  `SITE_DOMAIN` and `AUTHOR` in `src/consts.ts` hold the names: tab titles end in the name, the
  logo and preview images show the domain, and Rajavel is the author (footer, About page,
  structured data). The logo (2026-12-07, chosen from eight drawn options) is "networkbench"
  in the site's mono type and a green block cursor, drawn, not a character: a prompt waiting,
  and the square that ends a proof (the promise of the lead; the headline's, "never guess", until 2026-12-13). Since 2026-12-09 a "#" in `--faint` stands
  between them, so the name reads as a router's privileged-mode prompt, the one network
  engineers work at (chosen from four drawn options after a design critique found the
  plain cursor any developer tool's mark; ">" is every shell's too). It is fainter so the name
  stays the name, and hidden from screen readers like the block; under the pointer or the
  keyboard it takes the text colour, and with reduced motion, where the block does not blink,
  the block takes the accent (darker than `--led` in the light theme, lighter in the dark one). The favicon keeps "nb" and the
  block: "nb#" and the block blurred at 16px. At 1.15rem it stands a step above the
  links, as mono reads smaller than the sans at one size (0.95rem looked small). Below 30rem the name folds to "nb", so the
  links keep one row down to 320px. The link's name follows what is on screen (WCAG 2.5.3):
  "networkbench" on a wide screen, "nb (networkbench)" on a phone, from two spans swapped with
  `display: none` (2026-12-09: the letters had been hidden one span at a time, and Chrome then
  read the name in pieces, "n etwork b ench", which voice control could not match to "nb"). The block
  is solid and blinks only while the logo is hovered or focused, never on its own (WCAG 2.2.2)
  nor with reduced motion. The favicon (`public/favicon.svg`, from which the icons are
  rendered) is "nb" and the block on a dark tile; it replaced `R#`,
  whose R stood for Rajavel. The preview images still show the domain in their footer. Since
  2026-12-09 (from a design critique that found its drawn "n" and "b" touching and the 16px
  icon a grey smudge) its letters are IBM Plex Mono Bold outlines set as the header sets them,
  the block as tall as the header's but as wide as a letter (at 0.6em it outweighed "nb" in a
  tab), in the dark theme's colours (#171b19, #e4e7e3, #45b886).
  `npm run icons` (`scripts/icons.mjs`) renders the .ico and PNGs from it; the .ico's 16px image
  is drawn there pixel by pixel, one-pixel stems with open counters, so change it with the SVG.
  The SVG itself is not offered as an icon (2026-12-09): Firefox took it over every other icon
  and drew it blurred at 16px, while with the .ico (16, 32, 48) and the 192px PNG alone both
  Chrome and Firefox take the hand-drawn 16px image, checked in each browser's stored icons.
- Include IPv6 alongside IPv4 in every tool wherever possible, from the first milestone, not as
  a later addition.

## Site scope

- The nav is Tools, About and Contact (Contact added to the header on 2026-12-04; it is in the
  footer too). There is no blog or Writing section (removed until
  there is a real post), no Projects page, no CV, work history or certification lists (the
  Credly link on the About page covers those), and no visible email address (contact goes
  through the form).
- rajavel.me is Rajavel's personal site (background, certifications, contact); networkbench.net
  is the workbench (decided 2026-11-18 for rajavel.dev, carried over on 2026-12-07). Keep CV
  detail on rajavel.me. The workbench links to it as `LINKS.personal`, with `rel="me"`, on the
  home page and the About page, and as the Person's `url` and in its `sameAs`; not in the nav or
  the footer.
- The home page leads with the workbench (decided 2026-12-03): the headline "A workbench for
  network engineers" (2026-12-14, Rajavel's choice from three drawn options, after a critique:
  every headline before it was a promise about every tool, and each round of critique found a
  tool where it was not quite true and changed the lead, the descriptions, the card and the
  tool pages to match; a headline that says what the site is cannot become untrue, and the
  promise lives in the lead and the bench. "Network engineers" covers architects, Rajavel
  agreed; the card's footer names engineers, operators and students. Changing the headline
  touches only the headline: the h1, the tab title, `SITE_HEADLINE` and `SITE_DESCRIPTION`, not
  the lead, the tool pages or their tests. Before it: "Network tools that name their sources"
  (2026-12-13 and 14, singular the first day), "Network tools that answer from the source" for a
  few hours (read as source address or source code), and "Network tools that never guess" until
  2026-12-13 (said nothing of the everyday tools, and its "never" read as a challenge). Turned
  down: "Network tools. Verifiable answers." (the two-fragment form of generated landing pages),
  "Check a config before it reaches the router" (only the config tools, and NX-OS runs on
  switches) and "Network tools that say when they cannot prove an answer" (repeated the lead, and
  still a promise). It breaks "A workbench for / network engineers", balanced, up to 22ch), one paragraph, then the ACL analyzer running live on `HOME_ACL`
  (`src/lib/acl/examples.ts`), framed as one of the tools so the site does not read as an ACL
  site. The bench is drawn without a fill, between hairlines above and below (2026-12-08, from a
  design critique: the rounded grey panel had been the site's one card). Arcs join each line that never matches to the lines that take its traffic; the analyzer's
  own sentences (`explain`) are written at build time and update as the visitor edits. On a wide
  screen (72rem and up, ten findings at most) each sentence sits beside the code, level with its
  line or as near it as the sentences around it allow, with a hairline from the line to the
  sentence's row nearest it (a crowded run shares the rows around its lines, the first rising into
  the rows above, `stack` in `src/lib/stack.ts`, tests in `tests/stack.test.ts`; 2026-12-14, from
  a design critique: pushed down from the first, the sample's three sentences drifted past
  two rows at every desktop width and fell back to a list beside the wrong lines); the tags after the lines
  were dropped (2026-12-04, from two design critiques: on desktop the reasons had been for
  screen readers only). Beside the code the sentences carry no "seq N" (the leader shows the line;
  screen readers still hear it), and from 72rem the code starts at the text column's left edge,
  with only the arc gutter to its left. Past ten findings the sentences stay in a list, lines with
  the same sentence share one item, and the arcs become one bracket per line that takes traffic,
  with a tick at each line it takes it from. A sentence that would sit more than two rows from
  its line sends them back to the list as well, and on a phone (below 34rem) the brackets start
  past three findings, as the narrow gutter has no room for more arcs (2026-12-05). Right under the code come the actions: "Open the full
  analyzer" in the text color, with a muted ", with a longer sample and packets to test" after it,
  then Clear or Undo clear in one place and Restore the sample; the link's words never change, so
  nothing jumps when a button appears (2026-12-05, from a critique that found the link last and
  muted). "Runs in your browser" sits above the code, beside the green editing line, where a
  visitor decides whether to paste. From 72rem the actions sit under the sentences and the key
  under the code, by the arcs, both on the first screen; below it the sentences come right under
  the code, then the key (or a result with no line, which then sits right under the code), then
  the actions; the order is set in CSS, and the key has nothing to focus. A critique on 2026-12-08
  put the key first, as the arcs came some 450px above it on a phone; the third critique that day
  found the first finding pushed below the first screen, and Rajavel chose the findings first. The key, visible only while arcs are drawn (from 72rem it keeps its space otherwise, so
  nothing below it moves; below that it takes none, as the kept room left a blank screen's worth
  above the actions on a phone, 2026-12-14), has a drawn sample of each arc and says what they mean: solid red for a shadowed
  line, dashed amber for a redundant one (dashed so the two differ without color), and under them,
  with no arc, what "Not analyzed" means: the refusal the lead promises (2026-12-08). When a list
  has an unneeded line and another line that can be removed, a line under the key says to remove
  them one at a time (`ONE_AT_A_TIME` and `oneAtATime` in `src/lib/acl/words.ts`): an unneeded
  line relies on a later line that may go too. Each finding word, "rejected" and
  "not analyzed" included, links to the analyzer's "Findings" reference (`#findings`, which opens
  its fold, and explains each); its name is the word, then "what it means" (`aria-label`, 2026-12-14),
  as a list of links read "Shadowed." alone. From the 2026-12-13 critique (all 16 findings taken, Rajavel's
  choice): a line written without a sequence number gets the one the router gives it drawn after
  it as a comment ("! seq 20", `given-seq`, an overlay that is never part of the text), so a
  sentence's "seq 20" is found without counting lines (a `show running-config` ACL has none);
  the leader starts after it. The second comment line above the code never goes blank: it is the
  suggested edit, then says what state the box is in (`REMARK` and `boxState` in `words.ts`:
  edited, the visitor's own list, cleared with Undo clear, empty), no longer than the suggestion so
  the code never moves. After an edit that makes a shadowed or redundant line match, it says so
  ("! Edited: seq 30 and 40 now match", `nowMatch` and `nowMatching` in `words.ts`), and so does the
  status a screen reader hears, as the findings had just disappeared (2026-12-14); this replaced hiding the suggestion and keeping its room, which read as a
  layout bug. The box's edge is drawn round the code and its arcs only, not the comment lines,
  with room on the right of the longest line on a phone. The analyzer's sentences use curly quotes
  (`curly` in `explain`), and the missing object group's reason no longer repeats "not analyzed". A result about no line in particular (no finding, no list, an
  error) is said in the key's place under the code, never beside it. A list with no finding is
  said in the site's green, with the dot of "Runs in your browser": the one place the bench uses
  the green for a result. A green line above the code says it can be edited, a pasted list or a
  dropped text file (read in the page, sent nowhere) replaces it, and the empty box keeps a
  placeholder and says no finding or "no list" (2026-12-05). The box's edge is always drawn, in
  `--edge`, darker on hover, and the green line is 0.875rem (both 2026-12-14, from a critique that
  found the code read as a picture: the edge showed only on hover, and the line was 12.5px). A pasted list
  (`startsList` in `words.ts`) replaces the sample wherever the caret is, through the browser's
  undo, while a pasted single line joins it; the visitor's own text is never replaced on paste.
  On a touch screen the green line does not offer a dropped file. The suggested edit hides once
  the box is edited, keeping its room so the code does not move. The suggested edit, that line, the key and Clear are hidden
  without JavaScript, as the box then changes nothing. On a phone below 26rem the code shrinks so
  the sample fits from 390px across, but never below 11px: narrower screens scroll the long lines
  (2026-12-04, after a critique found 10px too small). The
  bench draws prefix-lists too, names the list when there are several, and says when a sequence
  number was given by the router. The link under the code opens a longer sample, never the visitor's
  own text, and says so in every state; "Restore the sample" and "Clear" replace the text
  through the browser's undo. After the visitor's own text is cleared, "Undo clear" brings it back
  until the next edit (kept in the page's memory only); after the sample is cleared, "Restore the
  sample" does that alone. The caret stays in the empty box. The box keeps `autocomplete="off"`, like the other paste boxes, so the
  browser never saves a pasted config in its session history; going Back shows the sample again
  (decided 2026-12-04). The intro is the headline and the lead alone (2026-12-08, from a
  design critique that found three tiers of prose before any code): above the code, in its
  type and a step fainter, two comment lines in the config's own form ("!" starts a comment on
  IOS-XE and NX-OS) name the analyzer and its sources without a link (the list below links to
  it; "! ACL analyzer, from Cisco's IOS-XE and NX-OS docs", `SOURCE_REMARK` in `words.ts`, no
  longer than the sample's longest line, since 2026-12-14: it had said "on this page", and the
  first tool on screen named no source) and suggest a first edit, pinned by `tests/home.test.ts`. They are outside the box, so they are never
  analyzed or edited. Then
  "What the tools print, and what they follow" (the eight tools in `src/data/featured.ts`, in its
  order). Each tool's name links to the tool, as on the tools index, with a sentence under it on
  what it does, in plain words a student can follow; beside them (under them on a phone) two or
  three rows of what the tool prints for its example (`home` picks them from `rows` in
  `featured.ts`, which `tests/featured.test.ts` pins; commands within `MAX_HOME_CODE` so each
  keeps to one line), the rows themselves linking to that example (underlined only on hover
  and focus since 2026-12-13, Rajavel's choice, as an underline under every row read as a page
  of links; the name is the link people see, and the rows carry a title saying they open the
  example. A line under the heading says once that the fainter lines are what the visitor gives
  a tool; the ACL analyzer's line stays in the text colour, as the analyzer prints it back with
  its finding. On a phone a long command wraps since 2026-12-25 (Rajavel's yes, issue 37), the rest
  hanging 4ch in so it does not read as another config line; it had scrolled on its own and faded at
  the edge, out of a keyboard's reach, as a box inside a link cannot be a tab stop of its own; an
  indent is drawn without the underline), then a "Follows …" line at the description's size, in `--muted` (2026-12-13: it had been the
  faintest text on the page, though it is the section's other half) (the name had opened the example until 2026-12-08, when a critique found it opened the tool
  on the index: one rule for both pages now). From 72rem the list reaches right as far as the
  bench's text so those lines fit. Decided 2026-12-08, from a design critique that found
  the list prose only and the most template-like part of the page; it replaced a separate "Open
  an example" link under each name (2026-12-05). An "Open this example" link under the rows came
  back and went the same day: the third critique found it repeated eight times, a template's
  rhythm, so the rows are the link. The line after the list links "N more tools", not "The tools
  page". The rows are drawn without a box, at the bench's
  size (0.9rem, 0.8rem on a phone) and in the text colour, as the output is what the list is for
  (2026-12-08); a verdict takes the text colour, not the green, which on the home page means only the bench's "no
  finding". Keep the sentence and the "Follows" line true, as they are claims about the tool; it
  names documents rather than their numbers, which stay on the tool's page. The eight sit under their group's name from `tools.ts`, written
  as a config comment as on the tools index, so a group's featured tools stay together in `featured.ts`
  (the build fails otherwise). Right after the bench, before the list, one line names and links
  the everyday tools (subnet, VLSM and MTU calculators, IP WHOIS, DNS, MAC, the certificate
  decoder), for the student or operator who came for one (2026-12-13: they had been named only at
  the page's end, some 3700px down on a phone). The packet decoder took the MTU calculator's place
  among the eight on 2026-12-13 (Rajavel's choice): with Explain, request and reply, the filter
  and its hand-offs it had become the deeper tool, and after the capture builder it shows capture
  then decode. Its rows are from the VXLAN example (the layers, then whole sentences of its
  Explain view, in order, pinned by the test), and the MTU calculator moved to the everyday line. Then, after the list, one sentence linking to `/tools/#all` that
  names some of the other tools (not those named above) (decided 2026-12-05, after a critique found the home page's
  second, bare list of every other tool repeated the tools index and became the page's end; it
  had been a plain link per tool under its group's name since 2026-12-03). The page ends on
  "Where the answers come from" ("What “never guess” means" until 2026-12-13) (2026-12-08, from a design critique that found the bio a
  personal site's ending), set apart by space, not a rule (the only hairlines across the text
  column are the footer's; the bench's frame a breakout): two short paragraphs of what the
  lead promises in practice (Cisco's documents followed, the tool saying it cannot prove an
  answer where they are silent; the random cross-checks and pinned samples). It no longer opens with "not
  analyzed", which the key says (2026-12-08). They are claims about the tools and
  their tests, so keep them true when either changes. They end with "Open the tools" (to
  `/tools/`, in the form of the bench's link, with how many there are), so a convinced visitor
  has a next step (2026-12-13). Then a smaller line about Rajavel with the profile links. The lead
  names the source of each kind of answer ("The config tools follow Cisco's IOS-XE and NX-OS
  documents, the lookups answer from the registries and resolvers they ask, and the calculators
  work from the arithmetic"; config tools first since 2026-12-14, as under a plain headline the
  first clause makes the first impression and the calculators are the commodity tools; 2026-12-13, so the claim holds for every tool and the first screen
  names the vendor; "the decoders from the RFCs" was left out, as they follow IEEE and X.509 too
  and each names its own under its title; its clause "each tool names its source on its page" was
  cut on 2026-12-14, once every tool page did, as it repeated the headline; it had said "Paste a config
  into a tool", and the green line above the code is now the one invitation to paste; IOS-XE and
  NX-OS never break at their hyphens, `.nobr`), and ends "When an answer cannot be proven, the
  tool says so" ("cannot be proven" kept on one line, `.nobr`, 2026-12-14):
  the promise is worded with "prove" on every page ("cannot be proven" on the home page, "cannot prove" elsewhere) (home, tools index, About, README), and "it
  says so" never breaks across lines (2026-12-13, from a design critique of the headline,
  Rajavel's choice). The lead is in `--text` at the site's 1.15rem, up to 38em wide. On a
  laptop's short screen (72rem and wider, under 56rem tall) the space above the bench is less,
  the h1 2.5rem and the lead 1.05rem across the full text column in three lines, so the code,
  the link and the key's first line reach a 1366x700 first screen. A 23-row datasheet and a stage-by-stage list were tried the same day and felt
  congested. `tests/home.test.ts` pins the sample's three findings and their wording: seq 25 uses an
  object group the paste does not hold, so the page also shows "Not analyzed" with its reason,
  as the lead's "When an answer cannot be proven, the tool says so" promises (added 2026-12-05). Background
  detail stays on the About page and rajavel.me.
  Its tab title is the headline, then the site's name ("A workbench for network engineers |
  Network Bench", `SITE_NAME`; a "|" since 2026-12-21, when Rajavel found the "·" in the tab
  title read as generated: no middle dot anywhere in the site's text, titles or labels; `SITE_HEADLINE` in `og.ts` draws it on the shared card), like every other page's, and `SITE_DESCRIPTION` leads with the headline (2026-12-14),
  then the tools, and names Rajavel after them (2026-12-04, in
  place of "Rajavel Pachamuthu · Network architect").
- Every tool page names its sources under its title (decided 2026-12-14, from a critique of the
  headline that found the subnet, VLSM, MTU and certificate decoder pages naming none, and the ACL
  analyzer no Cisco document): `source` in `tools.ts`, one sentence that the Tool layout puts
  after "Runs in your browser; nothing you enter is sent anywhere." (or the services a lookup tool
  queries), in the same line with its one icon (`ToolWhere.astro`'s slot). The build fails for a
  tool without one, and `tests/featured.test.ts` keeps it one sentence within `MAX_SOURCE` (120).
  Kept when the headline changed (2026-12-15, from a critique of the line, Rajavel's choice): it
  is where an engineer checks the lead's "follow Cisco's documents", and the home page, About and
  the tools index still promise it. It names documents, services or "the arithmetic" and nothing
  else: not what the tool does, not how it is tested (the home page's closing section says that),
  not "nothing is looked up" (the label before it says so); on a lookup tool only what the label
  has not named (the location being MaxMind's, how SPF and DMARC are read). It starts with
  "Follows", "Works from" or "Answers". Where the page has its own section on its sources
  (`sourceRef`: the "Based on" sections of the route policy, best-path and OSPF tools, where
  "not a test on a router" is said; the QoS checks; the capture builder's "What to know") the
  sentence links to it, in the line's colour with the underline, and the layout's script opens
  the closed reference on the click and on arrival; a test checks the page has the id. The
  "Runs in your browser" sentence was shortened then (it also said the security policy stops the
  page contacting other sites; `/privacy/` says that). Keep the line true, like `lookup`, and
  update it with the page's own section. The home page's closing section, the "Follows …" lines
  in `featured.ts`, the tools index lead and the About page all rest on it.
- Every tool page ends with "Sources" (links to the exact documents, if any), then "Report a wrong answer"
  (2026-12-24, Rajavel's choice, to make the site easier to trust). The links are in
  `src/data/sources.ts` (tests in `tests/sources.test.ts`); list only what the tool was written
  from, at the release that was read. No "last checked" date: nobody rechecks on a schedule, so it
  would only go stale. Nothing may suggest a tool was tested on a device, as there is no lab. The
  report link carries the page's path only (`wrong`, read by `wrongAnswerMessage` in
  `contact.ts`), never what the visitor entered, and `/privacy/` says so.
- "How to check", beside "nothing you enter is sent anywhere", opens `/privacy/#check`: a tool still
  answers with the network off. The config tools load their worker on first use, so the steps
  press an example button first; keep that step, or load the workers with the page.
- Config remediation's in-place rules for users and vty lines come from Ansible and hier_config as
  well as Cisco, so its source line, the home page and About do not say Cisco alone.
- `/changes/` ("What changed", `src/pages/changes.astro`, 2026-12-21, Rajavel's choice) lists new
  tools and changes a visitor would notice, newest first, by month, so the site shows a person
  keeps it. It is linked from a sentence on the About page and, since 2026-12-21
  (Rajavel's choice), from the footer (and from the tools index lead until 2026-12-25). Each entry's date comes from its commit or a dated note
  here; small fixes are left out, and an entry about a reading not yet checked on a device says
  so. Add an entry when a tool is added or changes in a way a visitor would notice.
  A wrong answer a tool gave is always listed, however small (2026-12-24), but since 2026-12-25
  (Rajavel's choice, as more than a dozen long entries for one day read like a bug tracker) in
  "Corrections" under the months: one entry per tool, what was wrong and what to check in two or three
  plain sentences, with links to the pull requests for the details. A new correction is worked
  into its tool's entry, not added beside it. Say it plainly when a result could cut off access,
  lose configuration or show a secret, and keep the lead's link to the section.
  Since 2026-12-29 (from a critique of the whole site, Rajavel's choice) the entries are in
  `src/data/corrections.ts` and show on the tool's own page too: in full above "Report a wrong
  answer" and, for one with `urgent`, as a line right under the title. `urgent` is for an answer that
  could cut off access, lose configuration, remove a needed line or show a secret, not for every one. An entry about several
  tools lists them in `tools` and shows on each (2027-01-01: the one on other platforms' pastes had shown on none).
- The footer holds only What changed, Contact, Privacy and Source code (What changed added 2026-12-21,
  Source code, the public repository, 2026-12-24, Rajavel's ask). Profile links (rajavel.me, LinkedIn, GitHub,
  Credly, Bluesky) are on the About page; the home page keeps rajavel.me, LinkedIn, GitHub and
  Bluesky with `rel="me"`, since profiles link to the home page and identity checks look there
  (decided 2026-11-15).
- The site is in use (2026-12-24: people already use it) and is not announced:
  there is no launch date. So it counts as launched: a renamed or
  removed URL needs a redirect in `public/_redirects`, and every internal link is updated too.

## Tools index

- `/tools/` (`src/pages/tools/index.astro`) is the directory: the heading, a two-sentence lead,
  the search, then "All tools" with every tool (decided 2026-12-08, from the second design
  critique of that day, Rajavel's choice: the "Start here" tabs above it, one of the eight
  featured tools at a time with a piece of its output, had made search, tabs and category chips
  three ways to find a tool, and the eight showed on the home page as well). The eight in
  `src/data/featured.ts` keep their row, with one line of what the tool prints for its example
  after the word "prints" (`listed` in `featured.ts`, a row of its pinned sample, at most
  `MAX_LISTED` characters), the line itself linking to that example (2026-12-08, from the third
  critique, Rajavel's choice: the list had shown nothing a tool prints, and an "Example" link on
  8 of 23 rows read as unfinished). The other tools have no such line: five answer from live
  services, and the rest have no example that opens from a link, so there is nothing to pin. The
  name opens the tool on both pages. The
  samples in `featured.ts` are what the tool prints for that example, and `tests/featured.test.ts`
  runs each example through the tool's engine and compares word for word, so update a sample
  together with its example or engine. A finding's wording is the tool's own message where there
  is one; never show output a tool does not print. A message the test must reach lives in
  `src/lib/`, not the page's script (the ACL analyzer's sentences are in `src/lib/acl/words.ts`
  for this).
- "All tools" is a heading for screen readers and the `#all` link only (it reads "Matching tools"
  while a search or category is on): the small uppercase label it had been, the site's only one,
  was dropped on 2026-12-08, when the third critique found it the last stock-template mark and a
  repeat of the h1; the chips and the list name themselves. Group names on the index and the home
  page and form legends (`.tool legend` in `tools.css`) are sentence case. Group names on both
  pages are config comments: mono, `--text` at 0.88rem and weight 500 since 2026-12-25
  (Rajavel's choice, the same on both pages; `--faint` before), after a drawn "! " (CSS `content` with empty
  alternative text, so it is not read), like the two comment lines above the home page's code
  (2026-12-08, from the second critique of that day, Rajavel's choice from three options: the
  frame had nothing of the bench in it). Section headings and body text stay in the sans.
- Under it, every tool in two columns with its `short` line from `tools.ts` (at most
  `MAX_SHORT` characters, so it stays on one line at full width; between 34rem and about 46rem
  some wrap), then what the visitor gives the tool, in mono after a visible "takes" (`takes` in
  `tools.ts`, at most `MAX_TAKES` characters, matched by the search; 2026-12-08, Rajavel's
  choice over platform tags, as the plain name-and-line row was the generic directory row; the
  word was shown after the third critique found the bare line cryptic), and a "queries" line on the
  tools that look things up. Keep `takes` true: it is a claim about what the tool accepts. No
  arrow joins "takes" and "prints": the two words, aligned, carry it.
  Tools that run in the browser carry no label there (2026-12-03, when 18 repeated labels hid the
  five that query); a paragraph under the category buttons, next to the labels it explains, says
  once, in one sentence, that the ones that look things up (counted from `tools.ts`) are marked
  “queries” and send only the query, and the rest run only in the browser (2026-12-05; one
  sentence since the third critique of 2026-12-08, so the list starts higher; moved from above the search on 2026-12-08, so the search comes sooner on a phone;
  hidden while a search or category is on; the CSP and relay detail is on `/privacy/`). The lead
  under the heading is two sentences (a third linked `/changes/` from 2026-12-21 to 2026-12-25) and carries the home page's claim, for visitors who arrive
  from search: each tool names its sources, and says so where it cannot prove an answer ("I develop
  these tools as my own project, for problems I have encountered on data center, WAN and cloud
  networks. Each names its sources, and where it cannot prove an answer, it says so.", so the claim is not read as about the networks; the same
  words as the home page and About page, 2026-12-13: it had read "from my own engineering work",
  which sounded as if the tools came out of an employer's work); the list of categories after it was cut on 2026-12-08, as the list shows them. The category
  buttons sit right above the list, as they filter only the list; the search stays at the
  top (2026-12-05). A search or a category shows full descriptions, a step under the name in
  `--muted` (2026-12-08: at body size they had outweighed it). A category chip shows its group's short
  `label` at every width (2026-12-08, so the chips keep to one row on a wide screen); it comes
  first in the button, with the full name after it hidden on screen but not from assistive tech,
  so the name voice control hears starts with the text on screen (WCAG 2.5.3). While a search is
  typed, a chip with no match is faint and dashed, at its size, its "0" kept for screen readers only. The groups in `tools.ts` are in the
  index's order, the workbench groups first, and featured tools within a group in
  `featured.ts`'s order. On a phone the chips take two rows. Three groups were renamed on 2026-12-08, from the third
  critique: "Addressing" to "Subnets and prefixes" and "IP and network" to "Addresses and ASNs"
  (the short "IP" chip had read as the place for a subnet calculator), and "Design" to "Network
  design" (it read as visual design). The subnet and prefix calculators keep "addressing" in their
  keywords. The `c` in an old link names the old title and now opens all tools.
- Since 2026-12-25 (from a design critique after Rajavel found the page congested; all nine
  findings taken, Rajavel's choice), the whole list shows each tool's name and `short` line only,
  plus "queries" on the tools that query, as that is a privacy statement. "takes" and "prints"
  show once a search or a category is on, which replaces the 2026-12-08 choice to show them in
  every row: with 28 tools they were nearly half the list's lines. The search still matches
  `takes`. Rows stand further apart than the lines inside them, group headings are `--text` at
  weight 500, and the detail lines are 0.82rem. The fourth group starts the right column (14
  tools on the left, 15 on the right since 2026-12-27), so check that split when a tool or group is added. One column below 46rem.
  The lead no longer links `/changes/` (the footer and About do), and the vendor CVE line is
  under the list. "Show all tools" shows only while searching, as the "All" chip does the same
  for a category. A search for vendor CVEs that finds no tool links to `/advisories/`
  (`namesAdvisories`).
- The search matches stems at the start of words, never inside one (`src/lib/tool-search.ts`,
  2026-12-05: "ssl" had found "access-list" and "nat" "alternative"). A word with hyphens, dots
  or underscores counts joined and in its parts, so "nxos", "nx os", "vlans", "acls" and
  "subnetting" work. When a search for what a tool produces finds nothing ("playbook", "ospf"),
  add the word to its `keywords`. Tools that take both families carry "ipv4 ipv6" in `keywords`.
  A search for another vendor with no match says the configuration tools follow Cisco IOS-XE and
  NX-OS. A chip's hover darkens its edge and text only; the accent and tint mean chosen. While a
  search is typed, each chip shows how many of its group's tools match (on the chosen chip in its
  accent, as `--faint` on the tint was 4.2:1; a chip with none is faint and dashed, still a
  button, 2026-12-08), the tool Enter opens
  carries an "Enter" key label (not on touch screens), and the status line says which tool that
  is. With no match outside a category, the message ends with a link to the contact form, which
  carries nothing of the search (2026-12-05), or, for a slip of the keys, names the nearest tool
  instead ("subent": `nearest`, 2026-12-24). It never lists near matches as if they had matched.
  The counts take their room from the chips' own padding, so the row keeps its height while typing.
- From the 2026-12-13 critique (all 16 findings taken, Rajavel's choice): while a search is
  typed the matches are one list, best first, each naming its group (`score` and `searchFields`
  in `tool-search.ts`: title, then short line and takes, description, keywords and group, and
  last the services a tool queries; "dns" had opened My IP, which queries Cloudflare DNS, and
  "bgp" the ACL analyzer). Groups stay when only a category is chosen, without the heading the
  chip already names. Enter acts only once a word is typed and not while an input method is
  composing, opens a new tab with Ctrl, Cmd or Shift, and its key label sits level with the
  name, out of the link's name. The down arrow goes from the search to the list, up and down
  move along it. A search with no match offers "Clear the search" (a touch screen has no
  Escape) and is read out in full; the other-vendor note shows above the matches too ("asa"
  finds the packet decoder). Spent chips keep their size. The services a tool queries are a
  "queries" line beside "takes" and "prints", not the globe label (the privacy paragraph says
  “queries” line). Group headings were `--muted` on the index, `--text` since 2026-12-25 (the home page's too; they had stayed `--faint`,
  like the comment lines above its code). The ACL analyzer's line on the index is the config line
  with its finding's word ("Redundant") after it, as on its page: the note alone said "its
  traffic" of nothing. Four short lines lost an acronym for plain words.
- The ACL analyzer's featured rows come from its complex example, so they do not repeat the home
  bench; its notes start with the finding's word, so they differ by more than color (2026-12-05).
- Warning and failure text everywhere uses `--warn` and `--bad` from `global.css` (light and
  dark values, at least 4.5:1 on the page, code and badge backgrounds), never a hex in the page.
  Stripes and bars use `--mark-warn` and `--mark-bad` (at least 3:1 on the page and code
  backgrounds; the light amber was darkened for this on 2026-11-21, and the dark theme got its own
  lighter `--mark-bad`, #e5714f (#e5775c since 2026-12-08), on 2026-12-04, as the shared red was 3.40:1 there against amber's
  7.25:1). Light `--warn` became #8c5800 the same day, a clearer amber than the olive #836000 at
  slightly more contrast. Backgrounds mixed from
  them (badges, notes, marked lines) use `--tint-warn` and `--tint-bad`, which kept the old
  colours so the text on them keeps its contrast.
- `--faint` is text, not decoration: it carries the "Runs in your browser" labels, remarks,
  breadcrumbs and every placeholder (set once in `global.css` on 2026-12-05; the browser's own
  grey was 4.2:1), so it keeps 4.5:1 on the page and code backgrounds in both themes (raised from
  2.9:1 on 2026-12-03, and in the light theme from #686d73, 4.46:1 on the code background, to
  #666b71 on 2026-12-04). It now sits close to `--muted` in the light theme; that is accepted.
- Field edges use `--field-edge` (#7e8b85 light, #616b66 dark: at least 3:1 on the page and
  code backgrounds, WCAG 1.4.11), never `--rule`, which only divides and is about 1.2:1: an
  empty field's border is its only outline (2026-12-05, from the contact page critique). Hover
  darkens it to `--muted`; focus is the accent. The tool inputs in `tools.css`, the contact form
  and the playground's editors use it.
- `tests/tokens.test.ts` (2026-12-09) checks these contrasts in both themes from `global.css`:
  text tokens at 4.5:1 and marks and field edges at 3:1 on the page and code backgrounds, and
  `--led` (the logo's block, the header's current-page underline) at 3:1 on the page, where light
  `--led` has little room (3.06:1). Add a token there when a rule here starts covering it.
- Link underlines are the accent at 75% (55% until 2026-12-04, which was 2.38:1 on the light
  page), so they keep 3:1 on the page and code backgrounds in both themes.
- Every link, button and checkbox label is at least 24px tall to tap (WCAG 2.5.8, 2026-12-03),
  from vertical padding: on an inline link it adds to what can be clicked without moving the
  text; links in lists and the breadcrumb are inline blocks with padding. Check new controls
  against this; the visible text does not grow. Icons in buttons are drawn SVG (the blocked
  notice's close, the time zone strip's remove, up, down and drag handle, its day arrows), not
  characters such as × or ↑.
- Code boxes use text under 16px to fit a config's lines, which makes iOS zoom the page when
  one gets focus. `BaseHead.astro` adds `maximum-scale=1` to the viewport on iOS only (since
  iOS 10 it does not stop pinch zoom there); never set it for other systems, where it blocks
  zoom (2026-12-05, not yet tried on an iPhone). On the home page, text in the demo keeps 12px
  from a phone's right edge; the arcs' side gives up the room, so the sample still fits at 390px.
- Paragraphs are capped at `38em` (about 85 characters at any font size), so the smaller print
  under a tool does not run the full column; a paragraph drawn as a box (`.tool .note`) keeps
  the full width (2026-12-05). The Tool layout keeps a hyphenated word in a title whole
  ("best-path") and evens a title's lines (`text-wrap: balance`, 2026-12-08); the home headline
  is balanced too, up to 22ch (2026-12-13). The config compare tool's added and removed lines use `--led` and `--tint-bad`
  for tints and `--accent` and `--bad` for the signs, not hex.
- The light theme's background, code and rule colours carry a faint green, like the dark theme's
  (2026-11-23, in place of near-white), at the accent's hue (moved from a yellow-green on
  2026-12-05, same lightness, so every contrast stayed within 0.01). Accent, `--warn` and `--bad` were darkened a touch with it
  so their text keeps 4.5:1 on the badges and green highlights mixed from them.
- The dark theme is a green-grey graphite (`--bg` #171b19, `--code-bg` #202522) lifted off the
  near-black #111312, with a calmer green (`--accent` #6cc6a0 in place of the mint #5fd0a0) and
  the rest moved with them (2026-12-08, from a design critique: mint on near-black was the
  stock terminal look, and the light theme's paper had no counterpart). Every rule in this file
  was checked for it: text, `--muted`, `--faint`, accent, `--warn` and `--bad` at 4.5:1 on the
  page and code backgrounds and on the accent and tint mixes; marks, field edges and link
  underlines at 3:1 (tightest: `--field-edge` on code, 3.22:1). The preview images (`og.ts`) and the
  favicon took these colours on 2026-12-09.
- It has to stay short and must not look generated: the site's own type, one green and hairline
  rules, no cards with code boxes, badges, side stripes or arrows. No page draws the tool icons
  (`ToolIcon.astro`): the "All tools" rows lost theirs on 2026-12-08, from a design critique
  that found a glyph per row the mark of a generated directory, repeating what the names say, and
  the Start here tabs that kept them went the same day. Before that they were plain glyphs in
  `--muted`, green only on the chosen tab and under the pointer (2026-12-05; 23 green glyphs had
  made it decoration). Toggle chips (`.chip` in `global.css`, on every page) are square with a
  hairline edge, like the buttons and key labels, since 2026-12-08; they had been rounded pills,
  the one shape outside the hairline system. While a search or a
  category is on, a line says how many tools are shown, with "Show all tools"; with no match in a
  category, the message names it and offers "Search every category". A card grid of every tool was
  tried and was too long; so was a full-width row per featured tool.

## Writing style

These apply to prose on the site: page intros, tool descriptions, explanations.

- No contractions: "I will", "do not", "there is". Possessives ("the registry's") are fine.
  Short UI strings in tools were not part of this rule; ask before rewriting those.
- US spelling ("data center", "analyze"), and "Infrastructure as Code" capitalized.
- Plain and first person, in Rajavel's voice. Avoid phrasing that sounds templated or AI-written.
- Tool titles are in sentence case ("Network automation playground").

## Vendor CVEs

- A line under the intro of the home page and under the list of the tools index (under its intro
  too until 2026-12-25), and nowhere else, shows the newest
  CVE from a public file my Lantern app writes: "Latest advisory:", the CVE, the product, why it is
  listed, and "See all" to `/advisories/` (2026-12-21, Rajavel's choice). It stood above the
  headline until 2026-12-23, where it read as the headline's subtitle, had no label, and its red
  "Exploited" drew the eye first; Rajavel chose this place from two drawn options. "Exploited" is
  bold, not red. Lantern owns the file's contract; a breaking change there bumps `version`.
- The list must be kept updated or it is not worth having (Rajavel, 2026-12-26). So the file is dated
  by how far NVD has been read, and "Check vendor CVEs" emails when it falls six hours behind.
- When the file fails, is empty or is more than six hours old, the line is a plain link, "Network
  vendor advisories", the same as without JavaScript (Rajavel's choice over an empty line): an old
  CVE must never pass for current, and nothing on the page moves.
- The home page runs the ACL analyzer on pasted lists, and its policy now allows
  `data.networkbench.net` as well as this site. Rajavel accepted that; do not add another host there.
- The list page keeps NVD's notice word for word as its terms ask ("This product uses the NVD API but
  is not endorsed or certified by the NVD.", read 2026-12-21), the sources, and the note that the
  list is not complete and vendors' own advisories are the authority.
- `/advisories/` is not a tool (it takes no input), so it is not in `tools.ts` or any tool count.

## Privacy model

- Every tool in `src/data/tools.ts` either has a `lookup` field naming the outside services it
  queries, or runs only in the browser. `lookup` drives the label under the tool's title ("Runs in
  your browser" or "Sends only your query to …", or with `own`, for the two tools that look up the
  visitor's own address when they open, "Asks … about your own address") and the "queries" line on the tools index. A tool with a `lookup` also lists
  the hosts it may reach in `connect`. Every tool page gets the same Content-Security-Policy
  (`src/lib/csp.ts`): it may contact this site and its `connect` hosts only. A tool without
  `connect` gets `LOCAL_ONLY_CSP`, and so does every other page: `Base.astro` gives any page
  without its own policy `cspFor()`, so a new page is covered by default. There are two
  exceptions. The home page, the tools index and `/advisories/` may fetch the file of vendor CVEs
  (`CVE_FEED_CSP`, see "Vendor CVEs" below). The contact page (`CONTACT_CSP`): it may also send to Web3Forms, by fetch and, without
  JavaScript, as a form post that Web3Forms redirects back to `/contact/sent/`.
  As the one page that sends what is typed, it says so (2026-12-05, from a design
  critique): a hint above Message asks what a tool report should hold and to remove passwords,
  keys and real addresses first, a line under the button says Web3Forms delivers the message
  (linking to `/privacy/#contact-form`; keep it true with that section), and a `<noscript>`
  line says sending then opens a Web3Forms page. Its hints sit outside their labels, joined by
  `aria-describedby`, so they are not part of the field's name, and its failure notice uses
  `--mark-bad` and `--tint-bad` with a full border, like `BlockedNotice`, not a side stripe. The sent page says Web3Forms passed the message
  on, not that it is in the inbox. Its checks and words are in `src/lib/contact.ts` (tests in
  `tests/contact.test.ts`): with JavaScript the page checks the fields itself, focusing the first
  one wrong, and the button uses `aria-disabled` while sending, so it keeps the focus. A failed
  send says Web3Forms' own reason or what the browser saw (`describeFailure`), never blames the
  visitor, and says the message is still in the form. A blocked-request notice opens the form
  with the page and the hosts in the URL (only a listed tool and real host names become text), and
  the page clears them from the address bar; `/privacy/` says so (2026-12-05).
  The policy is a `<meta>` tag, and the build copies it into `dist/_headers` as a response
  header with `frame-ancestors 'none'` (`src/lib/csp-headers.ts`, added 2026-11-30). Never set
  `Content-Security-Policy` for pages in `public/_headers`: Cloudflare merges matching rules,
  and a second policy would be enforced as well, blocking the lookup tools.
  The Tool layout fails the build for a tool page missing from
  `tools.ts`, or with a `lookup` but no `connect` (or the reverse). Policy tests: `tests/csp.test.ts`.
- Adding an outside call to a tool means adding its host to `connect` (and a `lookup` for a local
  tool); otherwise the browser blocks it. The tests check that each fixed host a page's script
  names is allowed.
- Fixed host lists for My IP, DNS lookup and IP WHOIS. Domain
  WHOIS and the domain health check allow any `https:` host, because a domain's registry can be
  any of hundreds of servers in IANA's list, and they also ask the registrar's RDAP server the
  registry names; the rest of the policy still applies to them. A fixed list was looked at on
  2026-11-30 and does not fit: IANA's 379 hosts are about 9,100 characters, Cloudflare reads
  2,000 a line of `_headers`, and registrars are not in IANA's list.
- IP WHOIS looks up the visitor's own address when opened without `?q=` (RIPEstat
  `whats-my-ip`, on a host it already uses), with a hint under the input saying so, and keeps that address out of
  the URL. The privacy page says so; a tool that starts querying on load must be named there too.
- Domain WHOIS and the health check find a TLD's RDAP server with `domainServer()` in
  `src/lib/rdap.ts`: IANA's list first, then `UNLISTED_DOMAIN_RDAP`, registries that run RDAP
  without listing it at IANA (.me and .io at Identity Digital, .ch and .li at SWITCH, checked
  2026-11-16). Add one only if it is the registry's own server, sends CORS headers and returns 404
  for unknown names, with a sample domain in `tests/hosts-live.test.ts`. DENIC (.de) answers but
  without CORS, so it would need a relay through the Worker; not done.
- IP WHOIS: the regional registries redirect some queries (ARIN to the others, LACNIC to
  `rdap.registro.br`, APNIC to JPNIC, KRNIC, TWNIC, IDNIC under `*.rdap.apnic.net`). Do not narrow
  `REGIONAL_REGISTRIES` to the five registries in IANA's list: those lookups would break.
- A blocked request shows a notice naming the host (`BlockedNotice.astro`) and asks the visitor
  to report it. When more than one service redirects at once it suggests a browser extension or
  the network first (2026-12-15). It reacts only to violations of an enforced policy
  (`disposition`): the same day Cloudflare served some visits a report-only policy of its own
  (reporting to `csp-reporting.cloudflare.com`, not seen from curl), whose reports for allowed
  hosts had shown as three blocked redirects while every request succeeded. The weekly "Check outside hosts" workflow (`npm run test:live`,
  `tests/hosts-live.test.ts`) queries every service, follows each redirect and checks IANA's
  lists, and GitHub emails a failed run. When it fails, update `connect` and the samples.
- A failed request to an outside service names the service and what the browser saw
  (`fetchJson`, `fetchText` and `describeFailure` in `src/lib/service.ts`, tests in
  `tests/service.test.ts`): no answer in time, no connection, or an HTTP error. Only an HTTP 5xx
  says the service itself has problems; no connection may be an extension blocking it, so never
  blame the service for that. Show the failure where the data is missing, with a "Try again"
  (`retryButton` in `src/lib/dom.ts`), not a bare "Unavailable".
- Web Workers are built into `/_astro/workers/` (`astro.config.mjs`), and `public/_headers`
  serves them with `default-src 'none'; script-src 'unsafe-eval'`.
- No third-party scripts or analytics. Cloudflare Web Analytics was turned off on 2026-11-14
  because its injected beacon broke the local pages' policy and their promise. Cloudflare's
  bot-detection script (`/cdn-cgi/challenge-platform`) is same-origin and allowed.
  It was found on again on 2026-12-05 (the policy blocked the beacon, so nothing was sent, but
  every page logged two errors) and turned off. After any Cloudflare change, and when a page's
  console shows a blocked script, fetch the live HTML as a browser would and look for
  `cloudflareinsights` or `data-cf-beacon`; neither should be there.
  Client-side security's (formerly Page Shield) "Continuous script monitoring" was turned off on
  2026-12-15: on some page views it added a `connect-src 'none'` report-only policy, so visitors'
  browsers sent every lookup's full URL (the visitor's own address included) to
  `csp-reporting.cloudflare.com`. It was never seen from curl, only in a browser's console
  ("Report-Only policy"), so check there too; it should not come back.
- `script-src` keeps `'unsafe-inline'` while JavaScript Detections are on. Cloudflare injects an
  inline loader for them whose text changes on every request, so it cannot be hashed. Hashing
  the inline scripts with Astro's `security.csp` was tried and reverted on 2026-11-21 because it
  blocked that loader. The way left is a per-request nonce in a CSP response header, added by the
  Worker, which would mean running the Worker for every page. Turning Bot fight mode off was
  tried too, and did not stop the loader; Rajavel chose to leave Cloudflare's settings alone
  and keep `'unsafe-inline'` (2026-11-21).
- A Cloudflare rate-limit rule, "DNS relay", blocks an IP that sends `/api/dns` more than 100
  requests in 10 seconds, for 10 seconds (added 2026-11-21). The health check can send about
  60 at once through the relay, so keep the limit above that. The privacy page states it.
- Tools that take pasted configs, certificates, headers or command output keep them out of the
  address bar (the MAC lookup since 2026-11-21: it keeps only a single address linked as `?q=`).
  The prefix calculator keeps its pasted lists out too (2026-12-05: there is no need to bookmark
  or share them), clearing `l` and `x` from older links.
  What a tool does keep there (typed queries, subnet and VLSM plans, capture flows, settings) is listed under "What stays in the
  address bar" on `/privacy/` (2026-12-05); a tool that starts keeping something new there must
  be added to that list.
- `/privacy/` (`src/pages/privacy.astro`, linked from the footer) describes all of the above in
  plain words. Its lists of lookup tools and of local tools, and the count in its "In short"
  list, are built from `tools.ts`, but the rest is written by hand: keep it true with the privacy check under "How to work on this repo". Workers Logs are off (`observability` in `wrangler.jsonc`) because the
  page promises the DNS relay keeps no record of queries; debug with `npx wrangler tail`.
  The page opens with "Last updated" under the title and an "In short" list linking to its
  sections, and every h2 has an id (2026-12-05); links into it use those ids (the tools index
  links `#in-your-browser`, the contact form `#contact-form`), so keep them when renaming.
  The `cf_clearance` cookie from Cloudflare's JavaScript Detections was kept on purpose
  (2026-11-15) and is named on the page.

## Search and sharing

- Structured data (schema.org JSON-LD) comes from `src/lib/structured.ts`, built from `tools.ts`
  and `consts.ts`: WebSite and Person on the home page, a CollectionPage listing the tools on
  `/tools/`, and a WebApplication plus a breadcrumb on each tool page, all pointing to the same
  author and site IDs (`/#person`, `/#website`). Tests: `tests/structured.test.ts`.
- A page's `description` (the meta and `og:description`, never shown on the page) is at most 160
  characters, as search results cut it there (2026-12-24, before launch, Rajavel's choice: 19 of
  33 pages were longer, the packet decoder's 391). It says what the page does in a sentence; the
  lead on the page keeps the detail. `tests/descriptions.test.ts` holds every page to it.
- No ratings or reviews: the tools have none, so Google shows no rich result for them; the gain
  is the breadcrumb and search engines understanding the page. Never add made-up ratings.
- Each tool has its own preview image for shared links, `/og/<tool>.png`, drawn at build time
  from its `tools.ts` entry (`src/lib/og.ts`, `src/pages/og/[tool].png.ts`) with satori and
  resvg, in IBM Plex from `@fontsource`. It shows the group, title, description, the domain and
  where the tool runs; not Rajavel's name (decided 2026-11-15). Since 2026-12-09 (from a
  design critique that found the favicon's tile, "NETWORK BENCH" in tracked capitals and the
  domain with a mint ".net" three names on one card) the logo is drawn at the top as the header
  draws it, the group above the title as a config comment ("! Routing and security"), as on the
  tools index, and the domain in the footer plainly, in `--muted` mono. Other pages share one card,
  `/og.png`, drawn the same way (`siteCard`, `src/pages/og.png.ts`, 2026-12-07): the home page's
  headline, broken after "for" as on the page (`HEADLINE_BREAK`; set on 2026-12-14, when at full
  width the card had split the headline of the day mid-phrase), what the tools cover, the domain, and "For engineers,
  operators and students" (2026-12-14, in place of "For network engineers", as the everyday tools
  serve the second two as much). Tests (`tests/og.test.ts`) keep titles, descriptions and
  labels within the lengths the layout was checked with (`MAX_TITLE` and the rest; raise them
  only after checking the longest card by eye) and look at the pixels for the logo's block, the divider and footer.
- `package.json` `overrides` pins satori's own copy of fflate to 0.7.5: satori 0.63 depends on
  0.7.3, which has a ZIP64 advisory (only the repo's own fonts ever reach it). `npm audit fix`
  suggests satori 0.32 instead, which would bring back satori's escaping advisory. Drop the
  override once satori depends on fflate 0.7.5 or later.

## Hosting

- Pushes to `main` on GitHub are built by Cloudflare and deployed to the Worker
  `networkbench` (`wrangler.jsonc`): the static Astro build, plus `/api/dns`, a relay for
  networks that block DNS-over-HTTPS (`worker/`). Other sessions may push too, so fetch first.
- Cloudflare's build of `main` runs the type check and the tests before it builds
  (`scripts/prebuild.mjs`, 2026-12-25, Rajavel's yes), as it publishes whatever GitHub's Check
  says. If one fails, nothing is published and the live site stays as it was. This relies on
  Cloudflare's build command being `npm run build`.
- Pushes to other branches are built by Cloudflare as previews with `npx wrangler preview`,
  which fails without the `previews` block in `wrangler.jsonc` (added 2026-12-03); keep it.
- The GitHub Check workflow type-checks, tests and builds every push.
  A test may run for 60 seconds (`vitest.config.ts`, 2026-12-25): Vitest's own 5 failed two merges
  on `main` when GitHub's machine was slow, with nothing wrong in the site. The limit only stops a
  hang; a test of speed checks the time itself (`tests/sanitize.test.ts` counts processor time).
- `compressHTML` is off in `astro.config.mjs` (2026-12-06): Astro 7.4's compression dropped a
  line break between text and an inline tag instead of keeping a space, so "builder</a>
  writes" and "and <code>" ran together on many pages. Pages are a little larger; do not turn
  it back on without checking the built text for words run together.
- A `.tool .note` is a box with a hairline all round, colored for ok, warn and bad, never a
  stripe down one side (2026-12-06, from the packet decoder critique). Table rows carry no side
  stripe either: since 2026-12-14 (from the QoS page critique, Rajavel's choice for all three
  pages) a shadowed line in the ACL analyzer and the QoS analyzer has its code struck through in
  `--mark-bad` and muted, and the config reference audit's rows carry only their badge.
- Cloudflare injects some scripts at the edge, so they appear only on the live site, never in a
  local build. After changing Cloudflare settings, check the live HTML.
- networkbench.net takes no mail (2026-12-21): a null MX (`MX 0 .`), `v=spf1 -all` and DMARC
  `p=reject`, with aggregate reports to Cloudflare's DMARC management. SimpleLogin and Proton
  Mail were rajavel.dev's setup, not this domain's. Do not add MX records or propose Cloudflare
  Email Routing without asking. The contact form posts to Web3Forms, which blocks server-side
  submissions, so it can only be tested from a browser.
- Prefer the simplest setup that works, even a third-party service, over one that needs DNS
  changes, secrets or more infrastructure. Lead with the lowest-setup option and say what it
  trades away.

## Subnet calculator

- `/tools/subnet/`; the maths is in `src/lib/ip.ts`, tests in `tests/ip.test.ts`. What the page
  shows (the facts and their order, the Split into choices, the Join column layout, the link) is
  in `src/lib/subnet-view.ts`, tests in `tests/subnet-view.test.ts`; the page only builds it. The Divide
  section is a binary tree of blocks (`divide`, `join`), kept in the URL as `s` (`encodeTree`).
- "Split into" (`splitTo`) cuts the whole block into equal subnets, at most 2^`MAX_SPLIT_BITS`
  (256): a /24 into /32s, a /48 into /56s. More would make the table unusable and the URL too
  long; a /48 into /64s is done by splitting one /56 further. The dropdown lists only sizes
  within the cap, so there is no error to show.
- The result also shows the address in binary (IPv6 too), hex and decimal (IPv4), and the reverse
  DNS zones to delegate (`reverseZones`): one zone on an octet or nibble boundary, the first and
  last of several off it (a /22 is four /24 zones), the /24 zone for an IPv4 block smaller than a
  /24 (RFC 2317), and the PTR name for a single address.
- Each fact with one value to paste has a Copy (2026-12-21, Rajavel's choice from a /ui-ideas
  scan): `copy` in `subnet-view.ts`, pinned by its test, and `iconCopier` in `dom.ts`. It is a
  drawn icon, not the word: in the two-column layout the word ran into the next fact's label.
  With a pointer it is laid over the gap after the value (no room taken, so no row grows or
  wraps) and shows while the value is pointed at or the button focused; on a touch screen it
  always shows. It is never selected with the value (`user-select: none`), and a page-wide
  status line says "Copied" to screen readers. The hex has none: it shows two forms, and as the
  widest paired value its icon sat 2 to 4px from the "Decimal" label.

- "Subnet rules" (2026-12-24, here and in the VLSM planner): Standard, Azure, AWS, Google Cloud or Oracle
  Cloud, Standard by default (Rajavel's choice), kept in the URL as `c`. The rules are in `src/lib/cloud.ts`, tests in
  `tests/cloud.test.ts`. A size the cloud does not take gives no host count. Left out on purpose:
  the sizes single services need (gateways, firewalls), which change, and a separate cloud
  calculator. For IPv6, Azure's planning page names only the first four addresses as reserved, so
  the last is listed for AWS alone.
- Google Cloud (2026-12-25, Rajavel's ask; `c=gcp`) reserves four IPv4 addresses, not five: the first
  two and the last two of the primary range. A secondary range (GKE pods, for example) reserves none,
  and both pages say so, as no choice for it is offered. Its document allows a /4 but says most
  ranges that large are refused and advises /8, so a /4 to /7 gets a note, not a refusal. Its IPv6
  reservations are ranges: the first and last /96 of an internal /64 (told by the ULA address). For
  an external /64 the document reserves nothing but gives the second /65 to load balancers.
- Oracle Cloud (2026-12-25, Rajavel's ask; `c=oci`) reserves three IPv4 addresses, the first two and
  the last, and takes a /30, which leaves one host. For IPv6 its pages differ: the IPv6 page says the
  first four and the last four, the VCN overview the first two and the last. The site lists the eight.
- The rules come from documents, so nothing refreshes them, and the weekly host check does not cover
  them: it asks the services the tools query, and a page's wording can change while its rule does not.

## Prefix calculator

- The Output field also gives the summary as a Cisco prefix-list or object group (2026-12-24, Rajavel's choice; `src/lib/prefix-config.ts`). A prefix-list line matches the exact prefix only, so a
  joined summary does not match the smaller routes it was made from: the note that says so stays
  under the lines, and "Also match longer prefixes" (`le`) is off by default because it lets in
  more than the list. An IOS-XE group takes a netmask, an NX-OS one a prefix.
- The name typed stays out of the address bar. Name and `le` show only for a Cisco output and keep
  no room otherwise: most visitors want plain prefixes, and choosing an output changes the whole
  result under them anyway.

## Network automation playground

- `/tools/automation-playground/`, with its logic in `src/lib/automation/`. Templates render
  with Nunjucks in a locked-down Web Worker, never on the page.
- Follow Ansible and Jinja2, not Nunjucks, wherever they differ, because people will paste real
  Ansible templates and variables: YAML read as PyYAML reads it, Python string, list and dict
  methods, Ansible's undefined handling and filters, Jinja2's selectattr, map and comment
  trimming. When adding behaviour, test it against what Ansible would print.
- Templates are untrusted input. Keep the `.constructor` lookup block, the worker lockdown and
  the worker's security policy, and keep their tests passing.
- It is "Jinja-style", not Python Jinja2. Say so where it matters, and list unsupported syntax
  in the page's reference section.

## ACL and prefix-list analyzer

- `/tools/acl-analyzer/`, in the "Routing and security" group; logic in `src/lib/acl/`, tests in
  `tests/acl.test.ts`. Analysis runs in a Web Worker (`analyze.worker.ts`, through the shared
  `src/lib/worker-client.ts`). All three milestones are done.
- Object groups: IOS-XE `object-group network`/`v6-network` (host, address and netmask, prefix,
  range, any, nested group-object) and `object-group service` (used in place of the protocol);
  NX-OS `object-group ip|ipv6 address` (addrgroup) and `object-group ip port` (portgroup).
  Groups may be defined anywhere in the paste; a line using a missing group is not analyzed. An
  IOS network group takes a netmask, an NX-OS one a wildcard; a wildcard in an IOS group is
  flagged and that member left out, as the router refuses it.
- Lines the router itself would refuse (a repeated sequence number, invalid ge or le) are
  "rejected": left out of the analysis and the testers, as they are not in the router's list.
- "Clean up" removes unneeded lines one at a time, then redundant ones, and keeps shadowed lines;
  the tests check that the cleaned list decides every packet and route exactly as before.
- The five config tools' tab and search titles start with "Cisco" (`tabTitle` in `Tool.astro`,
  2026-12-22), as Cisco is what they read and what people search for; headings and names do not.
  Juniper was weighed the same day: not before launch, and then Junos firewall filters in the ACL
  analyzer first, if visitors ask.
- One paste goes from one config tool to the others by "Open this configuration in" (2026-12-22,
  `src/lib/config-share.ts`): a new tab, and the text by `postMessage` in memory, not
  `sessionStorage`, as every config tool says the paste is not kept on the device.
- A paste of another platform is refused, not read as IOS-XE (2026-12-22: Junos `set` lines had
  come out of the config remediation as `no set …`, with nothing to check). `src/lib/vendor.ts`
  holds the signs: only lines IOS-XE and NX-OS never have, as refusing a Cisco configuration is a
  fault too (`ipv6 access-list NAME` and `HundredGigE` are both platforms', so they are not signs
  of IOS-XR). Add a sign only with a test, and check that every sample still passes.
- Platforms: Cisco IOS-XE and NX-OS only. Cisco ASA is out of scope; Juniper is not planned
  (the matching core in `space.ts` is vendor-neutral, so it could be added as a parser later).
- Never report a finding that is not proven. A line that is not fully understood is "not
  analyzed", with the reason. Options that narrow a match without being modelled (tos,
  time-range, fragments, TCP flags) make a line "conditional": it can be found dead, but never
  counts as proof that another line is dead.
- Comparing two versions (2026-12-24, `src/lib/acl/compare.ts`): the traffic one permits and the
  other denies, by the same box arithmetic, with the deciding line of each. Lines not analyzed or
  with conditions are left out of both versions and always named, so "the same traffic" is never
  said without them. Prefix-lists are not compared. `tests/acl-compare.test.ts` checks it against
  first match on random pairs; keep that passing.
- A list of flows (2027-01-01, Rajavel's choice, `src/lib/acl/flows.ts`): a flow is tested as all of its
  traffic, never as one sample packet. Nothing a flow leaves out is assumed (source port, DSCP), but for
  one thing the page says: a TCP flow is a new connection unless it says "established". A word that is
  not known stops the line; it is never skipped. `tests/acl-flows.test.ts` checks random flows against
  the packet test; keep that passing.
- DSCP is a dimension of the boxes (2026-12-14, the QoS analyzer's milestone 1): `dscp` on IPv4
  and IPv6 lines, `precedence` on IPv4 lines as DSCP p*8 to p*8+7. Cisco's documents list both
  but do not say whether one line may carry both, or what precedence means on an IPv6 line, so
  those stay conditional; NX-OS's DSCP mask (`dscp 33 30`, Nexus 9000 9.3(5)) is not analyzed,
  as its meaning is not stated; `tos` reaches into the ECN bits and stays conditional. The packet
  test has an optional DSCP field, shown only when a line matches by DSCP; empty, such lines are
  named as conditional, never decided by assuming DSCP 0. The packet decoder's hand-off carries
  the DSCP from the IP header as `dscp N` at the end of `packet` (2026-12-14; `/privacy/` says
  so); an older link without it still reads, with the DSCP not known.
- From a search for wrong answers (2026-12-25), each from Cisco's documents and pinned under "awkward
  but valid configuration" in the tests: a comment or a line the tool does not know never ends a list
  (the lines after it had been dropped without a word); `no` takes lines out in the order written; a
  number is 10 (prefix-lists 5) above the last, not the next round one; a list with no line permits
  everything, so it has no hidden deny (`empty`); a word after `log` is a cookie only on IPv4 and only
  when it is no option (`log undetermined-transport` had read as a plain `deny ipv6 any any`).
- Later fragments (2026-12-25): on IOS-XE IPv4 a permit with ports takes them by addresses and
  protocol, a deny with ports passes over them ("Refining an IP Access List"). A `fragments` line is
  judged as they meet the list, and any line called redundant or unneeded has to be so for them too;
  a line with ports stays shadowed when only fragments reach it. NX-OS and IPv6 lines with ports prove
  nothing about fragments. The packet test and the comparison are about whole packets, and say so.
- Cisco's Nexus guides differ on the hidden neighbor discovery permits (7000: NS, NA, RS and RA;
  9000 6.x: none; 9000 10.4: RS and RA dropped). The list keeps NS and NA and says the guides differ.
- "Unneeded" ignores the implicit deny (an explicit final deny is kept for its hit counter) and
  never applies to lines with `log`.
- `src/lib/acl/examples.ts` holds two samples, each with suggested packets and routes to try: a
  simple one (one finding of each common kind) and a complex one in which each tricky line shows
  one behavior. Links: `?example=simple` and `?example=complex` (`sample` is the complex one's
  old name). Tests pin every line's finding, so when a sample or the engine changes, update the
  remarks, the tries and the tests together.
- The random cross-checks in the tests compare every finding with brute-force first-match over
  a set of packets and routes that covers every boundary. Keep them passing; extend the set of
  values when the generator gains new syntax.

## Published examples

- `tests/published-examples.test.ts` (2026-12-24, Rajavel's ask, as there is no lab) runs worked
  examples from Cisco's documents and RFCs, with the results they state, through the BGP, ACL and
  remediation tools, and since 2026-12-25 the QoS analyzer, the OSPF explainer (RFC 2328's sample
  AS, tables 12 and 13, whole) and the reference audit. AS numbers and public addresses are replaced as in the samples. Add one when a
  tool learns a rule from a document. It is a check against documents: never call it a device test.
- When a published example contradicts itself or its own document, leave it out and tell Rajavel;
  do not bend a tool to match it. Known ones: RFC 6192 appendix A.1 has wrong wildcards for DNS, NTP,
  SSH and SNMP (IPv4), and the IOS "bestpath-reason" sample for 172.230.0.0/16 gives reasons its own
  values do not support. The Catalyst 9300 QoS guide shows a parent class that shapes and also marks
  over a child that queues, and says elsewhere that shaping is the only action allowed there.

## BGP route policy simulator

- `/tools/route-policy/`, in the "Routing and security" group; logic in `src/lib/policy/`, tests
  in `tests/policy.test.ts`. It reuses the prefix-list parser and matcher in `src/lib/acl/`.
  Analysis runs in a Web Worker (`policy.worker.ts`, through `src/lib/worker-client.ts`).
  All three milestones are done: the engine, the page, and findings (`analyze.ts`).
- Findings (never matches, shadowed, redundant) are proven with the ACL analyzer's box
  arithmetic over prefix, prefix length, tag, local preference and MED. AS-path, community and
  next-hop matches, missing lists and the other family's prefix-lists count as covered only by
  an earlier sequence with the same lists or more. Sequences after a `continue` are not
  analyzed. "Unneeded" sequences and a clean-up button are left out on purpose: a route-map's
  set lines make "decides the same way" hard to prove.
- The random cross-checks in `tests/policy-analyze.test.ts` run every finding against the
  evaluator; keep them passing and extend them when the analysis learns new match kinds.
- Cisco IOS-XE and NX-OS, IPv4 and IPv6. There is no lab to check behaviour on, so the engine
  follows Cisco's documentation, and the page says so.
  Where the two platforms' documentation differs, follow each one; where it is silent, mark the
  case "not modelled" rather than guess.
- As with the ACL analyzer, a line that is not understood is never guessed: a sequence using it
  is "not modelled", with the reason.
- After the bug search of 2026-12-25 (`tests/bgp-hard.test.ts`): a line is never dropped in silence. A
  route-map line that is not read, or an indented line inside a sequence, makes the answer "cannot
  tell" (`unread`); `!` does not end a sequence; "no" lines take out what they name. `set comm-list
  delete` comes before `set community` (both command references). Two `set community` or prepend
  lines in one sequence, and `continue` in a deny sequence, are "cannot tell".
- Dual-stack route-maps stay strict: an IPv4 match on an IPv6 route (or the reverse) is "cannot
  tell", because neither platform documents it. The page suggests one route-map per family.
- `src/lib/policy/examples.ts` holds a simple and a complex sample with routes to try
  (`?example=simple`, `?example=complex`). Tests pin every try's result, so update the
  descriptions, the tries and the tests together.

## BGP best-path explainer

- Planned 2026-11-29: `/tools/bgp-best-path/` ("BGP best-path explainer"), in "Routing and
  security" after the route policy simulator. The visitor pastes `show ip bgp <prefix>` (IOS-XE)
  or `show bgp ... <prefix>` (NX-OS) detail output; the tool says which path wins, at which
  step, why each other path lost, which paths multipath installs, and whether the router's own
  best marker agrees. Settings that are not in the output (always-compare-med and the rest) come
  from checkboxes and from a pasted `router bgp` section. Milestones: 1 engine (done), 2 parser
  (done), 3 page (done), 4 the what-if: 4a engine and 4b page (both done). The visitor's edits
  and the path asked about are reset whenever the output or the platform changes.
- Page: `src/pages/tools/bgp-best-path.astro`, drawing what `src/lib/bestpath/view.ts` builds
  (tests in `tests/bestpath-view.test.ts`). No Web Worker: the engine is pure arithmetic on a few
  paths. Samples in `examples.ts` (`?example=simple`, IOS-XE; `?example=complex`, NX-OS IPv6
  behind route reflectors) come with their `router bgp` section and settings to try; the tests
  pin each. The settings are checkboxes for the detected platform's documented options only,
  reset from the `router bgp` box whenever it or the platform changes.
- Parser: `src/lib/bestpath/parse.ts`, tests in `tests/bestpath-parse.test.ts`, written from
  the samples in Cisco's IOS BGP command reference and the NX-OS 10.6(x) guide (in the tests,
  with documentation addresses). Its readings to confirm on a device are in the file's header:
  IOS-XE lists paths newest first unless deterministic-med groups them (`withArrival`), an
  IOS-XE next hop without "(metric N)" has metric 0, and the "(received-only)" and
  "(inaccessible)" marks. A line it does not read is named in `notes`, never skipped silently;
  AIGP and cost communities make the path "not modelled". `settingsFromConfig` reads only the
  `router bgp` section, and leaves a setting with two values (two VRFs) unset with a note.
  Since 2026-12-25: dampened, history and not synchronized paths are not candidates; paths with
  different RPKI states are "not modelled" (Cisco compares the state before weight); a path that was
  not read is counted (`unreadPaths`), and the headline then says it could win.
- IOS-XE multipath needs the same AS path, not only the same neighboring AS: document 13753 gives the
  latter for releases before eiBGP multipath (corrected 2026-12-25).
- Engine: `src/lib/bestpath/decide.ts`, tests in `tests/bestpath.test.ts`. Sources are named at
  the top of the file: Cisco documents 13753 and 16046 for IOS-XE, the Nexus 9000 10.6(x)
  unicast routing guide for NX-OS. Each platform follows its own document; where one is silent
  or contradicts itself the comparison is "not modelled", with the reason. The cases are listed
  in the file's header; do not fill them in by guess.
- NX-OS has no oldest-path rule: its step 10 keeps the router's current best of two eBGP paths,
  taken from the output's best marker, and the result says when that decided
  (`usedRouterMarker`), as the cross-check is then not independent.
- Options are offered only on the platform whose document has them: as-path ignore on IOS-XE;
  igp-metric ignore and as-path multipath-relax on NX-OS (Cisco's IOS-XE best-path document does
  not describe them).
- Order of arrival matters on IOS-XE (newest first, and the oldest-path rule) and without
  deterministic MED. The engine tries every order of up to `MAX_ORDER_CHECK` paths and lists
  every path that could win (`candidates`); when the order is not known and it matters, it does
  not choose. Cisco's MED note's four examples are pinned in the tests.
- What-if (planned 2026-11-29, `src/lib/bestpath/whatif.ts`, tests in
  `tests/bestpath-whatif.test.ts`): for a losing path, the single changes that make it best
  (weight, local preference, origin IGP, MED, IGP metric, or prepending the paths that beat it),
  each at the smallest value that works, each checked by running `decide()` again in every
  order. Router ID, cluster list, neighbor and eBGP over iBGP are explained, never offered.
  Route-map lines are set and match lines only, with their prefix-list (decided 2026-11-29): no
  whole route-map, as a neighbor may already have one and a new one would drop every other route
  without a final permit. The tests run the lines through the route policy simulator. Changes
  are only to the target path and prepending on the paths ahead; edits on the page stay out of
  the address bar.
- Not checked on a device yet. Show output from a device may be used to check the parser but
  never committed; samples use documentation
  addresses and private AS numbers.

## OSPF path and failure explainer

- Planned 2026-12-13: `/tools/ospf/` ("OSPF path and failure explainer"; called "OSPF path
  explainer" from the page's milestone until the what-if was built, then renamed back by Rajavel the same day), in "Routing and security" after the BGP best-path explainer. The visitor
  pastes an area's link-state database (`show ip ospf database router` and `network` on IOS-XE,
  their `detail` forms on NX-OS); any router in the area holds all of it. The tool rebuilds the
  area, runs the shortest-path calculation from the router the visitor picks, and shows each
  destination's cost, every equal-cost path and next hop, and why the other paths lost. What
  sets it apart is the what-if: take a link or a router away, or change a cost, and see what
  moves; and "every single failure", which ranks each link and router by what its loss does.
- Milestones: 1 engine (`src/lib/ospf/spf.ts`, tests in `tests/ospf.test.ts`, done), 2 parser
  (`parse.ts`, tests in `tests/ospf-parse.test.ts`, done), 3 page
  (examples: a single area with a broadcast segment, and a leaf-spine underlay with equal-cost
  paths and a stub router; the drawing in SVG drawn by the page, as the route propagation graph
  is), 4 what-if (`whatif.ts`, tests in `tests/ospf-whatif.test.ts`, the every-failure sweep in
  a Web Worker, `sweep.worker.ts`; done 2026-12-13), 5 inter-area and external
  routes (type 3, 4, 5 and 7; `table.ts`, tests in `tests/ospf-table.test.ts`, a third sample
  `?example=areas`; done 2026-12-14), 6 OSPFv3, which has its own parser as its addresses are
  in separate prefix LSAs (planned and built 2026-12-15, below; checked in a browser on 2026-12-18,
  which found long IPv6 prefixes running out of their box, since fixed).
- OSPFv3 (milestone 6, planned 2026-12-15, Rajavel's choice), RFC 5340, IPv6 only: the
  IPv4 address family (RFC 5838) is read only if Cisco's references show its output, otherwise
  refused with the reason (refused: a paste with an IPv4 prefix address). In four steps, all done
  2026-12-15 (Rajavel approved 6b to 6d together):
  - 6a: the engine made family-neutral with no change in behavior: a prefix carries its family
    and masks its width, a network's key is opaque (v3 keys it by the DR's router ID and
    interface ID), and the prefixes added after the tree come from a source the version gives.
    Router IDs stay 32-bit and dotted. Every existing OSPF test passes unchanged, which is the
    proof.
  - 6b: the v3 engine: a router's several router LSAs read together, links checked both ways by
    interface ID (parallel links stay apart), prefixes from intra-area-prefix LSAs (0x2009; NU
    left out, LA host addresses), the V6 and R bits as RFC 5340 says, next-hop addresses from
    Link LSAs (0x0008), inter-area and external routes (0x2003, 0x2004, 0x4005, 0x2007) through
    `table.ts`. Readings named in the header; virtual links stay not modelled. A random v3
    cross-check against brute force, with coverage counts.
  - 6c: `parse3.ts`, for `show ospfv3 database` (and `show ipv6 ospf database`) on IOS-XE and
    `show ospfv3 database … detail` on NX-OS. Cisco's sample pages could not be fetched whole, so
    the lines are read by the field names its references use, and every format is a reading to
    confirm on a device (the file's header). Round trip in IOS's form (`tests/fixtures/ospf3-write.ts`).
  - 6d: the same page, v2 or v3 detected from the output (a paste with both refused); a v3
    sample, a leaf-spine underlay with two parallel links between one leaf and a spine and an
    area border router; LANs named by DR router ID and interface ID; what-if keyed by interface
    ID. Built as `versions.ts` (detection, refusal) over the shared view, with an `Adapter` per
    version (`V2` in `whatif.ts`, `V3` in `whatif3.ts`); `spf3.ts` is the engine,
    `?example=ipv6` the sample (tests in `tests/ospf3.test.ts`, `tests/ospf3-parse.test.ts`,
    `tests/ospf3-view.test.ts`). Parallel links are drawn as lines of their own, matched by
    interface ID, and only those at the lowest cost carry the tree. A v3 router's prefixes are not
    tied to its links, so taking a link away keeps them advertised (`whatif3.ts`'s header).
  Link LSAs have link-local scope, so next-hop addresses are known only from the router the
  output was taken on; from another root a next hop is named by router ID and interface, and the
  page says its address is not in the database (never a limit on reachability).
- The engine follows RFC 2328 section 16.1 (with 16.1.1 for next hops), not a device: a link is
  used only when both ends list it, a network LSA joins its attached routers at cost 0, stub
  networks are added after the tree, and equal-cost next hops are joined. Readings of the RFC
  are named in the file's header. Virtual links are "not modelled", with the reason, never
  guessed.
- Routing table (milestone 5, `table.ts`): RFC 2328 16.2 and 16.4, RFC 3101 for NSSAs; its
  readings are in the file's header. An area border router uses the backbone's summaries only; a
  summary counts only when its router is reached and has the B bit; a forwarding address is
  found by longest match, and when it is on a connected network it becomes the next hop. Where
  the database does not say, the tool does not choose: an ASBR reached through more than one
  area whose answer depends on `compatible rfc1583`, a type 5 and a type 7 route of equal cost
  (both "not modelled"), and area ranges on the calculating router (a note). Type 5 LSAs are
  taken to be in the areas of the router the output was taken on, less those holding type 7
  LSAs, as a stub area is not marked in the database; other routers' areas get a limit. Unused
  summary and external LSAs are listed with the reason, never the router's own. With more than
  one area the what-if and the sweep compare whole routing tables (`compareTables`,
  `sweepTable`). Its random cross-check counts ties, E2 decided by distance, forwarding
  addresses and unused LSAs; a longest-match bug is caught by a worked case only.
- A random cross-check compares every cost and next-hop set with a brute-force search over every
  path of small random areas; keep it passing and extend the generator with each new LSA kind.
  It counts how often the cases that matter come up (LANs, equal-cost paths, a network reached
  both directly and through another router, one-way links) and fails if they become rare. Its
  generator uses the high bits of the random numbers: with `seed % n` the low bits repeat in short
  cycles, and the check had then caught none of three bugs put into the engine on purpose.
- Parser: IOS-XE is read from the samples in Cisco's IOS OSPF command reference ("Router Link
  States (Area X)", "Link connected to: another Router (point-to-point)", "TOS 0 Metrics: N",
  "Attached Router:"). No NX-OS command reference has a sample of `show ip ospf database router
  detail`, so NX-OS is read as having IOS's lines with other spacing and capitals: confirm it on
  a Nexus, with the other readings in the file's header. A line it does not read is named; a link
  or LSA it cannot read whole is left out with a limit, so the result says it may miss paths.
  Summary LSAs are read per area, external LSAs once, NSSA LSAs per area, with the P-bit from
  "Type 7/5 translation" in Options, clear when it says "No Type 7/5 translation" (Cisco document
  212608 shows both);
  the summary table (no links) and OSPFv3 output are refused with what to paste instead. A
  round trip in the tests writes random databases in IOS's form and reads them back unchanged.
- Page (milestone 3, built 2026-12-13, checked in a browser on 2026-12-18): the shared box
  without its Platform field (`platform={false}`), then Area (only with more than one), Calculate
  from (the router the output was taken on, at first) and an optional `maximum-paths`, none in
  the address bar. The drawing (`layout` in `view.ts`) puts each router and LAN in a column by
  links from the root, the tree solid in the text colour, unused links in `--field-edge`, one-way
  links dashed in `--mark-warn`, and the chosen route's paths in the accent (the one green). A
  link that skips a column runs in a lane of its own above the boxes, never through one, going up
  or down between the columns where another box is in the way (2026-12-26, issue 30: the arches
  shared one band, so two from one router printed their costs over each other, and one to a lower
  row went behind the boxes above it). A box spreads the lines on one side along its height; past
  eight neighbors on a side (`FAN`) they leave as one line that branches at each neighbor's row,
  as 60 curves merged into a blot, unless a neighbor has more than five links there. A cost that
  would still touch another slides along its curve. Where it finds no free place (2027-01-01,
  issue 49), the area is laid out again (`Room`): the links between routers of that column become
  brackets, each cost on its link's own line beside its box, and if that is not enough the
  columns move apart. A full mesh of six or more routers needs the brackets, and random areas
  rarely do, so test both. Tests check this from every router of the samples, on hubs, spines and
  leaves, full meshes and random areas. Each cost sits on its line near the end it belongs to. The table
  is the way in for screen readers; the drawing is hidden from them. Screenshots were taken with
  headless Chrome (`--headless=new --screenshot`) against `astro dev --host 127.0.0.1`: Chrome
  refused `[::1]`, and it will not go narrower than about 500px, so phone widths were taken
  through a page framing the tool at 390px.
- What-if (milestone 4): a change edits the database as the other routers would see it (the
  readings are in `whatif.ts`'s header, among them that a LAN's network LSA keeps its ID when the
  DR's link goes), and the calculation runs again. The calculating router cannot be taken away.
  The drawing keeps the area's layout as pasted and draws the state after the changes on it, so
  no box moves (2026-12-13: redrawing the tree moved boxes into columns where an arch crossed
  them); what was taken away is dashed in `--mark-bad`, a changed cost bold. The changes stay in
  the page, out of the address bar; a new database or area clears them, another root keeps them.
  A route whose prefix is no longer advertised (the failed link's own subnet, the router's own
  loopback) is "no longer advertised", never counted as unreachable, and the sweep does not rank
  by it. Where the engine may miss paths, "unreachable" is "not reached". The sweep is of the
  area as pasted, not with the changes; "Show" on its row replaces the changes with that one.
  A random check over 800 areas holds `compare` to the shortest paths, with coverage counts;
  the view tests check the drawing's lines and costs with each single failure from every root.
- `maximum-paths` is not in the database and its default differs by platform, so it is a
  setting (filled from a pasted `router ospf` section), never assumed. Which of more equal-cost
  paths a router installs is not documented, so the tool says it cannot tell. A stub router's
  0xFFFF links are costed as RFC 6987 says (high, still usable), with a note.
- The pasted database stays out of the address bar. Samples are made up, with documentation
  addresses as router IDs and links; a device's database may be used to check the parser but is
  never committed.

## QoS policy analyzer

- Planned 2026-12-13: `/tools/qos/` ("QoS policy analyzer"), in "Routing and security". The
  visitor pastes `class-map`, `policy-map` and the ACLs they use; the tool says which class a
  packet falls into and what is done to it, finds classes that can never match, and checks
  the bandwidth, priority, police and shape lines.
- Milestones: 1 DSCP as a dimension of the box arithmetic in `src/lib/acl/space.ts`, with
  precedence mapped onto it, so ACL lines with `dscp` and `precedence` are analyzed instead of
  "conditional" (the ACL analyzer's random cross-checks extended to cover it; worth doing on its
  own; done 2026-12-14, checked in a browser on 2026-12-18); 2 classification engine (`src/lib/qos/`: match-any and match-all, `match not`, nested
  class-maps, access-group, dscp, precedence and cos; IOS-XE MQC and NX-OS `type qos`; done
  2026-12-14, engine and tests only); 3
  findings (classes covered by earlier ones, match-all lines that can never hold together,
  missing class-maps and ACLs; done 2026-12-14, engine and tests only); 4 page, with a packet tester and a hand-off from the packet
  decoder like the ACL one (done 2026-12-14); 5 actions and checks (bandwidth and priority totals, bandwidth with
  bandwidth remaining, parent and child policies; planned 2026-12-14, in two steps: 5a engine
  and tests, done 2026-12-14; 5b page, done 2026-12-14; 4, 5b and the critique fixes checked in a browser
  on 2026-12-24, all items of `qos-signoff/checklist.md` passing).
- Classification (milestone 2, planned and built 2026-12-14): `cisco.ts` reads class-maps and
  policy-maps (with `config/tree.ts`) and the ACLs (with the ACL analyzer's parser);
  `classify.ts` gives each match line yes, no or "cannot tell" with the reason, combines them as
  Kleene logic, and takes the first policy class that surely matches, naming earlier ones that
  might; a child `service-policy` classifies again. Tests in `tests/qos.test.ts`. Readings, from
  the documents named in `cisco.ts`'s header (keep both true together):
  - IOS-XE: no keyword is match-all; `match [ip] dscp` up to eight values, any of them, `ip`
    for IPv4 only; `match precedence` on an IPv6 packet is "cannot tell" (undocumented);
    `match not`, `match class-map` or `match class`, as two guides write it (a loop is refused),
    `match any`. An ACL used for
    classification counts its permit lines; one with a deny line is not modelled, as Cisco's
    documents differ (the Catalyst 9000 17 guide: deny not supported; the Catalyst 9400 16.6
    guide: a deny skips to the next ACL), and one with `log` is not modelled (unsupported).
  - NX-OS (Nexus 9000 10.4(x) guide): no keyword is match-any, and `match-all` on a type qos
    class-map "is not supported" and works as match-any, so it is read so, with a note; permit
    and deny are ignored in a QoS ACL, so every line is a match (an explicit deny-all matches
    everything), with a note on a deny line that matched. Comma lists, and ranges for precedence
    and CoS only; `match class-map`, `match any` and `not` on an access-group are not documented
    and not modelled.
  - Both: `match cos` on an untagged frame is "cannot tell"; so is a packet that only an IPv6
    ACL's hidden neighbor discovery line matches. An IPv4 ACL never matches an IPv6 packet.
    Names are case-sensitive, and a near miss in case is named. class-default is always last.
  - The random cross-checks compare every class and policy decision with an evaluator written
    in the test from the generated lines (not the reader), and access-group matches with
    brute force over the ACL's boxes; they count nested classes, `not`, NX-OS deny matches and
    "cannot tell", and fail if those become rare.
- Findings (milestone 3, planned and built 2026-12-14): `sets.ts` turns each class-map into two
  sets per family in the box arithmetic, the packets surely in it and those that may be (adding
  what a line cannot tell about: precedence on IPv6, untagged frames for `cos`, conditional and
  unread ACL lines, the hidden IPv6 neighbor discovery permits, anything not modelled); `not`
  swaps and complements them. They follow `classify.ts` exactly, which the tests check packet by
  packet. CoS is a dimension of `space.ts` (0 to 7, 8 untagged); ACL lines and route policies
  cover all of it. `analyze.ts` (tests in `tests/qos-analyze.test.ts`) reports a policy class
  that never matches, as earlier classes surely take all it may match ("covered", naming them)
  or it matches no packet ("empty", naming the line or the first pair of lines that cannot hold
  together); a match line without which the class matches the same packets, whatever the lines that
  cannot be read match (until 2026-12-25 two `match protocol` lines made each other "needless"); a
  child policy's class that no packet reaching its parent class can reach; references it cannot
  read (missing, near misses in case, another type, loops) and notes from Cisco's documents.
  A class that cannot tell never counts as taking traffic. Past `MAX_BOXES` a policy is "too
  complex", never guessed. Unused class-maps are left to the config reference audit; "does the
  same as a later class" waits for the actions (milestone 5). A class entered twice in a
  policy-map is merged, as on the device. The random cross-check classifies every packet of a
  universe covering each address, port, protocol (ICMP, ICMPv6 neighbor discovery, GRE), DSCP
  and CoS boundary, and holds each finding to "exactly when" no packet reaches the class, or
  removing the line changes no packet's answer; extend the universe when the generator gains a
  value, as a missing boundary shows up as a false failure (three did while it was built).
- Page (milestone 4, planned and built 2026-12-14, checked in a browser on 2026-12-24):
  `src/pages/tools/qos.astro`, the shared config box, the worker (`analyze.worker.ts`,
  `client.ts`, `report.ts`). Counts, then problems and "How lines are read" (notes and skipped
  sections), then each policy-map as a table of its classes: name and mode, the class-map's match
  lines (a line that changes nothing in `--warn`), the policy's own lines under the class in
  `--faint` (shown, not checked until milestone 5), and the finding in the sentences of
  `words.ts`. A config line never wraps: one longer than its row scrolls on its own and fades
  at the right edge until scrolled to its end (`fadeLongLines` in `src/lib/dom.ts`, 2026-12-24,
  as on the home page; on a phone it had been cut off with no hint). Class-maps no policy uses
  are named in one muted line, not counted as findings.
  Under each policy a packet test (protocol, addresses of either family, ports or ICMP, DSCP,
  CoS as not given, untagged or 0 to 7) marks the class and says why, naming earlier classes
  that might take the packet first (`decisionWords`). Samples in `examples.ts`: an IOS-XE WAN
  edge with one finding of each kind and a parent shaper, and an NX-OS leaf showing match-all
  read as match-any and a deny line matching (`?example=simple`, `?example=complex`); every
  finding and try is pinned in `tests/qos-examples.test.ts`. The packet decoder's "Classify with
  a QoS policy" hands one packet over like the ACL one, with `cos N` or `cos untagged` at the end
  (the outermost 802.1Q tag's priority right after the Ethernet header; left out for a tunnel's
  inner packet or a capture without Ethernet); the ACL analyzer reads and ignores it. `/privacy/`
  says so.
- Actions and checks (milestone 5, planned 2026-12-14; 5a, the engine, built the same day):
  `actions.ts` reads each line under a policy class (priority with level and rate, the four
  bandwidth forms, `shape average`, police in one line or a block, `set` with one value,
  fair-queue, queue-limit, random-detect); any other line is "not read" with the reason, and on
  NX-OS a queuing line in a type qos policy too, as queuing is a `type queuing` policy there.
  The packet test says what the class does, from the lines as written (`actionWords`), adding
  no default. `checks.ts` holds the checks, each a sentence quoted from a Cisco document named in
  its header and run only on the family that document covers: IOS-XE routers (QoS Scheduling,
  LLQ with Priority Percentage Support, QoS Hierarchical Scheduling, IOS XE 17), the Catalyst
  9300 (its 17.9.x guide, rules read word for word only; Cisco's newer "Catalyst 9000" chapter
  turned out to cover only the C9350, C9610 and C9550 smart switches, so no other model is
  named), and NX-OS (Nexus 9000 10.4(x) marking and policing). IOS-XE does not say which family
  it runs on, so the page will ask (`Hardware`, no default: until chosen, the checks say to
  choose); NX-OS needs no choice. Interfaces' `service-policy input|output` lines are read, so
  rules about direction run only for attached policies (a parent's direction passes to its
  children). A finding means the document says the device refuses it or does not support it; a
  note says how the document reads a line (a priority rate without a policer is policed only
  under congestion). Not checked, for want of a source: what a child policy's percentages are
  a share of (so no rates in bits per second are worked out), the NX-OS QoS group range (the
  guide gives 0 to 3 and up to 126), Nexus 9200 limits, and on the Catalyst whether "bandwidth
  types" includes the remaining forms (only kb/s against percent is compared). The simple
  sample is checked as a router, and its VIDEO class's `bandwidth percent 30` over a child that
  queues is a real finding (minimum bandwidth only in leaf schedules); the complex sample is
  attached on input and passes. Tests in `tests/qos-checks.test.ts`, each check on both sides of
  its limit. Page (5b): a "Platform family" field (now "Device") beside Platform, shown only for IOS-XE, with
  no default ("Choose one"); a sample sets it, and it stays out of the address bar. Until it is
  chosen a note above the results says to choose. Checks about a class are in its row's Finding
  column, those about a policy as a whole above its table, a failing one with the "Not
  supported" badge, each ending with its document in `--faint`; lines not read have a "Not read"
  badge and their code in `--warn`. "Not supported" and "Lines not read" join the counts, an
  interface naming a missing policy joins Problems, and a clean paste says which documents its
  lines were checked against (`checkedAgainst`). The packet test adds "What it does:" after each
  class. The reference has a "Checks" section (`#checks`).
- From the 2026-12-14 critique (all 25 findings taken, Rajavel's choice, honest answers
  first): the field is "Device" (Choose one, Router (ISR, ASR), Catalyst 9300, Other Catalyst
  (not checked); `HardwareChoice`, "other" runs no checks and says why, `OTHER_CATALYST`), its
  hint in the platform line in `--warn` until chosen (an NX-OS paste, which needs no choice, ends that line with what it is checked against, 2026-12-16), and the counts end with "Checks: not run"
  linking to it. One packet test, "Test a packet", above the policies, with a Policy-map choice
  (the outermost attached first); the answer is in the accent only when sure, otherwise
  "class-default unless “BULK” takes it first" (`unlessWords`), with the classes that might
  take it grouped by their shared reason, CoS buttons when only the CoS is missing (`needsCos`),
  and the decided rows outlined and marked "tested" in every policy. Policies are listed roots
  first, attached ones first, each head saying where it is attached or whose child it is, a
  `service-policy` line linking to the child. The counts are links to the first row they count,
  under "N policy-maps with M classes" (`inventory`), with "Copy findings" (`findingsText`, kept
  in the page). A class-map's mode is shown as written, with ", read as match-any" on NX-OS; a
  note starts "Note:"; "ACL" became "Access list" in the sentences. Results are announced once
  through a hidden status line, not a live region.
- NBAR (`match protocol`), `qos-group`, `discard-class` and anything not understood are "not
  modelled", with the reason. Queuing differs by hardware (Catalyst 9000, ASR and ISR, Nexus
  9000 `type queuing`): each check names the platform family its document covers and is "not
  offered" on the others. NX-OS queuing and `system qos` are out of the first version, and the
  page says so.

## Config reference audit

- `/tools/config-references/` ("Config reference audit"), in "Configuration and
  automation"; logic in `src/lib/config/` (`tree.ts` reads a config into parent and child lines
  and is meant to be reused by a future remediation diff; `references.ts` holds the definitions,
  references and findings), tests in `tests/config-references.test.ts`. The audit runs in a Web
  Worker (`references.worker.ts`). Milestones 1 (engine) and 2 (page) are done; milestone 3
  (removal commands, `removal.ts`, tests in `tests/config-removal.test.ts`) is done too. The
  page shows the commands only after the "whole running-config" box is ticked.
- Removal is offered in steps: unused objects first, then what their removal leaves unused. An
  object is held back when its name appears on another line (a use the tool may not read; for
  numbered objects only after a keyword of its kind, so "seq 10" is not "track 10"), when a line
  in it has a fault, or when a reference of its kind is missing (it may be the misspelled one).
  Commands only in the forms in `commandFor`; IOS peer-groups and other class-map or policy-map
  types are left to be removed by hand. Each item carries its original lines as a rollback.
- `src/lib/config/examples.ts` holds a simple IOS-XE sample (one finding of each common kind) and
  a complex NX-OS VXLAN leaf (`?example=simple`, `?example=complex`). Tests pin every finding.
- Findings: missing, case mismatch (names are case-sensitive; interfaces are not), wrong kind
  (a name that exists as another kind of list), unused, and NX-OS VXLAN EVPN mappings (VLAN
  vn-segment, nve members, evpn vni, L3 VNI with associate-vrf). It never says what the router
  does with a missing object, only that it is missing.
- Checked against about 6,500 example blocks of Cisco's IOS-XE and NX-OS guides on 2026-12-25. A
  range or list on `member vni` counts as each VNI named elsewhere, and `vni N l3` needs no VLAN.
  Free text (`description`, `remark`, a VLAN's `name`) names nothing.
- Interfaces, VLANs and OSPF processes are never reported unused; NX-OS `default` and
  `management` VRFs, VLAN 1 and Null0 are built in; channel-group creates its port-channel.
- AAA, IKE and IPsec, Flexible NetFlow, time-range and interface template references were added on
  2026-12-24 (tests in `tests/config-login-crypto.test.ts`: one valid configuration with no finding,
  then each reference broken in turn). Not checked on a device. AAA servers, IKE profiles and
  keyrings, and interface templates are never reported unused, as each can be in use without a line
  naming it. Built-in objects (`group radius`, `record netflow-original`, templates ending in
  `_INTERFACE_TEMPLATE`, IKEv2 and IPsec `default`) are never reported missing.
- Never commit a real configuration or use one as a sample; samples use made-up names and documentation addresses.

## Config remediation

- The platform is read by `readPlatform` (`src/lib/platform.ts`) in every config tool, never by a
  tool's own signs (2026-12-24, from the critique of that day: the ACL analyzer read a Nexus
  snippet as NX-OS and remediation read it as IOS-XE and wrote `cisco.ios` tasks). A sign is a
  line the other platform does not have; a faint sign is one it also takes. With no sign the tools
  say so and assume IOS-XE, except remediation, which asks, as its output goes into a device.
- `/tools/config-remediation/` ("Config remediation"), in "Configuration and automation",
  linked to and from the config compare tool. Logic in `src/lib/config/remediate.ts`
  (it reuses `tree.ts`, and `references.ts` to audit the intended config), tests in
  `tests/config-remediate.test.ts`; it runs in a Web Worker (`remediate.worker.ts`). Milestones 1
  (engine) and 2 (page) are done; milestone 3, Ansible output (`remediate-ansible.ts`, tests in
  `tests/config-ansible.test.ts`), is done too: the page switches between commands and Ansible,
  with the hosts name (kept in the page only), tasks-only, backup and save options, and
  downloads of the apply and undo playbooks.
- Ansible output follows the module documentation (cisco.ios 11.6, cisco.nxos 11.2): a task per
  block with `parents` and `lines`, always `match: none` (with `match: line` a second run would
  resend "no 20" and skip the re-added "20 ...", losing it), banners through ios_banner or
  nxos_banner (nxos takes only exec and motd; neither takes empty lines), a backup task first and a
  `save_when: modified` task last. Values are written by js-yaml with the YAML 1.1 schema, as
  Ansible reads YAML 1.1; notes become comments. A section line followed at once by its contents
  is left out, since `parents` creates the section.
- `src/lib/config/remediate-examples.ts` holds a simple IOS-XE and a complex NX-OS VXLAN pair
  (`?example=simple`, `?example=complex`); the tests pin their commands.
- Rules live in tables at the top of `remediate.ts`: REPLACE (one-value lines, negated without
  their value), FULL_NEGATION (lines known to be removed with "no" and the whole line), "no X" and
  "X" as two states of one setting, and section removal by kind (`default interface` for physical
  ones). A line no rule covers gets "no" plus the line, marked "check"; never drop that mark to
  make output look cleaner.
- Lines people log in with (users, `enable secret`, AAA method lists, vty and console lines, server
  keys) are set over the old value, never "no" first (2026-12-24): a session dropped between the two
  could not be opened again. Users and AAA servers are added before what uses them and removed after
  every other change (`LOGIN_ORDER`). The one exception is an IOS user going between `password` and
  `secret`: IOS refuses both on one user, so `no username` comes first, with a warning, as IOS asks
  to confirm it. Read from Cisco's command references, Ansible's ios_user and nxos_user modules and
  hier_config's NX-OS rules, not checked on a device.
- Ordered lists: NX-OS ACLs and prefix-lists change by sequence number; IOS ACLs without sequence
  numbers and numbered or AS-path or community lists can only grow at the end or (named ACLs and
  prefix-lists without numbers) lose entries in place, otherwise they are recreated with a warning.
  A moved entry is removed before it is added again on IOS, and after on an NX-OS ACL.
- A trunk's allowed VLANs over several lines are one list (2026-12-24): read one by one, the tool
  gave a command that took VLANs off the trunk. A change sends only the VLANs that differ, with `add`
  and `remove` (Rajavel's ask, the same day), so a stale paste cannot drop one. The whole list is set
  only on a trunk that had none, or from or to `all` or `none`. The other VLAN lists work the same way:
  pruning, private VLAN trunk, mapping and association.
- An IOS BGP neighbor goes with one line (2026-12-24): Cisco's BGP command reference says
  `no neighbor X peer-group G` removes all of the neighbor's configuration, and `no neighbor G peer-group`
  the group and all its members; `no neighbor X remote-as` takes the neighbor out of the table. So
  its other lines, also under address families, are not sent, and what the intended configuration keeps is
  set again, with a warning. A VRF's neighbors are its own. What `no neighbor G remote-as` does to a peer
  group is not in the reference, so a group goes only with its own line. Read, not checked on a device.
- `no neighbor X activate` on IOS is marked, with a warning (2026-12-24, issue 1). The same reference says it
  removes the neighbor's configuration inside and outside the address family. Its example shows that for a
  neighbor of a VRF, where activating again brings back `remote-as` and `version` but not `weight` and
  `prefix-list`; a neighbor outside a VRF stays in the same example. What is left is not known, so nothing
  is set again. No warning for a neighbor the commands create or set again (`warnDeactivated`).
- The undo commands show their notes and warnings like the commands do, and the fold's title says when there
  are warnings (2026-12-24). Warnings are read in both directions, so word them for both.
- Order: features and definitions are added before the sections using them and removed after.
- The bug search of 2026-12-25 (`tests/remediate-hard.test.ts`). Both sides are brought to one form
  first (`remediate-read.ts`): exit lines, keyword case, `interface range`, sections written twice, vty
  ranges, numbered ACLs. Add another spelling there, not in the rules. Names keep their case.
  - One object to the device with a header that changes (`identityOf`): the old one goes right before
    the new one, never at the end with the other removals, which deleted what had just been set.
  - A running `no X` that the intended side leaves out: nothing for what is off anyway (`OFF_ANYWAY`),
    otherwise `X` marked "check". On IOS a missing `no shutdown` is no difference.
  - New before old: static routes, `ip default-gateway`, a neighbor's route-map or prefix-list, IOS
    route-map matches. Old before new: an address that moves between interfaces, service policies.
  - Read in Cisco's references: `no redistribute` (removes only the options named under BGP, OSPF and RIP;
    the whole line under IS-IS and newer EIGRP), a class is added at the end (`insert-before` is only for
    flexible packet matching), a scheduled IP SLA cannot be changed. Not found, so warned about: whether an
    existing class-map takes another match type. Assumed: a second service policy may be refused, IOS adds
    values to a `match` line, a route-map name is set over the old one for a neighbor.
  - The random test there runs both directions on a device model that refuses what a router refuses. Give
    the model any new kind of object with rules read elsewhere, not copied from the tool.
- The second bug search of 2026-12-25 (`tests/remediate-routing.test.ts`): NX-OS, and BGP and OSPF on both
  platforms, against models of a Nexus and an IOS router. Nothing was tried on a device.
  - One form for both sides (`remediate-read.ts`): areas, masks and lengths, IPv6 addresses (capitals on IOS), the
    default qos type, `send-community both`, classful networks. IPv4 lines right under `router bgp` go under
    `address-family ipv4` when either side has one: IOS holds them once.
  - Where the intended side does not say whether a BGP neighbor is active for IPv4, it stays as it is, with a
    warning if it is off. `no bgp default ipv4-unicast` on the intended side says it: off.
  - NX-OS `ip ospf passive-interface` has three states, so a line goes with `default`, never `no` (OSPFv2 guide).
  - From Cisco's node utils for NX-OS (github.com/cisco/cisco-network-node-utils): `vn-segment` cannot be set over
    another, the NVE source changes only while shut, `member vni X` and `member vni X associate-vrf` exclude each
    other. From Ansible's cisco.nxos: a `match` line adds to the one there; a network and a redistribution
    are set over the old line. From the NX-OS guides: an empty prefix-list permits every route (warned about),
    and `no router ospf` leaves the interface lines.
  - Assumed: a VNI in use by one VLAN or VRF is refused on another, a port-channel member refuses switchport
    lines, a neighbor may go with its session template, IOS wants `activate` before a neighbor's other lines in
    an address family. The order used is right either way.
  - Order: a neighbor or port comes up last; templates before neighbors; sections that go before lines that are set;
    a logical interface goes after what uses it.
- The third bug search of 2026-12-25 (`tests/remediate-services.test.ts`, shared parts in `tests/remediate-device.ts`):
  HSRP, vPC, OSPFv3, ACLs, QoS, EIGRP, IS-IS and multicast. Nothing was tried on a device.
  - `src/lib/config/remediate-untested.ts` lists the parts no device model covers. The tool shows one warning that
    names them when either configuration uses one (Rajavel's ask). Take a part off only when a model covers it.
  - A rule in `REPLACE` can name its section (`in`), as `priority` means other things in other sections.
  - `sameEntry` compares ACL entries, object-group members and DSCP values in one form (`host`, wildcards, port
    names). Only to compare: the commands keep what the person wrote.
  - `ALWAYS`: `system qos`, `control-plane` and `topology base` cannot be removed, so their lines are.
  - From Ansible's nxos_vpc: NX-OS refuses `no` for some vPC values, so the default is set (it and the node utils
    give different defaults for `delay restore`, so that line is marked), refuses every `no peer-keepalive`
    (warning only), and `no vpc domain` takes the vPC configuration along and finishes some time after.
  - From the node utils: an HSRP group's address and authentication are reset before a new value. From the NX-OS
    HSRP guide: the rest of a group is set before its address.
  - `no ip passive-interface eigrp N` has no known `default` form, so what is sent depends on
    `passive-interface default` of the intended side (`passiveChange`). Named EIGRP on IOS works the same way.
  - An IS-IS NET with the same system ID: new before old. With another one: old before new.
  - Assumed: secondary HSRP addresses may go with the primary, `no ip msdp peer` takes the peer's other lines, an RP
    address is refused while another RP has its groups, values are set over the old one where a command holds
    one value. IOS may change `ip router isis` by itself with `passive-interface` (warning).
- Output repeats the section lines a block sits under, except those just printed; it relies on
  the device returning to the parent mode for a command not valid in the current one, as when a
  configuration is pasted. No "exit" lines: one too many leaves configuration mode. Where the current
  section could take the line itself (`address-family` under an NX-OS neighbor), the sections are given
  again from the top (`opensMode`).
- The random round trip in the tests applies the commands with a small model built from the
  same rules: it checks structure and order, not that the rules match a device.

## Config and text compare: show output

- Show output before and after a change (2026-12-25, Rajavel's ask) extends this tool and is not a
  tool of its own. Configurations and other text must compare as before: `compareShow` returns null
  for them, and a test runs every example configuration through it.
- Ages, uptimes, timers and counters are never changes. A session up on both sides with a shorter
  uptime after gets a note, not a count.
- No line may vanish: what `readShow` does not put in a table stays out of `read` and is compared as
  text. Mark a line as read only when it is in a table or says nothing on its own.
- A table missing on one side is not "all lost": the paste may have left it out. It counts as empty
  only when its command is there and printed nothing (an error message is not nothing), or printed
  other tables without this one (a VRF or address family with nothing left).
- Short forms of a command match only by keyword (`sameCommand`): a VRF name, the text of a filter and
  a word with a digit ("ip" and "ipv6") must be equal. A looser match called routes lost that were not.
- A name that comes twice in one output is kept twice, numbered: one BGP summary can list the same
  address for two VRFs. A command that was run again replaces its earlier output, also when it is empty.
- `tests/show-compare.test.ts` changes every word of its samples in turn; one that goes unreported
  must be in its list of timers, counters and headings. Add new formats to `tests/show-samples.ts`.
- The formats were read in the documents in `sources.ts`; the forms with no sample there are named
  at the top of `src/lib/show/parse.ts` and `lan.ts`. None was checked on a device.
- Port channels, vPC, HSRP, VRRP, CDP and LLDP are in `lan.ts` (2027-01-01, Rajavel's choice). A change of
  the active router is "changed"; only a group in Init is "down". NX-OS `show vrrp` is left out, as no
  sample was found. A new format goes into the sanitizer's words too (`src/lib/sanitize/show.ts`), and a
  name in it must be marked: `tests/sanitize-show.test.ts` reads every sample.

## Route lookup

- `/tools/route-lookup/` (2026-12-25, Rajavel's choice), in "Routing and security"; logic in
  `src/lib/route/`, on the reader of the compare tool (`src/lib/show/parse.ts`). A change to that reader
  can change both tools: run both tests.
- It answers "Not certain" on any sign that a route which could be a longer match is missing
  (`doubtsOf`), and only then: a doubt about another network must not touch the answer.
- Every line of a route table that is not read must end up in the table's `facts`, or a route could
  vanish without a doubt.
- IOS prints the count of all subnets of a network also when the command shows only some of them
  (seen in the "show ip route connected" output of the IOS Cookbook), which is how a filtered paste
  without its command is noticed. NX-OS has no counts; the page says so.
- "is directly connected (VRF)" and other next hops in a VRF are followed in that VRF only.

## Link config checker

- `/tools/link-check/` ("Link config checker", 2026-12-25, Rajavel's choice from a list of ideas), in
  "Configuration and automation"; logic in `src/lib/link/`, tests in `tests/link.test.ts`. The name
  says "config" because "link checker" alone means a tool that finds broken web links.
- It is not the compare tool: two ends of a link are meant to differ, so it compares settings by what
  they do together, not lines.
- Never fill in a missing fact. A default is shown as "(default)"; what the paste does not decide is
  "Cannot tell": a Nexus port with neither `switchport` nor `no switchport` (its default differs by
  model), a Nexus SVI without `no shutdown`, the MTU of a Nexus subinterface under a port with its
  own, keys encrypted for their device, a peer group that was not pasted. Since the bug search of
  2026-12-25 also: a Nexus port without `no shutdown` (its guide's default is shut down), and a
  routing process, template, port profile or port-channel interface the paste does not hold.
- A paste whose lines cannot all be read is refused (`brokenLine`), as the lost settings would read as
  defaults and two such ends would fit: no indentation, `--More--`, a line cut in two, short commands.
- A VLAN interface without an address is unused (`interface Vlan1`, `no ip address`, on most
  Catalysts), so it gives no row, also when it is shut down.
- A member is compared with its port-channel by what each ends up as, not line by line: a member
  without the port-channel's lines is suspended too.
- The MTU of a Nexus switch port without its own `mtu` is "Cannot tell" when a network-qos policy sets
  one, as some models take it from there. Layer 3 ports always have their own.
- One BGP router ID at both ends is a mismatch inside an AS and "Check" between two (RFC 6286).
- OSPF TTL security at one end is a mismatch: the other end sends with TTL 1. Read in a lesson of
  NetworkLessons, as Cisco's guide could not be opened from the cloud.
- A line hidden from "Not compared" (`COMPARED` in `compare.ts`) must be one a row is about.
- The link is offered only when the pastes point at one pair. With a tie, or when the visitor has
  chosen one end, nothing is filled in.
- An OSPF MTU mismatch is blamed on the end with the smaller MTU, the one that refuses the packets
  (RFC 2328 10.6, and Cisco's Exstart document), so `mtu-ignore` helps only there.
- PAgP on NX-OS, "on" with LACP, passive with passive, and Bridge Assurance at one end are mismatches
  in Cisco's guides. The default port-channel mode is "on" when the line names none.
- Different allowed VLANs are "Check", not a mismatch, as trunks are often pruned at one end; so is a
  port MTU that differs without OSPF on it.
- Keys and passwords are compared in the worker and never returned, shown or copied; tests hold this.
- The answer must not depend on which end is pasted first (the random test).
- Read from the documents under "Sources", not checked on a device.

## Config sanitizer

- `/tools/config-sanitizer/` (2026-12-25, Rajavel's choice from a list of ideas), in "Configuration and
  automation"; logic in `src/lib/sanitize/`, tests in `tests/sanitize.test.ts` and
  `tests/sanitize-secrets.test.ts`.
- A missed secret is the worst fault. So a word stays only when the tool can say why it may; one it does
  not know is replaced and listed. Never turn this into a list of things to look for.
- Never write that the output is safe, clean or anonymous. The page asks the visitor to read it.
- Secrets have no option to keep them, encrypted ones included.
- Before adding a word to `vocabulary.ts`, ask whether it could be a password, a company or a
  person. No "cisco", "admin", "public" or "lab"; a test holds some of these. Most of the
  words are from Cisco's IOS-XE YANG models, the rest were added by hand from command guides.
- A new command that holds a secret needs a rule in `secrets.ts` and a line in
  `tests/sanitize-secrets.test.ts`, which plants command words and numbers too: only a rule catches those.
- A bug search on 2026-12-25 found secrets, names and addresses that got through where a pattern allowed
  more than its comment said (any `…_INTERFACE_TEMPLATE`, any word that starts like a model or an
  image, `password fallback` without a key chain). A pattern for what may stay lists what Cisco
  writes, whole; and a new rule is tried after a prompt, `no`, `+` and `--More--` too.
- A second search the same day found what was left because a rule needs its command whole and at the
  start of the line: cut short (`enable sec`), in a script or a log message, or after a file name. A
  new rule also goes through `COMMAND_STARTS`: add its first word there when it begins with `^`.
- The lines whose prefix covers other addresses than before are found by comparing, not by reasoning
  (`uncovered` in `sanitize.ts`). Keep it when the address map changes.
- Replacements are random and not kept, so there is no table to turn the output back.
- Public IPv4 addresses go to 240.0.0.0/4, not to the documentation blocks: three /24s cannot hold a
  network's subnets apart.
- Show output (2027-01-01, Rajavel's choice): the words a device prints stay only on a line the site's own
  readers know (`src/lib/sanitize/show.ts`), never in the whole paste: "Idle" is a state in a BGP summary and
  may be a user name in a configuration. Do not add them to `vocabulary.ts`. A format added to
  `tests/show-samples.ts` has to come out of the sanitizer readable, with no word listed as unknown; a test
  holds that. Every place for an AS number or a name in a new format needs its own pattern there.
- The words a visitor keeps or hides are never stored or put in the address bar.
- It is not in "Open this configuration in": those tools read a configuration, this one is for giving
  it away.
- Real configurations are never committed, not even sanitized ones.
- Read from the documents under "Sources", not checked on a device.

## MTU and overhead calculator

- `/tools/mtu/`, in "Network design"; logic in `src/lib/mtu.ts` (the packet, header by header) and
  `src/lib/mtu-config.ts` (config to paste), tests in `tests/mtu.test.ts` and
  `tests/mtu-config.test.ts`. Milestones 1 (tested module), 2 (PPPoE) and 3 (config) are done.
- ESP is calculated per cipher (IV, integrity check, padding to the block), never a fixed figure.
  The tests check every combination: the inner MTU is the largest that fits, the underlay MTU
  the smallest that carries it. Keep them passing when adding a layer.
- AWS and Azure VPNs (2026-12-24, Rajavel's ask): `gateway`, shown with IPsec in tunnel mode, and
  two presets. AWS's published table equals the header arithmetic on a 1500-byte packet, so it is
  calculated and its eight rows are tests; a larger underlay gives no more (no jumbo frames).
  Azure is Microsoft's recommendation, MTU 1400 and MSS 1350, or lower where the headers leave less;
  an IPv6 MSS is then 1340. Solving for the underlay from a larger inner MTU is an error. A cipher
  the cloud does not list gets a warning, not a refusal.
- With PPPoE, the underlay MTU means the access link's Ethernet MTU; the PPP MTU is 8 less.
- Config: Cisco IOS-XE, NX-OS, and WireGuard on Linux (wg-quick MTU, iptables and nftables MSS
  clamps), with fixed example interface names. Commands and ranges follow the vendors' documents,
  noted at the top of `mtu-config.ts`. NX-OS has no MSS adjustment for transit traffic, no
  IPsec, no PPPoE and no GRE keys, so those are "not offered" with the reason, never guessed.

## Packet capture builder

- `/tools/capture/`, in "Operations" before the Packet decoder, which links back; logic in
  `src/lib/capture/build.ts`, tests in `tests/capture.test.ts`. One description of the traffic
  (flows, IPv4 and IPv6) gives the capture procedure for Cisco IOS-XE (Embedded Packet Capture),
  Cisco NX-OS, tcpdump on Linux and the Wireshark display filter. All three milestones are done
  (engine, page, NX-OS).
- NX-OS: ethanalyzer on the inband interface for traffic to or from the switch, and for traffic
  through it a monitor session to `sup-eth0` with `ethanalyzer ... mirror`, both with the
  Wireshark filter as `display-filter` and `limit-captured-frames`, exactly the forms in Cisco's
  examples. Not offered, with the reason in a note, because no Cisco document shows them: an ACL
  filter on the session (the guide wants a VLAN access map, received traffic only), a display
  filter with `write`, and `autostop duration` with a packet limit. Do not add these by guess.
- Open since 2026-11-16: ethanalyzer commands to try on a Nexus (a display filter with
  `write`, `autostop` with `limit-captured-frames`, the long filter with parentheses, IPv6, a
  pcap capture filter; the monitor session only in a change window). Add what is reported as
  working, with a test, and drop the matching "not offered" note. Close the point if they
  cannot be run. Added the same day, for an NX-OS capture to a file
  (`capture-filter` with the tcpdump filter, then `write bootflash:`): whether inband frames
  carry a VLAN tag (`capture-filter "host X"` against `"vlan and host X"`), whether `write`
  works with a capture filter, and whether `and` and `or` work in a display filter. If the tag
  is there, the BPF filter needs the `FILTER or (vlan and (FILTER))` form before it is offered.
- The flows and settings are kept in the address bar (decided 2026-11-16: they are a few typed
  addresses, not a pasted config), flows as `f` in the form `state.ts` describes; that file also
  holds the two examples (`?example=simple`, `?example=complex`), pinned by the tests.
- Every output must match exactly the packets the description matches, so filters are written
  out in full, never shortened to a looser form ("host A and host B and port 443"). The one
  exception, noted in the IOS-XE output, is fragments after the first: an IOS line with ports
  matches them on their addresses, tcpdump and Wireshark never. The Wireshark filter (also the
  NX-OS display filter) uses "and" and "or", not && and ||: "|" starts an output pipe on the NX-OS
  command line (decided 2026-11-16). The random
  cross-check runs the IOS access list through the ACL analyzer's parser, and the tcpdump and
  Wireshark filters through small evaluators in the test: keep it passing, and extend the
  evaluators when the filters gain syntax. tcpdump gives "and" and "or" the same precedence, so
  every group stays parenthesized.
- IOS-XE captures on an interface or on the control plane (`at=cp` in the address bar), one or
  the other: no guide shows both on one capture. Notes from the Catalyst 9300 guide name that
  switch (no rate limit on control-plane packets, the switch's own packets missing from an
  interface capture, no capture on the management port); do not widen them to other models
  without a source.
- Commands follow Cisco's documents, noted at the top of `build.ts`, not a device. IOS-XE gets an
  access list per family and a capture each (a capture takes one filter); the inline `match` is
  not used, as the documents do not say whether it matches the reverse direction. The documents
  show only an IPv4 access list attached to a capture, so the IPv6 one carries a note to check
  it: keep that note until it has been tried on a device.
- Page layout (2026-11-16): the form holds only the flows and the capture settings; each
  platform's own settings (interface, buffer, file location) are in its tab above its commands,
  and an error shows above the tabs so the field stays reachable. One line per flow was tried and
  dropped: in the page's width an IPv6 prefix did not fit.
- Interface, name and file location go into commands the visitor pastes, some into a shell:
  keep the checks in `checkSettings` strict.

## Packet decoder: Explain

- Planned 2026-12-06: an "Explain" tab beside the current fields-and-bytes view of
  `/tools/packet/` (which stays as it is), showing how the layers of a packet fit together, for
  students as much as engineers. Not a separate tool: the decoder already reads the bytes.
  Milestones: 1 engine (`src/lib/packet-explain.ts`, tests in `tests/packet-explain.test.ts`,
  done), 2 example captures (`src/lib/packet-examples.ts`, tests in
  `tests/packet-examples.test.ts`, done), 3 the tab, the example picker and Save as pcap
  (done), 4 wider coverage (done): links for DNS, DHCP, the layer 2 control protocols, TCP
  and ping (`protocolLinks`), and a note on every field (`src/lib/packet-fields.ts`, tests in
  `tests/packet-fields.test.ts`), shown in a closed "Every field" fold under each layer's
  sentences. A field the decoder starts writing needs a note there, or the test fails.
- The IPv4 DF flag is explained in the Flags field's note, not as a link: a link on nearly
  every packet was noise (2026-12-06).
- The Explain map is a byte bar with arcs over it and a row per layer stepping down as the
  layers nest, not nested boxes: boxes in boxes ran out of width by the fifth layer on a phone.
  Arcs join a field to what it names, as on the home page's bench; with no sentence chosen they
  show the chain of "what comes next". Headers are to scale and long data squeezed, which the
  key says. The accent marks only the chosen sentence's field, bytes and arc; inner rows are a
  stronger neutral fill, quoted ones dashed (2026-12-06), and named "inner" and "quoted" on the
  map, as two rows both called IPv4 could not be told apart.
- From Rajavel on 2026-12-13, who found the map unclear: the bar carries byte numbers where
  each header starts and at its ends (dropped where they would touch, `offsets` in
  `packet-map.ts`); an arc means "points to" (what comes next, a related field) and a bracket
  means "counts" or "covers" (a length or checksum, `COVERS`), with the widest range's size over
  it and a stem from the field, as an arc to the middle of a range pointed at nothing; the
  marked field is named with its value beside its row ("Total length = 298 bytes",
  `fieldLabel`, `placeBeside`), with ", correct" or ", wrong" (in `--warn`) after a checksum
  the decoder verified; and the payload line is heavier, in `--muted`, with "carries N
  bytes" on the first row only. The SVG's track is `byte-track`, not `bar`: `.tool .bar` in
  `tools.css` set its height to 1.75rem.
- Also 2026-12-13: the caption reads a marked field's bytes as its value ("01 2a = 0x012a =
  298", `readAs`), only when the bytes read as one big-endian number are exactly the number the
  decoder shows, so a few-bit field (a header length, an MPLS label) gets none rather than a
  reading that does not match. With no sentence chosen, each "what comes next" arc carries its
  field's name over it (`arcLabels`), or a shorter one ("Port"), left out where it would touch
  another label or cross an arc; arcs rise at most `LIFT` to leave that line.
- Also 2026-12-13: where data is drawn shorter, the bar is broken by a slanted gap (`breaks`),
  and the key says so. A length that counts bytes past the end of the packet (a short capture,
  a quoted packet, a TLS record that goes on in later segments) has `beyond` in
  `packet-explain.ts`: its bracket has no closing tick and runs on, dashed, past the bar, with
  "298 bytes, 112 past the end", and a row cut short (`cut`) ends its line the same way. Not
  "not captured", as the bytes may only be in another packet. The map then keeps `TAIL` room
  after the bar. Bytes after a length's end (padding, the frame check sequence) were already
  outside its bracket, as a trailer row of their own.
- Also 2026-12-13: a field on the map leads to its sentence (`linkAt`). Clicking or tapping
  marks it and scrolls to it; pointing at it (not on touch screens) shows its mark, as pointing
  at the sentence does. On the bar any layer's field counts, the narrowest first; in a row only
  that layer's; a field within 6px counts, as a 1-byte field is a few pixels wide on a phone.
  Where no sentence starts from a field there, a row still leads to its layer's first
  sentence. The map stays hidden from screen readers: the sentences are the way in there.
- Also 2026-12-13: a field that shares its bytes (IPv4 and TCP header length, DSCP and ECN, the
  IPv4 flags and fragment offset, an MPLS stack entry, the DHCP broadcast flag, LACP state, a DNS
  name pointer) gets its bytes in binary in the caption, split into the fields they hold, its
  own bits marked (`readBits`, `src/lib/packet-bits.ts`, tests in `tests/packet-bits.test.ts`).
  Layouts follow each protocol's document, named at the top of the file. The marked part is
  checked against the decoder's value, and there is no reading when they differ; a decoder field
  that names the whole bytes (MPLS "Label 2") is checked but not marked, as its sentence may be
  about another part. A bit reading comes before `readAs`, whose whole-byte number can match by
  chance (a DSCP byte of 00). A packet with one keeps two caption lines (three on a phone), so
  marking a sentence never moves the sentences under the pointer.
- Request and reply (planned and built 2026-12-13): a reply that `relate` pairs with its request
  gets, in Explain, the request's full map beside its own (from Rajavel the same day: a thin
  bar above the map, built first, was not side by side), and a group "From packet n,
  the request" (with Go to packet n) of what it repeats from it (`mirror` in
  `src/lib/packet-mirror.ts`, tests in `tests/packet-mirror.test.ts`): addresses and ports
  swapped, or only sent back to the sender (a request to a shared address); the ICMP echo
  identifier, sequence number and data, the DNS ID and question, the DHCP transaction ID and
  client MAC, a neighbor advertisement's target the same; a SYN-ACK's acknowledgment number the
  SYN's sequence number plus one; ARP's sender and target. Each is checked in the bytes, and
  nothing is said where they differ (a DHCP offer's addresses). A tunnel's headers are compared
  outer with outer and inner with inner. Marking one marks the fields in both maps, joined by
  lines from bar to bar, and the caption gives both ranges. Each map has its own scale, as the
  packets differ in length. The two maps take half the width each, wider than the text column
  (`breakout`), where each column keeps at least `MIN_COLUMN` (360px); on a narrower screen the
  request's map stands above the reply's, without the lines, which would cross its rows. The
  request's map leads to no sentence. Only the reply carries this; the request's row links to it.
- Fields or Explain is one choice for all packets, made once beside "N packets" (it had been a
  pair of tabs in every packet, which changed the others out of sight). Pasted packets open in
  Fields, as before; an example opens in Explain, as it is there to learn from.
- From the 2026-12-06 critique: the map stays at the top of its packet while the sentences
  scroll (when it takes at most 60% of the window's height, measured per map without the
  packet's name, padding and rule it gains while it sticks; a fixed 44rem screen height stopped
  it on laptops, 2026-12-06; 55% until 2026-12-13, when the VXLAN example's request and reply
  maps, 357px, stopped sticking in a laptop's window while DHCP's stuck), as a chosen sentence otherwise marked a map off
  screen; the map key's fixed part is said once above the packets; the examples sit beside
  "Open a file" above the box; an example or Clear that replaces the visitor's own text offers
  it back until the next edit; the hex dump's alternate layers are a neutral tint, not the
  accent; and Fields offers each field's note ("What each field is for").
- From the second 2026-12-06 critique: the map carries a caption under it (the chosen
  sentence's bytes, and Clear while one is marked; its words too until 2026-12-13, when Rajavel
  dropped them, as the marked sentence is right below and the field is named on the map), and while it stays at the top it
  names its packet, so a mark far down the sentences is still read. One sentence per packet is
  a tab stop; the arrow keys, Home and End move between them, Enter or Space marks one, Escape
  clears, and the status line says which bytes were marked. Where the dump starts is in a
  closed "Where the dump starts" fold, open when it is not detected. The line above the box
  offers three examples to start from (ping, DNS, VXLAN). Fields says outer or inner beside a
  tunnel's layers and has Copy for a layer's hex and each value. ESP has its own sentences (SPI,
  sequence number, what cannot be read), from RFC 4301 and 4303.
- From the 2026-12-13 critique (all 19 findings taken, Rajavel's choice): the key above the
  packets is a drawn legend (a sample of the bar, a row, an arc and a bracket, each with what
  it means, then how to use the map, the keys included), below the filter, which now comes
  right under the "N packets" row, with Close all beside Save as pcap; the filter's reference
  is a closed "What the filter reads" fold under the filter, not a section at the page's end.
  An example's first packet opens with its first "what comes next" sentence marked, so the
  arc, the field and the sentence are seen together. A reply leads with "From packet n, the
  request", and its headers whose sentences read word for word as in the request's are folded
  under "Explained as in packet n: …" (Rajavel's choice over only reordering); arrow keys
  skip a closed fold. The capture and ACL links come first in Fields and after the sentences in
  Explain, where they stood between a learner and the map. Map labels are 12px at every width
  (11px had been hard to read), and a name drawn beside its box is in the text colour, like one
  inside it. An arc whose name had no room names it under the pointer. Stacked request and
  reply maps (a narrow screen) never stay at the top. A packet is "packet 2" everywhere, never
  "#2". The placeholders are an instruction ("Paste the dump here, for example:") and an
  "e.g." filter that cannot be taken for one already applied.
- A dump with offsets whose line holds fewer bytes than the next offset says (`short` from
  `parseHexDump`) is an error naming the line, not decoded with bytes missing. So is a line with
  no next offset that holds more hex than was read (`unread`), unless what is left spells the
  bytes read, as a text column does (2026-12-24). An offset is
  never read as data, and hex run together on one line is read. Text in the Explain sentences
  and field notes uses curly quotes and apostrophes; a test fails on a straight one.
- Only what the bytes show is stated as fact. What a protocol recommends (the VXLAN source port
  hash, a zero UDP checksum) is worded as the RFC's, with the RFC named; nothing about a device
  or its configuration is guessed (the VNI's VLAN, the next hop's role).
- Example captures are built field by field (`src/lib/packet-build.ts`, lengths and checksums
  computed), never copied from Wireshark's samples or a real network, with documentation
  addresses and MACs from 00:00:5e:00:53:00/24. Each is a short exchange (a request and its
  reply), as how packets relate is the point.
- Each example's "what to look at" makes claims about its packets; the tests check each claim
  against the decoded fields, so change the sentence, the packets and the test together.

## Packet decoder: list and filter

- Planned 2026-12-09, after looking at PcapAnalyzer's packet list: a compact list of the
  decoded packets with a Wireshark display filter, for captures of up to 200 packets, where the
  folds get long. Not a Wireshark copy (no row colors, sortable columns, CSV export, protocol
  charts or expert lists): what it adds is what Wireshark does not do. Milestones: 1 the filter
  engine (`src/lib/packet-filter.ts`, tests in `tests/packet-filter.test.ts`), 2 the list (rows
  with time from pcap files, plain-words info and "reply to #n", the filter box with its reading
  and a count, each row opening into Fields or Explain; whether the filter is kept in the
  address bar is decided there, with `/privacy/`), 3 hand-offs (a filter to the capture
  builder's flows, a capture builder filter read here; then, on its own, a row to the ACL
  analyzer's packet tester).
- The syntax is Wireshark's own, a subset, so a filter pastes both ways: `and or not` and `&&
  || !`, parentheses, `== != ~= < > <= >=` and their word forms, `in {…}` with ranges, and the
  layer operator `#n` (Wireshark 4.0). A field that occurs more than once (two IP headers in a
  tunnel, the header quoted in an ICMP error) follows Wireshark: `==` any equal, `!=` the field
  there and none equal, `~=` any differs; a bare field tests presence, so `tcp.flags.syn` is
  every TCP packet, which the reading says.
- Every filter is said back in plain words, naming the layer (outer, inner, quoted), and a match
  reports which fields in which layer decided it, with roles from the same nesting Explain uses.
  That is the point of the tool: Wireshark matches `ip.addr` in any layer and does not say which.
- Anything outside the subset (a field it does not know, `tcp.stream` and `tcp.analysis.*`,
  slices, `contains`, `matches`, functions, arithmetic) is refused with its reason, never
  half-applied. Values come from the bytes (`packetFacts`), never from the display strings.
- A packet can match, not match, or "cannot tell", with the reason: where Wireshark would decode
  what this decoder does not, or may decode it otherwise (a header cut short, what is inside a
  fragment, what UDP carries when this decoder chose it by another port than the lower one
  Wireshark tries first, mDNS and LLMNR, DNS over TCP, an MPLS payload that is not IP). "and"
  and "or" follow Kleene logic, so another test can still decide. Never turn one into a match
  or a miss to make the list look cleaner. Milestone 1 done 2026-12-09.
- The filter stays out of the address bar and out of storage, in the page only (decided
  2026-12-09). The row's info line stays the decoder's own; Explain gives the plain words.
- Milestone 2a done 2026-12-09: capture times (`Time` in `packet.ts`, written into the hex dump's
  headings so they survive edits), `relate` in `src/lib/packet-pairs.ts` (a reply to its request
  and an ICMP error to the packet it quotes, only when exactly one earlier packet fits), and
  `DECODER_FIELDS` for marking the matched row. Milestone 2b, the page, done 2026-12-09: the
  filter box above the packets, times and relations in each row, matched fields tinted in Fields.
  Milestone 3 (hand-offs) is next.
- Milestone 3, written up 2026-12-09, in three steps. 3a: a row's "Capture this conversation"
  opens the capture builder with one flow from the bytes (protocol, both addresses and both
  ports, both directions; never a port widened to "any", which would guess the client), and
  "Capture what this filter shows" turns a filter into flows only when they match exactly the
  same packets, otherwise says which part has no place in a flow; a test compares the two over
  the capture builder's cross-check packets. 3b: the builder's "Try this filter on a capture"
  opens the decoder with its flows as `f`, from which the decoder builds the filter. 3c: a
  row's "Test against an ACL" opens the analyzer with `packet`, waiting until a list is pasted,
  then fills each tester of its family. A tunnel's row offers the outer and the inner packet,
  never choosing; a fragment gives no ACL test, as the tester assumes none. The decoder and the
  analyzer read `f` and `packet` once and clear them from the address bar (decided
  2026-12-09: one flow or packet, as if typed); `/privacy/` says so. Nothing is sent. Not
  planned: an ACL built from a capture, or a whole capture handed on.
- 3a done 2026-12-09 (`src/lib/packet-handoff.ts`, tests in `tests/packet-handoff.test.ts`): the
  links open the capture builder in a new tab, so the capture stays; the exactness check is
  with one IP header, and the filter line says when packets matched in an inner or quoted
  header, which a device's capture filter may miss. 3b done the same day: the builder's
  Wireshark tab links to the decoder, which says above the box that the filter is ready. 3c done
  the same day (`src/lib/acl/packet-param.ts` for the link): the analyzer runs the decoder's
  packet in each tester of its family on every analysis, under its own heading, not "From the
  sample". IPv6 packets with extension headers get no ACL test, as the tester does not model them.
- A long reading (over 160 characters) of a filter that is exactly some capture flows leads with
  the flows, one line each, and keeps the word-by-word reading in a closed fold named for what
  only it says exactly: tunnels and ICMP errors (2026-12-09, Rajavel's choice; the capture
  builder's filters read as some 40 lines on a phone). Short readings stay as they are.
- Checked in Wireshark on 2026-12-10, with sample captures: `and` binds tighter than `or`; a
  packet without the field does not match `!=` (it is "field there and none equal", not
  `!(==)` as read from the 3.6 notes; `not f == x` includes them); and a cut TCP or UDP header
  is read as far as its bytes go (the 8 bytes an ICMP error quotes give ports, no flags), not
  "cannot tell". Other cut headers stay "cannot tell".
- The capture builder's cross-check runs its Wireshark filter through this engine, so the two
  tools are held to each other.

## Time zone converter

- `/tools/time/`, in "Operations" after the Packet decoder; logic in `src/lib/time.ts` (zone
  arithmetic, parsing, clock changes) and `src/lib/time-plan.ts` (the list, the strip's rules,
  the words), tests in `tests/time.test.ts` and `tests/time-plan.test.ts`. The page draws.
- It must not look like World Time Buddy (decided 2026-12-05): no boxed city panel with a large
  clock, no grid of numbered hour boxes. One row per zone
  with the hours under the first zone's day stays, as every meeting planner has it. Each zone is
  a timing diagram instead: hours on a ruler and a step trace under them (high in working hours,
  half way early and late, low at night), read every quarter hour so :30 and :45 zones step on
  their own hours. Working hours are filled in a neutral ink, solid on weekdays and hatched at
  weekends (a Saturday had looked like a missing step); they were green until 2026-12-05, when a
  critique found green meaning four things. The window is two cursors, A and B, whose lines stop
  short of each row's labels so none crosses an hour, with a pale green band between them
  through every row: Rajavel chose to keep the band (2026-12-05), so the green on the strip
  means only the window. A single moment is one cursor at its exact time. A clock change is an
  amber hairline on the zone's trace with the offset after it, or before it when a cursor would
  cross it (2026-12-06), as no cursor crosses a label (the line alone on a phone). A new
  day is a hairline with its date in sentence case ("Sat 5 Dec", at least 0.72rem: small
  capitals were too small); each row's first hour has its date too. With the 12-hour clock, am
  and pm show only on the row's first hour and where they start.
- The strip starts at the first zone's midnight, or at its noon when the moment or window would
  end in the last hour of the day or past it, so a late moment has room on both sides
  (`stripStart`, 2026-12-05). A start already shown is kept while the window fits, so the strip
  never moves under the pointer.
- The visitor's own zone is "Local time", not a city, when the browser runs on Windows and none of
  its languages points to a country with the same clock (2026-12-25: Rajavel, in Denmark with
  Windows, saw Paris). No location lookup, as nothing may leave the browser. "Local time" is true only
  for the visitor, so a link or copied text never says it.
- Clock changes (`clockNotices`) are named from the strip's start to a week after the moment or
  window, one note for zones that change together, a window across a change first with how it
  runs by the clock. A typed time the first zone skips or has twice says so in the hint; one
  picked in the repeated hour keeps its offset in the box and link.
- Each zone after the first says its offset from the first zone in words ("+4 h 30 m from
  Paris"), so it is not read as from UTC. The long zone name ("India Standard Time") is the
  abbreviation's hover title on the strip, where written out it took too much room (decided
  2026-12-05), and is written out in the results table, muted under the abbreviation and offset, where there
  is room (2026-12-06). A name that is only an offset ("GMT+00:00") is never shown (`longName`).
  A name and its offset are written as in a ticket, "IST (UTC+05:30)" (`withOffset`), on the
  strip and in the add box: no middot, which Rajavel found reads as generated, and the closing
  parenthesis sets them apart from "+4 h 30 m from Paris" without a separator (2026-12-06).
- Reordering: a drag handle (it takes touch, so the rest of the strip still scrolls; arrow keys,
  Home and End on it) and up and down arrows that move one place. The up arrow once moved a
  zone straight to the top and read as a bug; keep them one place. The three row buttons
  sit in one row beside the name so the clock keeps the full width (on a wide screen too since
  2026-12-06, with the distance from the first zone on the abbreviation line, so a row is three
  lines, not four, and six zones fit a laptop screen). Remove stands a little apart from the
  arrows, and an Undo under the strip puts a removed zone back where it was until the list
  changes again.
- When the strip fits its frame, it is clipped rather than scrolled (`fit()`), so its first row
  (the A and B letters and the window's length) stays at the top while the page scrolls; a
  scrolling box would hold a sticky row in place. On a phone the strip scrolls and the row does
  not stick (2026-12-06).
- Below 560px each zone's name line runs across the strip, pinned while the hours scroll, so
  the hours get the whole width. The tip under the strip says "tap" on a touch screen, where a
  drag scrolls instead of marking a window.
- From the 2026-12-06 critique: the tip sits right under the strip in `--muted`, before the
  legend, as the strip's only instruction; a zone whose hours turn at :30 or :45 against the
  first zone has the minute on its row's first hour ("18:30") instead of "hours at :30" in its
  tags; with a window shown, the day and half-hour buttons are named "Move the window …";
  "From now" is left out while it shows now. `abbreviation` never takes a bare "UTC" for
  another zone and falls back to GMT for the tz database's GMT zones at offset zero, as Edge
  calls London's winter time "GMT+0" (`GMT_ZONES` in `time.ts`).
- On a phone (below 560px) the timestamp box takes its own line, with Now and Copy link under
  it and a shorter placeholder ("Log line, date or Unix time"; the label keeps the full words),
  a zone's time comes straight after its name with the buttons ending the line, and each
  legend sample wraps with its words (2026-12-06).
- A change made on the strip (a click, a drag or its keys) offers "Window moved. Undo" (or
  "Moment moved") beside the add box until the next change of the moment, window or zones. The
  strip takes the keyboard focus: left and right move the moment or window by half an hour,
  with Shift they change the window's length, and the tip names the keys while it is focused.
  A box the page could not read has a red edge (`aria-invalid` in `tools.css`, for every tool).
  The date written out beside the picker stays, though it repeats the date: the picker's
  numbers follow the browser's locale (2026-12-06).
- A timestamp without a zone is read as the first zone's time, and the hint offers the other
  listed zones (`in` in the link): a log line usually comes from another site. An abbreviation
  used for more than one zone (`AMBIGUOUS` in `time.ts`: CST, IST, BST, PST) is taken in its
  first meaning, and the hint names it and offers the others (`as` in the link), never choosing
  silently; the reference lists every meaning (2026-12-06). Add a meaning only from the tz
  database or the country's own name for its time. A window length
  outside the list is typed after "Other length…", in half hours up to a day, as links keep.
- While it shows now, the moment follows the clock each minute, and the hint under the box says
  so, with "Keep this time" to put the minute shown in the box, so the strip, the link and the
  copies keep it (2026-12-06). Text that cannot be read
  leaves the last moment on the strip and in the results, dimmed, and says which it is.
- Sharing goes through "Copy link to this view" beside Now (`shareParams`, 2026-12-06; its
  title says what it opens), not the address bar: the address bar leaves defaults out and keeps
  now as now, so it opens differently for someone else or later. The copied link names the
  zones and clock and writes the moment in full. Text is copied only from the results ("Copy as
  text" under the strip was dropped on 2026-12-06 as a repeat of it). As it was easy to miss
  (styled like Now, and where the visitor starts, not where they finish), it carries a drawn
  link icon, stands a little apart from Now on a wide screen, and a second "Copy link" sits
  beside Copy in the results' heading, so both copies are together (2026-12-06). Below 420px it
  reads "Copy link", so the clock choice stays on its row.
- A window across a clock change gives each end its own offset in the copied text and the
  results ("22:00 CET – 04:00 CEST"; `endTags`), as that text goes into change tickets. A change
  at the window's very end gets a note too, as the end is then read in the new time; one at its
  very start does not (2026-12-06).
- Text on the window's band keeps 4.5:1 (2026-12-06, from the second critique): the band is
  10% accent (13% put `--muted` at 4.4:1), am and pm under the hours are 0.72rem like the dates
  and take the hour's colour inside the window, and on a phone the zone line under the name,
  which the band crosses, is `--muted`, not `--faint`. In the results each end of a window stays
  on one line and the line breaks at the dash.
- Also from that critique: the cursors' row says "Now" or "The moment" in single moment mode
  (it had been an empty band), every zone's row on a wide screen is as tall as the tallest, so
  the traces stay evenly spaced when a "from" line wraps, and on a phone the clock choice ends
  the Now row and the half-hour steps end the Window row (`arrange()`), losing "min" below
  420px, so the controls take a row less. Copy link stays beside Now (Rajavel's choice).
- Where the browser gives a zone no short name ("GMT+9"), `abbreviation` falls back to the tz
  database's own (`ZONE_ABBREVIATIONS`: JST, KST, HKT and a few more), only for zones without
  summer time, only names with one meaning, and only at the offset that name stands for; never
  CST for Shanghai or PST for Manila (2026-12-06). "No match" in the add box is a status under
  it, not an option in the list, and each legend sample sits in a faint frame the trace's
  height, so its level reads.
- A range typed in the box ("2026-11-13 22:00–02:00", "22:00 to 02:00 CET"; `splitRange`)
  sets the window as well: to the next time the clock shows the end, in the zone the start was
  read in, so it counts real time across a clock change. A hyphen without spaces is never a
  range ("22:00-02:00" is a time with an offset). A range not in half hours, or over a day,
  sets no window, and the hint says so (2026-12-06).
- Weekends by country (Fri–Sat and others) were considered and dropped (2026-12-05): they need
  a zone-to-country table and CLDR week data, and a zone shared by countries with different
  weekends could not be marked without guessing. Weekends are Saturday and Sunday.

## Markdown table editor

- `/tools/markdown-table/` (2026-12-27, Rajavel's ask, after a NetBox comment took several saves to get right and
  public table editors were ruled out for privacy), in "Operations"; logic in `src/lib/markdown/`, drawing in
  `src/ui/markdown/`, tests in `tests/markdown.test.ts`.
- It is a general Markdown table editor, not a NetBox tool. Only the preview and the checks follow NetBox, and the
  page says so. It is not to become a general Markdown editor: VS Code does that.
- What the preview does is read from Python-Markdown's and NetBox's source, never from memory or from how GitHub
  shows it. `scripts/markdown-fixture.py` runs NetBox's settings on named and random texts and writes
  `tests/fixtures/markdown-netbox.json`; run it with NetBox's new versions when they change, and correct the versions
  named on the page. Known to differ: runs of four or more `*`.
- `render.ts` carries Python-Markdown's BSD license, which has to stay in the file.
- What the text says about GitHub was compared with cmark-gfm, its own parser. Compare again before adding more.
- The preview is built as elements from a tree. Never build it from a string of HTML. Images are named, not loaded.
- The text in the box is the only state: the grid is read from it, and an edit rewrites the lines of that one table.
  Cells beyond the heading are kept, though NetBox does not show them.
- The order on the page (2026-12-28, from a critique with 32 findings): text and preview, the grid, then the checks. An
  example scrolls to the preview, so the grid is on the same screen. The checks stay below the grid, as a new one
  would push the cell down while it is typed in; the preview has a fixed height for the same reason.
- Ctrl+Z goes to the page's own undo in the text and the grid. The browser's undo forgets everything as soon as a script
  writes in a box, so never leave one of the two to it.
- In the grid: arriving by Tab, Enter, an arrow or a button selects the cell's text, a click does not, and a grid that is drawn
  again keeps the caret unselected. Esc goes to the buttons and back, as Tab would choose every cell it passes. No row or
  column is chosen before a cell is, and the row and column buttons say so; a button that cannot act keeps its edge, as
  without one Rajavel took them for plain words (2026-12-28). What a button did is said beside the heading (`role="status"`).
- Each column has its alignment and a cross, and each row a cross (2026-12-28, Rajavel's ask, from a screenshot of another
  editor). The crosses are out of the tab order, or Tab would stop at one in every row; Delete row and Delete column
  do the same for the keyboard and are hidden on touch screens.
- Transpose, bold first row or column and line numbers were his choice too, also where NetBox shows no difference (a heading
  is bold already), as the tables are used elsewhere. JSON, SQL, LaTeX, XML and PDF: he chose to skip them.
  What is pressed is read from the text, never remembered. Numbers are counted again after an edit of the rows
  (`keepNumbers`).
- Check the grid in Firefox too: Rajavel uses it, and a height of 100% inside a table cell collapsed the heading row there
  while Chromium drew it well (2026-12-28). The text box of a cell is laid over it with `position: absolute` instead.
  The grid's lines are drawn over the cells for the same browser, which let the next cell's fill cover a plain border.
- A paste into the empty box, an example or a file is not work to lose; anything after it is, until Copy all
  (`beforeunload`).
- A fix button is offered only where the fix cannot be wrong; a row with a cell too many has none.
  One that is right only if the visitor meant it so (`ask`, tabs into a table) is left out of "Fix all".
- A second critique the same day (2026-12-28, 26 findings, all fixed at Rajavel's choice) set these:
  - A line of text right under a table is not in its grid, and neither is a second table with no blank line before it
    (`rowsEnd`). NetBox shows both as rows, but written back as rows they would stay so and lose their warning.
  - A cell past the heading has a fix, "Add a column for it", that "Fix all" leaves out: a `|` may have been meant as text.
  - A table that is lined up stays so after an edit, whatever the others are (`isLinedUp`).
  - On a desktop the two boxes and the grid get lower with the screen, so that all three are on it. Keep the tools above the
    grid to three rows: 1024 px has room for no more words in them.
  - The place beside the row and column buttons that says what a button did is always kept, so the grid does not move.
    What a fix did is said above the checks.
  - Tab in the last cell adds a row, unless that row is empty: this is how Tab leaves the table.
  - The row and column buttons are out of the tab order until a cell is chosen.
  - The hidden copy of a cell's text is there twice: once for the width the column asks for (26rem at most) and once for the
    height in the width it got.
  - A pressed button is filled. Hover styles of `.btn-quiet` are only for a pointer that hovers, on every page.
- What only GitHub shows in another way is a note, listed apart and never counted as something to check: a `|` in code
  would otherwise leave a warning whichever way it is written. The all-clear names what was checked, and with no table in
  the text there is none.
- Left out for now: turning `show` output into a table, which Rajavel may ask for later.
- Real NetBox comments are never used in samples, tests or screenshots.

## Cloud service (IP WHOIS)

- Added 2026-12-24, Rajavel's choice after the cloud subnet rules: the AWS or Azure service and
  region of an address, for reading firewall logs. The lists change several times a week, so a
  daily workflow copies them; a hand-kept copy would soon give wrong answers.
- The lists are served from this site, not fetched from the providers: Microsoft's file has a new
  address every week, and this way the address looked up is told to nobody else.
- Services keep the providers' own codes (`ROUTE53_RESOLVER`, `AzureFrontDoor.Frontend`), which can
  be searched for in their files and used in a rule; do not add a table of friendlier names.
- AWS says a range listed under a service and EC2 is used by that service alone, so EC2 is
  dropped beside another service. `AMAZON` and `AzureCloud` mean the whole cloud and are never
  named as a service.
- Azure Government and Azure China (2026-12-25, after Rajavel looked up two Government addresses and
  got no cloud row) are lists of their own, as Microsoft publishes them, and the row names the
  cloud: rules, portals and endpoints differ from public Azure's.
- Google Cloud (2026-12-25, Rajavel's ask) comes from `cloud.json`, customers' addresses by region. It
  names no service, so the row gives only the region. Google's wider `goog.json`, which adds its own
  services (8.8.8.8), is not used: those are not a cloud customer's server.
- Oracle Cloud (2026-12-25, Rajavel's ask, with regular checks): its tags are `OCI` (a customer's
  network), `OSN` (Oracle's own services) and `OBJECT_STORAGE`, always beside `OSN`, which is then
  dropped. The daily run fails, and GitHub emails, when any list is over 90 days old.
- Alibaba and IBM are left out: only lists collected by other people were found (2026-12-25).
- No row means not listed, not "not in a cloud": AWS leaves out addresses customers bring. The
  page says so.

## Prefixes that are not announced (IP WHOIS)

- 2026-12-25, after Rajavel looked up 20.31.253.108/32: RIPEstat's `prefix-overview` answers about
  the covering prefix (20.0.0.0/11) and says "announced", so the page had shown the /32 as
  announced, RPKI invalid and with no paths. Read that call only through `readOverview`
  (`src/lib/ripestat.ts`), and never check RPKI or paths for a prefix nobody announces: the
  origin, RPKI status and propagation are the covering prefix's, and the note above them says so.
- `prefix-overview` leaves out prefixes only a few RIS peers see (113.29.101.64/27, one peer) and
  can be hours old, so `bgp-state` is asked before the page says "not announced".

## AS neighbors (IP WHOIS)

- Added 2026-11-21, in place of "Main upstreams": every AS seen next to the looked-up AS in RIS
  paths, like Hurricane Electric's "Peers" tab, called "Neighbors" because the paths show
  adjacency, not peering or transit. Spelled the US way on the page since 2026-12-08, by the
  writing rule (it had been "Neighbours"); code names (`neighbours.ts`, `Neighbour`) and
  RIPEstat's `asn-neighbours` keep the old spelling, and the tool's keywords take both. Logic in `src/lib/neighbours.ts`, tests in
  `tests/neighbours.test.ts`; data from RIPEstat `asn-neighbours`, which the page already asked for.
- RIPEstat lists an AS once per position (left, right, uncertain); the rows are merged into one per
  AS, its routes (`v4_peers`, `v6_peers`) added up. One list, ranked per family by routes, with the
  position beside each AS and a filter for it (decided 2026-11-21, rather than upstreams first).
  Routes are also kept per position (`byPosition`): an AS seen in more than one shows each with
  its share, most first (AS174 to AS9009: "Upstream >99%, Downstream <1%"), so a few leaked or
  odd paths do not look as weighty as the main relationship. In a family's tab the position
  filter counts only positions with routes of that family.
- "Uncertain" is read as an adjacency at the start of a path, where either AS is a RIS peer.
  RIPEstat documents only the case where the neighbour is the RIS peer, but ASes that peer with
  RIS themselves (AS6939, AS13335) have their own downstreams marked uncertain too.
- For some large ASes RIPEstat gives no counts (AS6939: 11,234 neighbours, none counted); the list
  is then by AS number, not ranked, and says so. Never rank it from guesses.
- 25 rows at first, "Show 100 more" after. Holder names (`as-overview`) are asked for only for the
  rows on screen, a few at a time and each retried once, so a list of thousands does not flood
  RIPEstat. The search takes AS
  numbers only (decided 2026-11-21): a name search could cover only the names loaded so far.
- Each row has a country code (no flag, asked for on 2026-11-21) from RIPEstat
  `rir-stats-country`: the country in the registry's delegation file for the AS, so the holder's
  registered country, not where the network runs; the legend says so. One call per AS (it does
  not take several), asked for with the name, five ASes at a time; "ZZ" is shown as a dash.

## Route propagation graph (IP WHOIS)

- Planned 2026-11-21: a graph of how an AS's or a prefix's routes spread, like Hurricane
  Electric's "Graph v4/v6", on the IP WHOIS results, with each AS's name under its number.
  Logic in `src/lib/propagation.ts` (paths to graph, `layoutGraph`, `shortName`), tests in
  `tests/propagation.test.ts`. All three milestones are done (engine, page, notes).
- Notes (`notesFor`) state only what the paths show, with their counts, from every path used,
  not only the links drawn: every path to a prefix through one AS (RIS peers that connect to
  the origin directly counted apart; prefixes with two origins left out), an origin prepending
  itself toward a neighbor (at most `MAX_PREPEND_NOTES`, the rest summed up), and a prefix seen
  by fewer than half the RIS peers of the best-seen one. Never word a note as a fact about the
  network beyond the paths ("single-homed"); RIS sees only its peers' best paths.
- The page draws the graph as SVG itself (no library) in a `.breakout`, scrolling inside its own
  box on a narrow screen, with IPv4 and IPv6 tabs and an "As a table" fold that also lists the
  links the drawing leaves out. Names come from `as-overview`, asked for once per page
  (`asHolder`), and fill in after the graph is drawn.
- Data: RIPEstat `bgp-state`, one path per RIS peer and prefix; it takes several prefixes
  comma-separated in one request. A whole-AS query is too large for big networks (AS6939 was
  17 MB), so an AS lookup asks for `pickPrefixes()`: the largest few per family. The page must
  say it is RIS's view and, for a large AS, which prefixes it shows.
- An AS's column is its shortest distance from the origin; prepending is collapsed; paths with
  AS sets, loops or another origin are left out and counted. `ownView` counts the paths an AS
  gave RIS itself: in column 1 such an AS peers with the origin rather than carrying its routes,
  and an AS at exchanges has dozens of them (AS3333 had 95 in column 1).

## Email header analyzer

- `/tools/headers/`; all analysis is in `analyzeHeaders()` in `src/lib/headers.ts`, and the page
  only displays its result. Tests in `tests/headers.test.ts` use made-up headers in the shapes
  Gmail, Microsoft 365 and Postfix write, and pin the page's example (`EXAMPLE`).
- The sender's domain comes from the address, never the display name: phishing puts a trusted
  address there. Only the topmost Authentication-Results is trusted; lower ones may be forged.

## Domain health check

- `/tools/health/`; every check and its grade is in `healthCheck()` in `src/lib/health.ts`. DNS
  and RDAP lookups are passed in, so `tests/health.test.ts` runs it against a made-up zone and a
  fixed date; the page passes the real ones and only displays the result. `tests/rdap.test.ts`
  covers the RDAP helpers with a made-up IANA list.
- The tests start from a healthy zone and change one record per case, at each boundary between
  pass, warning and fail. A new check needs a case on each side of its boundaries.
- DMARC follows RFC 7489, 6.6.3: more than one record, or one with no valid `p=` and no `rua`,
  means receivers apply no DMARC (fail); no valid `p=` with `rua` counts as `p=none`. SPF `?all`
  is a warning, like no `all`.
- Certificates (the CAA cross-check, which replaced the Certificate history tool on 2026-11-15):
  `certificateChecks()` in `src/lib/caa.ts`, tests in `tests/caa.test.ts`. crt.sh is asked for
  the certificates still valid for the domain and its subdomains (`%.domain`, `exclude=expired`);
  it can take a minute, so the page shows the report first and adds this section when it
  answers, and a crt.sh failure is an info line, never a fail. The sentence over the report
  (`healthSummary()`) names an area no service answered for (`unchecked`) and is then not green:
  until 2026-12-29 it said "Everything checked looks healthy" with two of five areas unchecked.
  A DNS query that fails is "not checked" too, never "no record" (`unanswered`, 2027-01-01: a
  timeout on the TXT query had been graded "No SPF record", a failure), and the sentence then says
  the area was only partly checked. It says the same when the registry hides the expiry date.
  An error on the NS query (`dns-error`) is not "no name servers" either: a validating resolver
  gives SERVFAIL for every record of a domain with broken DNSSEC (try dnssec-failed.org).
- CAA is read as RFC 8659 says: each name's own records (a CNAME target's, from the resolver)
  before its parent's, `issuewild` for wildcards, parameters after `;` ignored, an unknown
  critical tag leaves the name unjudged. Only certificates valid now count; at most
  `QUERY_BUDGET` DNS lookups, names that may be findings first, the rest "not checked".
- `AUTHORITIES` maps an issuer's O= field to its CA owner's CAA identifiers, copied from CCADB's
  CAA Identifiers report (dated in the file). A CA accepts all of its owner's identifiers
  (DigiCert also takes Amazon's). An issuer not in the table is "not checked", never not
  allowed, and while any is unknown the "allowed but unused" note is held back. When CCADB
  changes, update the table and the date together; add an issuer only from CCADB or the CA's
  own documents, with a test.

## Deferred: port reachability check

Planned and put on hold on 2026-11-15, until Rajavel finds it would be useful. It replaces the
removed open ports lookup (Shodan's past scans, not live). The idea:

- `/api/ports` in the Worker opens a TCP connection (`connect()` from `cloudflare:sockets`) to the
  visitor's own address only, `CF-Connecting-IP`, on up to 10 ports, about 5 seconds each, and
  reports reachable, no answer, or cannot be tested. Page `/tools/port-check/` in "IP and
  network", with presets and port names, and an optional milestone that reads the first line a
  server sends (an SSH or SMTP greeting).
- Settled by Cloudflare's docs: TCP only (no UDP, so no WireGuard, IPsec or DNS over UDP);
  outbound port 25, Cloudflare IPs and private addresses are blocked; on Free, at most 6
  connections per request wait at once; the rate-limit binding counts per Cloudflare location
  (period 10 or 60 seconds) and is approximate.
- Open, to measure with `npx wrangler dev --remote` before building: whether a refused
  connection can be told from a timeout (otherwise show both as "not reachable"), whether
  `connect()` takes IPv6 addresses, and whether the rate-limit binding is on the Free plan.
- It would test only the address family the visitor reached the site over; the other needs a
  separate hostname and DNS changes. It is the first tool to send data to this site's server,
  so it needs a third label kind in `ToolWhere.astro` and `tools.ts`, and a privacy page section.

## Public repository

- The repository is meant to be read by the public (2026-12-08), so people can check the privacy
  claims and the answers. Its history starts on 2026-12-24 with one commit; the earlier history is
  in a private archive and is never pushed here. There is no license on purpose:
  the source is shown for review, all rights reserved (README "License"). Issues are welcome,
  pull requests are not taken. Security reports go privately through GitHub's Security tab or
  the contact form (`SECURITY.md`), never an email address in the repo. `/.well-known/security.txt`
  (2026-12-25, Rajavel's yes) names GitHub's private reporting alone; its expiry date is set by the
  build, so never write one by hand. The README's
  "Checking the privacy claims" and "Checking the answers" are claims about the code: keep them
  true, like the privacy page. The site links to the repository (`LINKS.source`) from the footer,
  the About page and "How to check it yourself" on the privacy page, which links the README's
  "Checking the privacy claims" by its anchor: keep that heading. Say "source code", never "open
  source", as there is no license.
- The README ("How it is built") and the About page say that Claude wrote most of the code and what
  Rajavel's part is (2027-01-01, Rajavel's choice). Keep the two in step. Commits and pull requests
  still carry no attribution lines.

## How to work on this repo

- Plan before building, and work in small milestones that Rajavel approves one at a time.
- Every change goes through a pull request, never a push to `main` (only the scheduled list updates
  do that). Once a change is done and tested, open the pull request without asking, and merge it
  when all checks pass and there are no conflicts (Rajavel's standing rule, 2026-12-31). Use a plain
  merge, never a squash. Merging to `main` deploys the site.
- Keep `ARCHITECTURE.md` true (added 2026-11-21): any change to hosting, the shared parts, the
  privacy model, an outside service or how a tool works updates it in the same commit, and a new
  tool gets its section there. `tests/architecture.test.ts` fails when a tool in `tools.ts` has
  no section (with its address, in the index's order); the rest is checked by reading. Say in
  the reply what was updated in it, or that nothing needed to.
- Keep `README.md` true too (2026-12-24, Rajavel's ask): a tool added, removed or renamed, or a
  change to its address, group, `short` line or `lookup` in `tools.ts`, updates the README's "The
  tools" table in the same commit, with the same words and order as `tools.ts` (`lookup` is the
  "Queries" line under what the tool does). A change to the npm commands, the workflows, the
  privacy model or how answers are checked updates its section there.
  A visible change to the home page means new `docs/home-light.png` and `docs/home-dark.png`, and
  one to the packet decoder's Explain view new `docs/packet-light.png` and `docs/packet-dark.png`. No
  test checks this. Say in the reply what was updated in it, or that nothing needed to.
- Commit messages: a short subject line, a blank line, then the body (often a list). No
  Co-Authored-By or other attribution lines, and none in pull request descriptions.
- Shared page parts, to use instead of copying code from another page: `ConfigInput.astro` with
  `configBox()` (`src/lib/config-box.ts`) for a config tool's input box, examples, file and
  `?example=`; `Outcome.astro` with `outcomeLine()` (`src/lib/outcome.ts`) under a box, and
  `keepText()` (`src/lib/keep-text.ts`) for its Clear and Undo; `PlatformField.astro` and `src/lib/platform.ts` for the IOS-XE or NX-OS choice;
  `onPick` and `onDrop` (`src/lib/dom.ts`) for files; `makeButton`, `outsideLink`, `checkbox`,
  `chipSwitch`, `onSubmit` and `busyButton` (`dom.ts`) and `svg` (`src/lib/svg.ts`) in place of
  building those by hand; `debounce` (`src/lib/debounce.ts`) and `formState`
  (`src/lib/form-state.ts`) for typing and the address bar; `src/ui/packet-test.ts` for a packet
  to test; `serve()` in a worker and `resultOf()` on
  the page (`src/lib/worker-client.ts`); `.reference` and `.breakout` in `tools.css`, the last for
  a part wider than the text column. Pages use `wide` for their own meanings (the subnet facts,
  the time zone strip), so it is not a shared class.
- Results after a press (2026-12-24, from the critique of the tools): a tool with a large input box
  says its outcome in one line under the box (`outcome.say`), with "See the result". An example or a
  file scrolls to the result (`outcome.expect` before the run); typing and pasting never move the
  page. That line, or a hidden one (`statusLine`), is what a screen reader hears: never put
  `aria-live` on a whole result, which reads all of it out on every edit; a lookup says its end with
  `lookupStatus`. Clear, an example or a
  file over the visitor's own text keeps that text, in the page's memory only, for "Undo clear" or
  "Back to your text", until the next edit. The browser also asks before a reload or a link loses a
  paste of the visitor's own, over two lines or 200 characters (2026-12-29, `leaveGuard` in
  `src/lib/keep-text.ts`): nothing is stored, so it cannot come back. A page that keeps the text in
  its address says `lost: () => false`. A paste the tool finds nothing in says so without a "See the
  result" link. A form with examples takes `formOutcome`: the line answers at once after a press, and
  when typing pauses, so a screen reader does not hear every key. Buttons and labels in the tools say "example", never "sample".
- One form for the same thing in every tool (2026-12-29, from the critique of the whole site):
  - The headings of a result are 1.05rem at weight 500, set once in `tools.css`; Sources and More
    tools are 1rem, below them. "Copy findings" sits at the right of the result's heading row
    (`resultHead` where the result is a verdict with no heading of its own).
  - A count uses its badge's word: Never matches, Matches nothing, Shadowed, Redundant, Unneeded,
    Changes nothing, Rejected by the router, Not analyzed, Missing, Warning. A kind of finding is
    counted only when there is one. Do not add a second word for one of these.
  - Example buttons are nouns at weight 500: "Simple example", "Complex example", "Example".
  - A field and a list are one height (2.65rem); a smaller one of a page's own sets `height: auto`.
  - Whether anything is sent is said once, under the title. The footnote (`.source`) only adds what
    that line does not say.
  - A box that scrolls sideways fades at the right edge (`markMore`), so a phone shows there is more.
  - Every page's title starts at the same height (`main` in `global.css`).
  - From the polish pass of 2026-12-30: the space under a `.head-row` is the row's, not its heading's,
    as a button is taller than its heading and touched the box below. A table's number column has a
    `num` heading too. A field keeps its place when the outcome beside it takes more lines.
  - Prose on a page has curly quotes and apostrophes. The engines keep writing straight ones, and the
    page passes their messages through `curly` (`src/lib/quotes.ts`); never a config line or a command.
  - IOS-XE and NX-OS never break at their hyphen: `.nobr` in a page's own text, `PlatformNames.astro`
    for text from `src/data/`, `keepNames` for its HTML.
  - A note's level is not a class of its own: a line note with the class `note` had been drawn as a box.
- Getting to the work (2026-12-29, from the same critique):
  - A tool's intro is one or two sentences, what to give it and what comes out, so the first field is
    near the top on a phone. Anything more goes in the page's fold. On a phone the line under the
    title says "Sources" in place of the sentence that names them.
  - `src/data/next.ts` has one line on where the work often goes on, only where the next tool takes
    what this one gave or answers what it leaves open. The list at the bottom of a tool's page is
    its own group and "All tools", not every tool.
  - Every page's header has a search link to `/tools/#search`, which puts the cursor in the box. The
    "/" shortcut on the tools index was removed: a single-key shortcut needs a way to turn it off
    (WCAG 2.1.4).
  - On a touch screen every field's text is at least 16px (`global.css`), or an iPhone zooms the page
    into it. Not the home page's box, which is small on purpose so a rule fits.
- A number field answers as you type, so its `min` and `max` alone stop nothing: check it with
  `checkNumbers` (`src/lib/number-field.ts`), which marks the field and gives its range in place of a
  result (2026-12-24: the throughput calculator had answered for 200% loss). A field that is wrong
  has `aria-invalid`, and the message names the fault, not only an example of what is right.
- Small things the 2026-12-24 critique found on many pages: no text under 12px, headings that skip no
  level (a fold's first heading is an `h2`), a control that comes and goes keeps its room, and a
  button that reads as a link takes `.as-link`, underlined as links are.
- From the phone and accessibility check of 2026-12-25 (the config sanitizer, link config checker, show
  output compare and config remediation): a box that scrolls on its own goes through `scrollRegion`
  (`dom.ts`), so the keyboard can reach it; a chip or button that is drawn again with the result gives its
  focus to the new one; two "Open a file" buttons on a page each name their box (`aria-label`); a long
  name from a paste wraps, so try one without a space; and no class called `check` on anything but a
  checkbox's label, as `tools.css` styles it.
- From the same check of the older tools (2026-12-25, 112 awkward pastes and lookups): `.tool` has
  `overflow-wrap: break-word`, which wraps a long name in plain text only. In a grid column write
  `minmax(0, 1fr)`, not `1fr`; in a table cell or a flex row the text needs `overflow-wrap: anywhere`
  (`wrap-any` in a `.data` table), as `break-word` does not lower the narrowest width a column can
  take. A badge that holds a name from outside takes `badge long`. A table with long cells passes
  `{ stack: true }` or goes in a `focusableTable`. Two scroll boxes on a page need different names.
- Where code goes (2026-12-22): what a tool works out is in `src/lib/`, with tests; what a large
  page draws is in `src/ui/<tool>/`, a file per part of the result; the page's script keeps the
  state, the events and the wiring. A part gets what it needs as arguments and never reads the
  page's state. `src/lib/` never imports from `src/ui/`. `tests/csp.test.ts` follows a page's
  imports into both, so a new outside host is still caught.
- Run `npm run check`, `npm test` and `npm run build` before proposing a commit. For pages,
  check them in a browser in light and dark themes and at phone width.
- Privacy check, for every change to a tool or page, before proposing a commit. Say in the
  reply what was checked and what changed, or that nothing needed to.
  1. `lookup` and `connect` in `tools.ts` still name every outside service the tool may contact.
  2. The label under the title ("Runs in your browser", or "Sends only your query to …") and
     the tools index's "queries" line and its paragraph on the tools that query are still true. It stops being true if the tool now sends more than the
     visitor's query, or sends anything without the visitor asking for it (on page load, say).
     Then change the label or the tool, and ask Rajavel which.
  3. `/privacy/` is still true, and its "last updated" date is changed with it. It needs updating
     when a tool adds or drops an outside service, queries without being asked, keeps something
     in `localStorage`, cookies or the URL (or stops keeping it out of the URL), and when the
     contact form, the DNS relay, Workers Logs or Cloudflare settings change.
  The build and tests catch a host missing from `connect`, never a label or privacy text that
  has become untrue, so this check is done by reading.

## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
