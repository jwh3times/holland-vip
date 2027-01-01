# Architecture

This document explains the stable boundaries that are not obvious from a single config or source
file. Commands, versions, and thresholds remain authoritative in `package.json` and their config
files.

## Static artifact

Next.js builds a fully static `out/` directory. `next.config.ts` sets `output: "export"` and
disables image optimization, so application behavior cannot depend on a runtime Node server,
request-time rendering, API routes, or runtime environment variables.

Cloudflare Pages builds from `main` and publishes `out/`. Production headers live in
`public/_headers`; a `headers()` block in Next config would not affect the exported site.
`public/_redirects` declares the permanent redirects Pages already gave addresses such as
`/index.html` by itself, one set per page, because Workers Static Assets would answer them with a
temporary one. Static assets live in `public/` and are referenced from application code with root
paths.

The application icons are generated, not drawn by hand. `scripts/generate-icons.mjs` holds the
Terminal "Window" mark (a dark panel tile, a title bar of three dots, and the prompt `$_` in the
dark green accent) as geometry on a 64-unit grid. It takes the `$` outline from the `geist`
package's Geist Mono Bold TTF, so no icon depends on a font, and writes `public/icon.svg`,
`favicon.ico` (16, 32 and 48 px), `apple-touch-icon.png`, `icon-192.png`, `icon-512.png` and
`icon-maskable-512.png`, drawing the rasters in Playwright's Chromium. The tab icon (`icon.svg` and
the ICO's 16 px image) drops the title bar, which is noise at that size; the Apple touch and
maskable icons are opaque and full-bleed, and the maskable mark is scaled into the 80% safe zone.
The same script draws the Open Graph image, `public/og-image.png` (1200×630, opaque), that the
metadata's `openGraph` and `twitter` images point at: the window mark, the hero's name and role,
and a terminal panel with the hero script's `whoami` command and output, in the same dark tokens.
Its text is set in the `geist` package's TTFs, loaded into Chromium as web fonts, and the script
fails if one lacks a glyph or anything comes within 60 px of an edge. Bare Node cannot import
`content/hero.ts`, so the script copies those strings, and a test fails when they drift; the image
carries no years of experience, which it could not keep current. Run
`node scripts/generate-icons.mjs` after changing the mark, the dark tokens it copies or those hero
lines, with Playwright's Chromium installed (`npx playwright install chromium`), and commit what it
writes; `tests/unit/icons.test.ts` holds the files' sizes, opacity and colours, the safe zone, the
Open Graph image's margin, text and metadata, the generator's glyph and margin guards, and the
manifest's colours to the viewport's dark `themeColor`.

## Page composition and content

`app/page.tsx` composes the single-page portfolio. The four numbered sections — Hobby projects,
Career & stack, Impact and Professional work — are an ordered list, and `numberAt(index)` derives
each one's `01` … `04` from its position. Every section in the list always renders, so the numbers
never skip: missing GitHub data removes only the repository metadata it feeds, never a section.
Sections receive their number as a prop and never choose it. The Hero before the list, and the
About README and Contact after it, are unnumbered, and the status bar closes the page as its
footer. Every section sits on `--bg`: there are no alternating section surfaces.

The whole page renders without JavaScript, so the app has no `loading.tsx` or other Suspense
boundary above it. The async page awaits its build-time GitHub fetches, so such a boundary would
make the static export ship its fallback visibly and the real page in a hidden block that only
React's inline script reveals (#259). `tests/no-javascript.spec.ts` loads `/` with JavaScript
disabled and requires the hero heading and Contact to be visible.

The hero (`#top`) is a server component, so its h1 and stats are in the static HTML. It receives the
build-time contribution calendar from the page and counts its stats from it: the calendar's total
for "contributions / 12mo" and the sum of its last 30 days for "contributions / 30d", whichever
source supplied it, with a dash when the calendar is empty. Its terminal window,
`components/hero-terminal.tsx`, is the only client part. It types the script from
`content/hero.ts` and keeps a live clock. The clock and the typed text render empty on the server
and through hydration, so neither can mismatch. An invisible copy of the full script, in the same
grid cell as the typed text, holds the finished height at every width on top of the 340px floor, so
typing never shifts the page. Under reduced motion it renders fully typed with no blink. The window
is `aria-hidden`, and the hero carries a visually hidden summary from content in its place.

Career & stack (`#career`) replaced the Experience, Skills and Education sections. Each Experience
stores its `start` and `end` as a year and month, `end` being `null` for the current role, and
`lib/role-dates.ts` derives the period label, the `Ny` / `Nmo` duration and the timeline bar from
those dates and the build date, so the three can never disagree. The timeline axis runs from January
2013 to the build date plus 0.1 year, with gridlines at odd years. `CareerSection` derives all of
this on the server and hands it to `components/career-log.tsx`, the section's one client component,
which holds the timeline and the `git log` and their shared open role. A timeline row opens its role
in the log, a log row toggles its own, and the current role starts open. Both are native buttons,
so Enter and Space work, and the log's collapsed highlights stay in the DOM as `hidden` so each
`aria-controls` target always exists. Education is the log's one-line root. The `skills.json`
inventory, the Agent Skills panel, Current Explorations and the Contribution Activity heatmap are
server-rendered beside and below it. The heatmap keeps a 640px minimum width and, on a narrow
screen, scrolls sideways inside a focusable region. `components/ui/panel.tsx` is the design's
bordered "window" with a shell-prompt header row.

Hobby Projects (`#projects`) replaced the Open Source section, and Professional Work moved to
`#work`. `HobbyProjectsSection` renders one card per project in `content/hobby-projects.ts` and
matches each to its build-time repository data by name (see Build-time GitHub data). Each card's
screenshot is `public/projects/{slug}.png`, a 1600×800 capture rendered through `next/image` with
the project's `screenshotAlt` as its alt text and the status pill overlaid. Its 16:8 box is reserved
before the lazy image loads, so loading it shifts no layout. `components/hobby-project-card.tsx`
is the section's one client component. Hovering a card, or focusing anything inside it, makes it
active: its border and shadow take its accent, it lifts, and its mini terminal replays the sample
output one line every 380ms (`REPLAY_STEP_MS`). Only the move from idle to active starts a replay,
so moving focus within a card does not restart it. Hidden lines keep their space and stay in the
accessibility tree, so a replay never shifts the layout. An idle card shows every line at 72%
opacity. Under reduced motion there is no replay and no lift.

Impact (`#impact`) replaced the Problem-Solving and Technical Capabilities sections and took the
Career Highlights and Technical Achievements out of About.
`ImpactSection` renders the four as lists, each named by a heading only screen readers hear. Its
copy and those two records live in `content/impact.ts`. Every figure is stored exactly as shown,
sign included (`+15%`, `−83%` with U+2212), as is each Problem-Solving Highlight's headline `metric`
in `content/problem-solving.ts`, so the section derives no sign or format from an accent.

Professional work (`#work`) renders the anonymized Professional Projects from
`content/projects.ts` as a list of `private/{slug}` cells on a hairline grid: a 1px gap over the
`--line` colour, safe because the 520px minimum keeps it to one or two columns. Its "private repos
· anonymized" pill is the section's heading accessory. About (`#about`) is the Biography as a
README panel, kept anchorable so old links still land but out of the nav. Contact (`#contact`) is
the `./contact.sh` prompt, the address as one large mailto link, and the social buttons; its `h2`
is visually hidden because the prompt stands in for it. `components/ui/cta.tsx` is the one button
style, shared by the hero and Contact. `components/status-bar.tsx` is the editor-style footer. It
is server-rendered with the copyright year fixed at build time, and only the theme name,
`components/resolved-theme-name.tsx`, is a client component: it names the theme actually painted,
`dark` or `light`, and renders an empty placeholder until mount, since the static HTML cannot
know it.

Portfolio prose lives in typed modules under `content/`. Section components import and render
those records, which keeps a resume edit independent from layout code. Contact identity and social
URLs live in `lib/site-config.ts`; metadata lives in `app/layout.tsx`. The homepage emits a static
schema.org `Person` and `WebSite` graph from that shared identity configuration in `app/page.tsx`.

The portfolio intentionally has no notes or blog section. The Current Explorations communicate
active learning without implying a publication cadence, and a stale, sparsely maintained blog
would weaken that signal. Reconsider a publishing section only when the owner wants one and can
sustain a defined cadence.

`components/ui/section.tsx` owns the section shell, vertical rhythm, the heading row (the mono
number, the `h2`, and an optional right-aligned accessory), and the typed anchor registry. Every
section it renders carries `content-visibility: auto` with a 900px intrinsic-size estimate, so the
browser skips layout and paint for sections far below the fold. That keeps first-load main-thread
work inside the Lighthouse TBT budget, and the content stays in the accessibility tree and
find-in-page. Because skipped sections are not painted and their animations do not advance, the axe
spec renders every section before it scans.
`SECTION_IDS` lists anchorable sections and `NAV_SECTION_IDS` selects the navigable subset:
`projects`, `career`, `impact`, `work` and `contact`. `top` (the hero) and `about` (the
Biography) are deep-link-only.
Navigation labels form a total record over that subset so missing or invented links fail to
compile. `components/Navigation.tsx` is the sticky 52px header: a shell prompt, built from the
contact address in `lib/site-config.ts`, linking to the hero's `#top`; the section links, as a row
that scrolls sideways on narrow screens rather than collapsing into a menu; and the theme toggle.
It holds no state, so it stays a server component.

## UI vocabulary

Theme colors are the Terminal design's tokens, CSS custom properties in `app/globals.css`: `--bg`,
`--panel`, `--panel2`, `--line`, `--line2`, `--fg`, `--mute`, `--dim`, the four accents `--a-blue`,
`--a-purple`, `--a-green` and `--a-orange`, and the empty heatmap cell `--heat0`. Light values sit on
`:root` and dark values under `.dark`. A `@theme inline` block exposes each token as a Tailwind color
(`bg-panel`, `text-mute`, `border-line`, `text-a-green`), so a utility reads the live token and the
theme swap recolors it without a `dark:` variant. The same block defines `--shadow-terminal`, the
hero terminal window's drop shadow (`shadow-terminal`). Where a value departs from the design
handoff, it is for WCAG AA: `--dim`, dark `--mute` and the light accents are adjusted so every text
token clears 4.5:1 on `--bg`, `--panel` and `--panel2`, and each accent on its own 14% tint.
`tests/unit/globals-css.test.ts` computes those ratios from the stylesheet, which matters because
axe only measures the colors a rendered page happens to use.

The pre-Terminal token names (`--background`, `--heading-text`, `--card-white`, and the rest)
served as aliases while the redesign shipped section by section, and are gone.
`tests/unit/globals-css.test.ts` fails if one is declared or read again.

Components compose classes with `cn()` from `lib/utils.ts`. `app/globals.css` also defines these
project-specific utility classes:

- Decorative treatments: `gradient-text`, `glass` (the header's frosted bar), `heatmap` (the
  contribution grid's cells, filled by `data-level`)
- Animation: `animate-blink` (the hero terminal's cursor), `animate-status-pulse` (the hero's
  status dot) and `animate-rise` (an opened career log role's highlights and a replaying Hobby
  Project card's sample-output lines), each switched off under reduced motion by its caller

The four accent names and every associated token live in `lib/accent.ts`. Each token reads the
accent's `--a-*` variable, with tinted fills written as `color-mix(in oklch, var(--a-X) N%,
transparent)` at the design's four steps: 12% (chip), 14% (bar), 30% (hover) and 55% (border glow),
plus 70% for a selected timeline bar's shadow and 60% for an active Hobby Project card's wider
`activeShadow`. The contribution heatmap's green ramp, from the
empty `--heat0` cell to the full accent, is the `.heatmap` rule in `app/globals.css`, keyed by each
cell's `data-level`, so its ~370 cells carry no class strings. Components read the token they
need from that table; they name an accent rather than rebuilding background, border, and text class
combinations.

Type is Geist for UI text and Geist Mono for labels and terminal text, both from the `geist` package
and served through `next/font/local` (`app/fonts.ts`). They are self-hosted under
`/_next/static/media`, so the build fetches no font and the `font-src 'self'` CSP is unchanged. Their
variables map to Tailwind's `--font-sans` and `--font-mono`. Only Geist Sans is preloaded: a preload
competes with the hero's LCP text on a throttled connection, and Lighthouse's simulated LCP counts it
whether or not anything renders in that face.

`next-themes` applies light/dark mode through the root class. The theme defaults to `system`, so a
first visit follows the OS colour scheme. The header's toggle cycles the stored choice auto → dark →
light → auto, labelled `◒ auto`, `◐ dark` and `◑ light`, and its `aria-label` names the current
state and the next action ("Theme: auto (dark). Switch to dark."). A component that reads theme state
uses the shared `useMounted` guard in `lib/use-mounted.ts` and renders stable
placeholder markup through hydration. The root `<html>` is the only element that suppresses the
expected hydration warning.

## Build-time GitHub data

The homepage resolves the Hobby Projects' repositories and contribution history during the build.
`lib/github-fetch.ts` owns the shared request policy: build User-Agent, explicit anonymous access,
optional bearer token, force-cache behavior, a per-request timeout, non-OK failure, and fallback
support. The timeout matters because fallback only engages once a request settles or rejects, so
without a deadline a stalled connection would hold the build rather than degrade. Its
`GitHubTimeoutError` is intentionally distinct from the status-bearing response error, keeping a
timeout on the transient side of the classification below.

`lib/github.ts` and `lib/github-contributions.ts` validate their committed snapshots before use.
Repository REST requests are anonymous even when a build token exists; only contribution GraphQL
requests use that credential. The shared repository normalizer requires `private: false`, public
visibility when supplied, and the requested owner, name, full name, and canonical HTTPS GitHub URL.
API read access alone does not establish public disclosure eligibility.

Repository fallback is selected per allowlisted repository. A 404/410 or a rejected live payload
omits that repository, including its old snapshot; a transient network, timeout, rate-limit, or
server failure uses its reviewed committed record. Partial or rejected results mark the build source as
`fallback`. Snapshot refresh aborts without writing either file if any repository is rejected.
Before making a Hobby Project's repository private, remove it from both the allowlist and committed
snapshot: offline builds cannot discover a visibility change, and old public artifacts/history
are not erased by a subsequent build.

The allowlist is `HOBBY_PROJECT_REPOS` in `lib/github-repos-contract.mjs`. It names the same set as
the `repo` fields in `content/hobby-projects.ts`, and a unit test fails when the two differ. The
Hobby Projects section always renders all four cards: repository data only adds each card's
`★ n · pushed YYYY-MM-DD` line (stars only when there are any), so a missing, unavailable or
rejected repository removes that line and never a card or the section.

Contribution failures use the validated contribution snapshot. An invalid snapshot degrades to
empty data. These fallbacks let local builds and CI on pushes and pull requests succeed without
credentials or a GitHub response. A CI dispatch on `main` requests a
[Worker refresh](#worker-deployment) and fails before uploading the export if either source falls back.

The repository allowlist/normalizer and contribution query/normalizer live in plain `.mjs` modules
so the standalone Node refresh script imports the production contracts without a TypeScript build
step. `npm run refresh:github-snapshots`, run through the private process-scoped credential
template, validates all upstream responses before replacing both committed snapshots. Review both
JSON diffs and run the fallback tests before committing them. The
[weekly refresh](#worker-deployment) updates the deployed site between snapshot commits.

The static homepage writes `data-github-data-source="live"` on its main element only when both
repository and contribution requests succeed. If either request falls back—including when a
committed snapshot is malformed and degrades to empty data—the marker is `fallback`. This exposes
the build result to production checks without rendering UI or disclosing request details.

## Test and delivery topology

Vitest and Testing Library cover modules with meaningful executable seams. Coverage policy lives
in `vitest.config.ts`; pure-JSX section and UI shell modules are excluded from line accounting and
asserted through seam tests instead. Next modules that only work under Next's compiler
(`next/image`, `next/link`, `next/font/local`, and the `geist` faces built on it) are aliased in
`vitest.config.ts` to stand-ins under `tests/unit/mocks/`, so components and the root layout render
in jsdom.

Playwright starts its own server, unless `PLAYWRIGHT_BASE_URL` names a deployment or a server
already running, which it then tests instead. Local runs cover the configured desktop and mobile
projects. CI builds once, uploads `out/`, then runs the Chromium-engine projects against that
downloaded artifact. `tests/global-setup.ts` refuses to run against an unrelated service already
listening on port 3100. A separate weekly and manually dispatchable workflow builds one static
export, fans out Firefox and WebKit into independent jobs, and uploads an engine-specific report
from each. This adds cross-browser regression coverage without extending routine merge checks. The
axe scans in `tests/accessibility.spec.ts` first wait for every finite animation to finish, because
a mid-fade element's blended color is not the one a reader sees; infinite animations are not waited
on.

Lighthouse CI measures the same downloaded static export in a separate advisory merge-time job.
Its versioned configuration collects five runs through Playwright's managed Chromium and evaluates
the representative median run against performance, best-practices, paint, blocking-time, and
layout-shift budgets. The command fails locally when a budget regresses; CI currently allows the
job to fail without blocking a merge and retains its generated reports for diagnosis.

### Lighthouse merge policy

Keep Lighthouse advisory, with the existing budgets and five-run collection unchanged. A budget
failure can merge; the maintainer accepts responsibility for inspecting the retained report and
triaging a repeatable regression. Lighthouse is not a required status check. This
separates an actionable performance signal from a merge guarantee.

The decision for [#146](https://github.com/jwh3times/holland-vip/issues/146) used 12 retained CI
artifacts from September 3–6, 2026: 60 measurements, all within every configured budget. The
selected representative runs ranged as follows:

| Metric                   | Representative range | Budget at decision |
| ------------------------ | -------------------- | ------------------ |
| Performance score        | 0.92–0.94            | ≥ 0.85             |
| Best-practices score     | 0.96                 | ≥ 0.95             |
| First contentful paint   | 911–920 ms           | ≤ 2000 ms          |
| Largest contentful paint | 3154–3219 ms         | ≤ 3500 ms          |
| Total blocking time      | 60–131 ms            | ≤ 300 ms           |
| Cumulative layout shift  | 0                    | ≤ 0.1              |

The sample comprises runs `33764693002`, `33776404124`, `33776686492`, `33797707336`,
`33856815187`, `33907264077`, `33907461839`, `33907891920`, `33908412143`, `34002630530`,
`34003716243`, and `34030312479`. The range above records decision evidence; `lighthouserc.cjs`
remains authoritative for budgets. CI retains Lighthouse reports for seven days.

This is encouraging evidence, not an observed flaky gate: no sampled measurement failed. However,
the sample covers only a short period and mostly maintenance changes. Across individual runs,
performance ranged from 0.89 to 0.94, LCP reached 3305 ms, and blocking time reached 255 ms.
Representative selection reduces variation; it does not prove behavior across future runner or
browser changes. The nearest representative LCP is about 281 ms below its limit and the
best-practices score is 0.01 above its floor. Those margins do not justify widening budgets or
claiming long-term merge-gate reliability from this sample.

Reconsider enforcement if advisory review misses a confirmed regression, or when a longer baseline
covers substantive page changes and runner/browser updates. Promotion must both remove the
workflow allowance and add the Lighthouse job to the ruleset's required status checks; changing only
`continue-on-error` would not prevent merges under the current required-check configuration.

### Deployment and release checks

Production deployment is independent from GitHub Actions CI. The daily and manually dispatchable
smoke workflow runs `npm run smoke:production` against the deployed site. That command checks the
homepage identity, public metadata artifacts, RFC 9116 security.txt, 404 behavior, and www-to-apex
redirect, with contract-specific diagnostics. The homepage and the 404 must both carry the full
security-header contract.

The Content-Security-Policy is compared directive by directive against the policy declared in
`public/_headers`, which stays the single source of truth: a missing directive, an undeclared one,
and a widened source list each fail, and reordering or case does not. Comparing whole directives
rather than testing for substrings is what lets the check see a response that keeps
`default-src 'self'` while opening `script-src`. The remaining headers are still substring
assertions, which suits their fixed single values. The security.txt assertions cover the live
`Contact`, `Canonical`, `Policy`, and an unexpired `Expires` — an expiry lapses with no deploy to
notice it, so the daily run is what catches it. While Pages serves production, the refresh workflow
calls the Cloudflare Pages deploy hook, polls the returned deployment ID through the Pages API until
it succeeds or fails, then verifies both that deployment's URL and the production homepage report
live GitHub data. Release tags and changelog sections follow
[ADR 0006](adr/0006-stamp-changelog-on-tag.md): each branch writes a `changelog.d/` fragment, and
`version.yml` stamps it into a dated section and tags the merge commit, so open PRs merge in any
order ([Merging into main](agents/releases.md#merging-into-main)).

`main` is protected only by repository rulesets, which also hold its required status checks
(`gh api repos/jwh3times/holland-vip/rules/branches/main` lists them). The release GitHub App that
pushes the stamp commit is the ruleset's bypass actor, but no actor can bypass classic branch
protection's required checks, so `main` carries none: adding it back blocks every release.

The scheduled production smoke workflow also opens the deployed homepage in Chromium. It rejects
browser errors, failed requests, duplicate or manually embedded Cloudflare Web Analytics scripts,
and missing RUM delivery. Cloudflare Pages owns the single Analytics injection; application code
does not embed a second beacon. This browser check covers edge transformations that are absent from
the static build artifact and invisible to the HTTP-only smoke assertions.

### Workspace release rehearsal

Run `node --test scripts/rehearse-releases.test.mjs` to repeat the offline CI rehearsal.
It imports two disposable repositories and verifies each final standalone tag against its
source tip. The first-parent baseline prevents replay. Until an app has a scoped tag, its
declared version is the first release, so the fixture seeds it with the next patch after
the verified tag.

The rehearsal races a second merge against an atomic push, then retries from a fresh clone.
It reconstructs release titles, notes and source links from the annotated tags and stamped
changelogs. GitHub Releases and deployments use local stand-ins. The fixture supplies dependency
consumers and compares synthetic outputs. It leaves the live single-site workflow unchanged.

The [release tooling fixtures](https://github.com/jwh3times/skills/blob/2e5013da0416c14eeb47df290a6ad27491aceb4f/scripts/stamp-changelog.test.mjs)
exercise the proposed workspace layout separately from this site's release workflow. In a
disposable consumer, the local skills installer copied the release skills from that revision
and upstream `consumer-sync.mjs` copied the three canonical release scripts and their tests.
The installed scripts matched the checkout byte for byte. The fixtures cover the following cases.

| Input                                                                                                   | Observed result                                                                                                                        |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Root `Product directory` set to `apps`, Alpha tagged at `1.1.5`                                         | Alpha predicts `1.1.6` and Beta starts at its declared `2.1.0`.                                                                        |
| Alpha fragment and dated root note                                                                      | Beta still needs its own fragment. Invalid dates and root version headings fail.                                                       |
| Development update, then a root lockfile update approved for Alpha, then a shared production dependency | No tag, then `alpha/v1.1.0`, then `alpha/v1.1.1` and `beta/v2.1.0`.                                                                    |
| Two baselines and a shared merge                                                                        | An invalid second baseline leaves the tree clean. Valid baselines produce one stamp commit. Repeating the batch leaves HEAD unchanged. |

Run `node --test scripts/next-version.test.mjs scripts/check-changelog.test.mjs scripts/stamp-changelog.test.mjs`
in the installed fixture to cover these cases, the default `products/` layout and single-product
releases. The [land fixture](https://github.com/jwh3times/skills/blob/2e5013da0416c14eeb47df290a6ad27491aceb4f/scripts/land.test.mjs)
uses simulated GitHub responses to verify that another product's tag on the same merge cannot
satisfy a release check. The trusted workflow must verify Dependabot identity and select each
affected app before passing a dependency merge. A shared lockfile alone cannot identify consumers.

### Repository recovery

The [history recovery procedure](history-recovery.md) covers read-only capture of both public
repositories, offline restores, live comparison and a disposable import and reversal. CI exercises the procedure
with local Git fixtures. Keep real backups and inventories outside the checkout.

### Worker deployment

For the [hosting migration](https://github.com/jwh3times/holland-vip/issues/363), Pages still serves
`holland.vip`. Keep Workers Builds disconnected. The Worker has only its `workers.dev` address,
named by the repository variable `WORKER_URL`. Keep routes, domains, bindings and scripts out of
`wrangler.jsonc` until the approved cutover.

- **Refresh build (repo data)** runs Mondays at 08:00 UTC and manually on `main`. The repository
  variable `REFRESH_HOST` selects one writer. Unset or `pages` uses the Pages hook. At approved
  cutover set it to `hold` and drain refresh, CI and publisher runs before switching traffic.
  Any unrecognized value including `hold` fails visibly without requesting a build. After routing
  and verifying the Worker, set `worker`. Reverse the same hold and drain before returning to
  Pages. Verify each variable change. The hold applies only to **Refresh build (repo data)**.
  Use the publishing pause below to prevent pushes and direct CI dispatches from publishing
  during recovery.
  The Worker job only dispatches **CI** on `main`. Follow **CI** and **Deploy Worker** for
  completion. Neither dispatch pushes a commit or triggers **Version**.
- **CI** builds once. On `main` it uses the read-only GitHub token for contributions and retains
  `static-site` for 90 days. A push permits the usual snapshot fallback. Start CI by hand on `main`
  with `requested` blank for a refresh that requires live GitHub data and publishes even if
  the output matches.
  A fallback raises an Actions error before artifact upload. Retry with a new CI run.
  A successful refresh records `refresh: true` in the manifest. Before publishing a refresh,
  the publisher checks both that flag and the live data marker on the exported homepage.
  Deployment verification and monitoring check the build identity on `workers.dev` and,
  once routed, on `holland.vip`. For a refresh, each host must also return HTTP 200 and the
  live data marker in the same homepage response after its smoke check.
- **Deploy Worker** takes successful CI runs from pushes and dispatches on this repository's
  `main`. A routine
  publication skips unchanged output and reports the candidate and live identities. The public
  `build.json` names the site, checked-out commit, build ID, time, CI run and attempt. Only builds
  of `main` add a fingerprint and an exact digest. Both cover the export excluding the manifest
  and include the hosting settings. The fingerprint ignores the Next build ID, sitemap timestamps
  and font adjustment tag position. Changes to baked GitHub data count.
- Playwright runs against that export under the Workers runtime and its real CSP before upload.
  The publisher checks the exact bytes, including a separate hash of the tested manifest. It uses
  the workflow's trusted `main` tooling even for recovery, so the retained export must still match
  the hosting settings. Only deploy and status receive `CLOUDFLARE_WORKERS_API_TOKEN` from
  `holland-vip-production`. Its deployment branch policy must admit only `main`.
- The whole publisher run, including preflight, shares one queue with monitoring. Before upload,
  the publisher rechecks CI, newer passed runs and the pause. A missing `publishing-paused` label
  blocks publishing. Open an issue with that label to pause. While paused, routine runs skip
  publication and requests to refresh or redeploy fail. To restore a known good build, run
  **Deploy Worker** on `main` with **recover** and set `ci-run` to its CI run ID. An empty
  `ci-run` selects the newest successful build. Close the issue to resume, then use
  **redeploy** for the newest successful build. Keep the label on closed pause issues. Routine
  and refresh CI runs started at or before the last pause closed remain ineligible even on retry.
  For dispatched refreshes the publisher also checks the original request time in the manifest.
- **Worker Monitor** checks the newest retained `worker-deployment-record` from **Deploy Worker**
  daily and on demand. Records expire after 90 days. If none remain, redeploy to create one.
  If the CI export has also expired, run **CI** on `main` to build and publish a fresh export.
  After upload, the publisher reads deployment status up to six times, waiting five seconds
  between reads because the first can still show the previous deployment. Verification records
  the build, published version, last observed deployment ID and traffic allocation even if
  the allocation never settles. The publisher checks the served build only when the status
  lists exactly one version, the published one, with 100% of traffic. A failed status command
  can leave no new record. The monitor has no Cloudflare credentials. It checks the served
  build against the record and cannot detect a later traffic change that serves identical
  bytes. Both workflows check identity, HTTP and
  Playwright. The Worker address must send `noindex` and omit analytics. The live
  site must serve a different build until Wrangler reports the custom domain. Then both identities
  must match before smoke checks, including the production redirect and browser checks. A failure
  raises an Actions error with recovery instructions.

A green run is not parity with production: compare the deployment with the baseline as
[Site parity](site-parity.md) says. The `noindex` rule in `public/_headers` names the `workers.dev`
host, so it never reaches the site's own domain. `tests/unit/worker-hosting.test.ts` serves
`wrangler.jsonc`, `_headers` and `_redirects` in the real Workers runtime.

### Worker previews

`.github/workflows/worker-preview.yml` publishes the export CI built for a pull request, unchanged, as
a Worker Preview on `workers.dev`. It runs when CI passes on one of this repository's own pull
requests. For a fork's or Dependabot's, a maintainer starts it by hand on `main` with the pull request
number and the full SHA they reviewed, which must still be the newest commit and have a successful CI
run. It is not a required check: it reports in one pull request comment, with the preview's address,
the address of that build alone, the tested commit and the result.

- **Nothing from the pull request runs with the credentials.** The workflow, its scripts, Wrangler and
  `wrangler.jsonc` come from `main`. CI gives its export a `build.json` as well, and
  `scripts/validate-preview-export.mjs` refuses an export that holds anything but static files or whose
  `build.json` does not name that CI run and the pull request's commit. A pull request's own
  `wrangler.jsonc` change therefore does not show in its preview. The preview of one that changes the
  Content-Security-Policy, or adds a file type that script does not list, fails until the change is on
  `main`.
- **Previews live on their own Worker**, `holland-vip-preview`, because Cloudflare has no role that may
  publish a Worker's previews but not deploy it. Preview URLs are on for that Worker and off in
  `wrangler.jsonc`, which describes the production one; its empty `previews` block must stay, since
  Wrangler publishes no preview without it.
- **The `holland-vip-preview` environment** holds a token for that Worker alone, as
  `CLOUDFLARE_WORKERS_API_TOKEN`, and its deployment-branch policy must admit only `main`. Before
  publishing, `scripts/verify-preview.mjs --check-authority` stops the run if the token reaches a
  production Worker or Cloudflare Pages.
- **Verification** requires a preview without bindings or a script of its own, and holds both addresses
  to the hosting checks of the Worker deployment above. If the newly created deployment record returns
  404, the verifier retries that record after 1, 2, 4 and 8 seconds. A persistent 404 or denied access
  fails verification before either address is checked. The `worker-preview-record` artifact keeps the
  result, also when verification fails.

`.github/workflows/worker-preview-cleanup.yml` removes a pull request's preview when it closes and,
daily or by hand, every preview without an open pull request. It runs on `pull_request_target` with the
same credentials, so it must never check out the pull request. GitHub blocks that trigger on public
repositories unless an Actions policy allows it: the policy `Worker Preview Cleanup triggers`, in the
repository's settings, must list each of the workflow's triggers, so a new one is added there too.

### Site parity

`scripts/site-parity.mjs` records what one deployment of a site serves and compares
it with a recorded baseline, for the hosting migration. [Site parity](site-parity.md) covers its use,
thresholds and the checks only the live domain can answer.

During recovery, `scripts/probe-recovery.mjs` [samples HTTPS continuity](site-parity.md#sample-https-continuity-during-recovery)
between a target and a pinned Pages deployment. CI simulates the transition with local fixtures.

## Agent and private-workspace boundaries

Agent skill and subagent artifacts follow [ADR 0002](adr/0002-agent-artifact-sync.md), and
`npm run lint:agents` keeps the authored sources correct when read from their mirrored copies. The
shared workflow skills, the ones the `shared-skills` block in `AGENTS.md` lists, install from
`jwh3times/skills` per
[ADR 0005](adr/0005-shared-skills-install-from-jwh3times-skills.md) and read this repository's facts
from the settings files under `docs/agents/`. The public repository/private companion boundary follows [ADR 0003](adr/0003-private-workspace.md); machine
recovery steps live in [Workspace bootstrap](agents/workspace-bootstrap.md).

Work state is not documented in this repository. Issues, the cross-repository `Holland.VIP` board,
and draft security advisories own it, per [ADR 0004](adr/0004-github-canonical-work-tracking.md) and
[Work tracking](agents/issue-tracker.md). How a ready Issue becomes a branch and PR is the
[development flow](../.agents/skills/open-pr/settings/dev-flow.md).
