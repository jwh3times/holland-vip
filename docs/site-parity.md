# Site parity

`scripts/site-parity.mjs` records what a visitor, browser or crawler observes on one deployment of a
site, and compares another deployment with it. It exists for the hosting migration
([#363](https://github.com/jwh3times/holland-vip/issues/363)), under the checks and thresholds
[#349](https://github.com/jwh3times/holland-vip/issues/349) set.

## Use

```bash
# The live domain.
node scripts/site-parity.mjs capture --site caitlyn --kind live --out <directory>

# A Worker preview, or a rollback target such as a pinned Pages deployment.
node scripts/site-parity.mjs capture --site caitlyn --kind preview --url <url> --out <directory>
node scripts/site-parity.mjs capture --site caitlyn --kind rollback --url <url> --out <directory>

# A static export, served locally with its own `_headers`.
node scripts/site-parity.mjs capture --site caitlyn --kind export --export <out> --out <directory>

node scripts/site-parity.mjs compare --baseline docs/baselines/caitlyn --candidate <directory>
```

`capture` exits 1 when a target of any kind disagrees with itself or fails a check. It still writes
the capture, but `compare` rejects it as a baseline.

`compare` exits 0 on a pass, 1 on a regression or an error and 2 when a difference needs a person,
and writes the full result to `comparison.json` in the candidate's directory. Keep that file with
the capture whenever the result decides something. The baseline must be the live site or its pinned
Pages deployment, and its own capture must have passed every check.

A capture takes about two minutes. Take it on a quiet machine: a game or another test suite running
alongside slows the Lighthouse runs and can time out the browser checks.

A site is a profile in `scripts/parity/sites/`: its routes, variants, files, masks and browser
checks, plus any other addresses that must redirect to it. Adding one there and to `SITES` covers
another site. The two are `caitlyn` and `holland-vip`.

## Sample HTTPS continuity during recovery

Run the probe from an external client. Use a successful Pages check to select a pinned
deployment URL and its independently verified Next.js build ID. The Worker manifest's
`buildId` is a different identifier. Use `caitlyn` or `holland-vip` for the site.

```bash
node scripts/probe-recovery.mjs --site caitlyn --fallback <pinned-pages-origin> --build <pages-next-id>
```

This reads the public homepage and fallback together three times, waiting five seconds
between rounds. Both must serve the expected title and pinned build over HTTPS with status 200. A redirect, timeout, failed request or mismatch stops the probe. This checks the
current Pages route without starting a recovery clock.

For an authorized isolated routing rehearsal, use a separate HTTPS origin that initially
serves the approved starting build. Supply the actual owner authorization time in UTC
and choose enough samples to cover the transition and at least two observations afterward.

```bash
node scripts/probe-recovery.mjs --site caitlyn --target <isolated-origin> --fallback <pinned-pages-origin> --build <pages-next-id> --from <starting-next-id> --authorized-at <YYYY-MM-DDTHH:mm:ssZ> --samples 60
```

The probe only reads. It never switches traffic or pauses publishing. The target must start
on the named build, reach the pin and stay there. The fallback must stay pinned throughout.
The last sample must finish within 15 minutes of authorization. Keep the timestamped JSON
lines, exit status and separate verification results with the rehearsal evidence. A nonzero
exit or incomplete run cannot establish continuity. Sampling cannot exclude outages between
requests or prove writer suspension, backup restoration, emergency access or browser behavior.
Include those checks in the full recovery time before accepting readiness.

## What each result means

| Severity   | Meaning                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `BLOCK`    | A routing, content, content type, security header, SEO, analytics or browser regression, or missing evidence     |
| `REVIEW`   | A caching, compression, layout, pixel, environment or GitHub data change, or one to any other header, to explain |
| `ADVISORY` | A performance median at or past its threshold; never changes the verdict                                         |
| `ACCEPTED` | A header difference the owner has accepted on this site's Worker; never changes the verdict                      |
| `SKIPPED`  | A check this kind of target cannot answer, with the reason                                                       |

Screenshots need review above 0.1% changed pixels, where a pixel counts once a channel moves by more
than 8 of 255, or on any size change. Performance is flagged at a 5-point score drop, 10% LCP
growth, 0.02 CLS, 20% TTFB growth or 5% transfer growth.

Every HTML answer, error pages and URL variants included, is compared by its metadata, links and
text. Build output is compared by type, because Next.js renames a chunk whenever its bytes change:
every candidate asset must load with the baseline's headers, apart from the accepted differences
below, and the font files must be identical. Assets are found by following references, so a file
that nothing references, such as a per-build manifest, is not captured.

## Differences accepted on a Worker

Workers Static Assets answers some headers differently from Pages. The owner
[accepted four differences](https://github.com/jwh3times/holland-vip/issues/368#issuecomment-7980914683)
for Caitlyn on 23 December 2026, and that comment gives the reason for each. They
[accepted the same four](https://github.com/jwh3times/holland-vip/issues/369#issuecomment-8055773158)
for Holland.VIP on 24 December:

- Scripts are `text/javascript`, not `application/javascript`.
- HTML, CSS and plain text name no charset. They were `; charset=utf-8`.
- A 404 answers `Cache-Control: public, max-age=0, must-revalidate`, not `no-store`.
- `Access-Control-Allow-Origin: *` is gone.

`compare` lists them as `ACCEPTED` when the candidate is a `preview`. Only those exact values count:
any other content type, cache lifetime or allowed origin is still reported, and so are the same
differences on another kind of target or on a site they are not accepted for. That includes a `live`
capture taken once the domain is served by a Worker. They are `ACCEPTED_ON_PREVIEW` in
`scripts/parity/compare.mjs`. Add to it only what the owner has accepted for that site. The local
Workers runtime does send the charset, so only a hosted Worker shows that it is missing.

## GitHub data

`holland.vip` bakes in the Hobby Projects' repository data and the Contribution Activity when it is
built, so two builds of one commit can differ. The page text, the metadata and the screenshots mask
those parts, and the ones that follow the build date: years of experience, the current role's
duration and the copyright year. The screenshots still show the years of experience in the hero's
terminal and the Biography. The capture reads the data itself into `http.githubData`, and `compare`
judges it on its own as `github data`:

- `BLOCK`: a card that is gone or has no repository line, a calendar that is empty, has a gap or
  covers less than a year, a total that disagrees with the calendar's days, no source marker, or a
  candidate whose data was not captured.
- `REVIEW`: data that went backwards. The candidate was built from the committed snapshots, its
  repositories or calendar are older, a repository has fewer stars, or it shows fewer contributions
  on the days both captures cover. In a build from live data, the last one points to another token or
  account.
- Newer data passes: later pushes, more stars, and more contributions.

A baseline must come from live data, so a site serving the snapshots is refused as one.

Browser checks cover what the masks hide. They record the heatmap's colour at each level and the
timeline's colours in both themes, measure every timeline bar against the dates in the career log,
and hold the years on the page to the build date in the sitemap. Besides the masks, the screenshots
differ from what a visitor sees in two ways: sections that skip painting while off screen are all
painted, and the heatmap keeps one height, because a calendar that starts a new week gains a column
and shrinks.

To see what the site serves while GitHub is down, build with every request to it failing, from a
checkout with no `.next/cache`, then capture and compare the export. The verdict is `review`, and
`github data` is the only check that reports anything:

```bash
NODE_OPTIONS="--import=./scripts/parity/github-outage.mjs" npm run build
```

## Checks only the live domain can answer

Cloudflare changes these on the custom domain and on no preview or `pages.dev` host, so another kind
of target lists them as skipped. They must be checked on the live domain after a switch.

- Plain HTTP redirecting to HTTPS, and `www.holland.vip` redirecting to the same path on
  `holland.vip`.
- The four-hour cache lifetime and byte ranges on static files. Elsewhere they must revalidate on
  every request, and any other lifetime is reported.
- Email obfuscation and the script-detection snippet in the HTML, and the managed crawler rules
  ahead of the site's own `robots.txt`. The capture undoes the first and fingerprints the last
  apart, so a page's links and text and the site's own rules still compare on every target. The
  live domain also sends no `ETag` for what Cloudflare rewrites.
- Delivery to Web Analytics. Pages also adds the beacon on `pages.dev`, so a rollback target must
  carry it. A live site or a rollback target with a page that does not load exactly one is refused as
  a baseline. An export or a preview must not, and a preview must answer `noindex`.
- Whether the site is open to search, when the candidate is a rollback target: `pages.dev` adds its
  own `noindex` to a pinned deployment.

An export also skips performance, compression, `ETag` revalidation and headers only a host adds. A
preview or a rollback target answers those.

## Environment

Pixels and timings only compare within one environment, so a capture records its platform, CPU and
Chromium version and `compare` skips both when they differ. It also skips medians from different
Lighthouse versions. Either difference needs review, so neither comparison can pass. To compare
elsewhere, such as in CI, first recapture the baseline there from the pinned Pages deployment
(`--kind rollback`). Its URL is in the private companion's `verification/` folder.

## Proving the comparison

`scripts/parity/mismatch-fixture.mjs create <site> <export> <new directory>` copies an export and
breaks one thing per kind of evidence. Capture the copy with `--kind export`, compare it, then run
`mismatch-fixture.mjs check <comparison.json>`, which fails unless every fault was reported where it
was made. The untouched export must pass the same comparison.

## Baselines

Each baseline is a `capture.json` and its screenshots in `docs/baselines/<site>/`. Its
`comparisons/` folder holds the results that proved it: the intended export and the pinned
deployment, which pass, and the mismatched copy, which fails. `worker.json` is the site's first
Worker, which passes with the accepted differences. `holland-vip` also has `outage.json`, the same
commit built with GitHub unreachable, which needs review. Keep all of it for at least 90 days after
the site's cutover and through any longer rollback window. Replace a baseline only by recapturing the
live site, never by hand.

**Caitlyn, 22 December 2026.** Lighthouse measures the live page's LCP at either about 1.1 or about
1.8 seconds, and this capture holds some of each. The recorded median, 1762 ms, is from the slower
group. Read an LCP advisory, or its absence, against the `samples` of both captures
and not the medians alone: a candidate that always takes 1.8 seconds would raise none.

**Caitlyn's Worker, 23 December 2026.** `worker.json` compares build
`0686bb8b-2cc2-40ac-9187-643d92741a4b` of commit `0f70716`, which
[run 51254658021](https://github.com/jwh3times/caitlyn-holland-vip/actions/runs/51254658021)
deployed. The file names no commit, and knows the build by its Next.js build ID,
`_YIf3Sr-JOrtuV_h_vdyp`. It carries a TTFB advisory, 164 ms against 66 ms, from captures taken a day
apart. To separate the host from the day, `curl` then timed the first byte of both hosts alternately,
20 times each: the Worker's median was 228 ms (46 to 319) and the live site's 168 ms (79 to 326).
Those are not Lighthouse figures, so compare them only with each other. The ranges overlap too much
to say whether the Worker is slower.

**Holland.VIP, 22 December 2026.** All 55 responses send the policy `public/_headers` declares, so
no cached file still carried an earlier one. The live LCP falls into the same two groups here. This
capture's median, 1089 ms, is from the faster group, with one run of five in the slower. The pinned
deployment had three of five there, so its passing comparison carries an LCP advisory at 1719 ms.
Read an advisory against the `samples` in both halves of the comparison.

**Holland.VIP's Worker, 24 December 2026.** `worker.json` compares build
`6dade29d-ec34-429f-a37f-143f0adc534c` of commit `ae4afee`, which
[run 51714372844](https://github.com/jwh3times/holland-vip/actions/runs/51714372844) deployed. As
with Caitlyn's, the file names no commit, and knows the build by its Next.js build ID,
`7QJpz6XHGtMap5bMsIyA1`. The accepted differences are its only findings. All five of its LCP samples
are in the faster group.
