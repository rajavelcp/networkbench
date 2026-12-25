# Handoff: networkbench.net

What is open right now. `AGENTS.md` holds the rules and decisions and `ARCHITECTURE.md` explains
how the site and each tool work; this file is only the short list of what is left. Strike an item
through with the date when it is done, and keep the file (it was deleted once, on 2026-12-07, and
brought back on 2026-12-16).

## Working on the site

- To look up the domain's own records from a networkbench.net tab, use the site's relay, as the
  page's CSP allows only `connect-src 'self'`: `fetch('/api/dns?name=networkbench.net&type=MX')`.
- Before every commit run `npm run check`, `npm test` and `npm run build` (Node.js 22). A push to
  `main` deploys to the live site once the type check and tests pass in Cloudflare's build; other
  branches become previews.

## Done on 2026-12-07 (from the move off rajavel.dev)

1. ~~Web Analytics off.~~ Checked again 2026-12-16: no `cloudflareinsights` or
   `data-cf-beacon` in the live HTML.
2. ~~Rate-limit rule "DNS relay"~~ (path `/api/dns`, more than 100 requests in 10 seconds per
   IP, block 10 seconds). Checked again 2026-12-16: 130 parallel lookups got 429 from about the
   116th on, and lookups answered again after 10 seconds. The Worker never sends 429 itself, so
   that is the edge rule.
3. ~~JavaScript Detections and Bot fight mode set as on rajavel.dev.~~ See open item A.
4. ~~Managed robots.txt off.~~
5. ~~Contact form on its own Web3Forms key.~~
6. ~~Search Console domain property and sitemap.~~
7. ~~Old repository's scheduled workflows disabled.~~
8. ~~Logo redesign.~~

## Cloudflare and DNS (found on 2026-12-16, all done 2026-12-21)

A. ~~**JavaScript Detections loader not seen.**~~ Closed 2026-12-21: Bot fight mode is on, and
   the loader (`__CF$cv$params`, `/cdn-cgi/challenge-platform/`) is on the live pages again; the
   first check missed it. `'unsafe-inline'` stays, as `AGENTS.md` says.
B. ~~**Mail records.**~~ Done 2026-12-21: the domain takes no mail. Null MX (`MX 0 .`),
   `v=spf1 -all` and DMARC `p=reject` (reports still to Cloudflare's `rua`); the Porkbun
   forwarding MX records are gone. `AGENTS.md` "Hosting" corrected to match.
C. ~~**DNSSEC.**~~ Done 2026-12-21: DS `2371 13 2` added at Porkbun; Cloudflare and Google
   resolvers return the domain's records with AD set.
D. ~~**CAA.**~~ Done 2026-12-21: `0 issue "letsencrypt.org"` added; Cloudflare adds its other
   Universal SSL authorities (comodoca.com, digicert.com, pki.goog, ssl.com) to the answer itself.

## Open: the site

10. ~~**Launch.**~~ Settled 2026-12-24: no announcement. The site is in use, so it
    counts as launched, so a renamed or removed URL needs a redirect in `public/_redirects`.

11. ~~**Vendor CVE line, end to end.**~~ Done 2026-12-21: merged once the CVE file had
    entries. On the live site the home page, `/tools/` and `/advisories/` read the file, and
    `generated_at` moves between runs.

## Carried over from AGENTS.md

- ~~Milestones awaiting a browser check~~: OSPFv3 6b to 6d, the OSPF page and the ACL analyzer's
  DSCP and precedence checked 2026-12-18 (one bug, since fixed); QoS analyzer 4, 5b and the
  critique fixes checked 2026-12-24 (all passed; long match lines on a phone now fade at the edge).
- BGP best-path explainer: parser readings still to confirm on a device; never commit show output.
- Packet capture builder: the list of ethanalyzer commands to try on a Nexus.
- Port reachability check: on hold until it is wanted.
- `package.json` overrides three packages under svgo (css-select, css-what, domutils; 2026-12-24), as
  svgo 4.1.0 asks for versions with known security problems. Drop that override when svgo itself
  asks for css-select 7, css-what 8.1 and domutils 4.1.2 or later.
