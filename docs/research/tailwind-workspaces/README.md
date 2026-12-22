# Tailwind comparison in two npm workspaces

[Benchmark both Tailwind integrations on both sites](https://github.com/jwh3times/holland-vip/issues/359) · [raw samples](samples.jsonl) · [export and screenshot checks](results.json)

Both integrations produced the same CSS on each site. The webpack loader under Turbopack had lower median clean build times by 126.5 ms on Holland (4.5%) and 232.5 ms on Caitlyn (8.1%). The build ranges overlap on Holland. Four runs on one Windows machine establish local evidence, not a portable speed guarantee. The integration choice remains open.

## Measurements

Each cell shows the median in milliseconds followed by the observed minimum and maximum. Raw samples follow in trial order. A = PostCSS plugin, B = webpack loader. Each site ran AB, BA, AB, BA. These are both Next.js Turbopack builds.

| Site | Integration | Clean build | Dev first page | CSS edit visible |
| --- | --- | ---: | ---: | ---: |
| Holland | A | 2829 (2598–3431) | 2361 (2349–2582) | 258 (252–260) |
| Holland | B | 2702.5 (2589–2764) | 2325.5 (2294–2410) | 236 (226–240) |
| Caitlyn | A | 2877.5 (2815–2935) | 2257.5 (2243–2331) | 242 (232–258) |
| Caitlyn | B | 2645 (2561–2703) | 2201.5 (2136–2245) | 237 (228–242) |

| Site | Variant | Build samples | Dev samples | Edit samples |
| --- | --- | --- | --- | --- |
| Holland | A | 3431, 2826, 2832, 2598 | 2582, 2349, 2351, 2371 | 258, 252, 258, 260 |
| Holland | B | 2695, 2764, 2710, 2589 | 2338, 2294, 2313, 2410 | 226, 240, 237, 235 |
| Caitlyn | A | 2935, 2815, 2924, 2831 | 2331, 2257, 2243, 2258 | 232, 258, 236, 248 |
| Caitlyn | B | 2561, 2666, 2703, 2624 | 2245, 2206, 2197, 2136 | 242, 241, 233, 228 |

Clean means no .next or out directory. OS caches were not flushed. Build measures Next process start through exit, excluding header verification. Dev measures process start through the first complete HTTP 200 response, with 50 ms polling. Edit measures a real globals.css write until the changed custom property reaches Chromium. This differs from the earlier [file-touch benchmark](https://github.com/jwh3times/caitlyn-holland-vip/blob/5825eea1739442fc16a032229a5fcc7886fd93dc/benchmarks/tailwind-integration.mjs). Small deltas are sensitive to scheduling and browser polling.

## Compatibility

- Across eight builds per site the CSS hash was constant. Holland produced 45,142 bytes and 43 files. Caitlyn produced 40,512 bytes and 48 files. Every export included the homepage, 404 and headers. Caitlyn's export validator passed every time.
- Compared the last export of each pair. Three manifest paths per site used distinct Next build IDs. Ten common files per site differed in embedded build IDs or sitemap timestamps. After normalizing only those IDs and sitemap lastmod values, every file matched byte for byte.
- Each export ran the site's Playwright Chromium and Mobile Chrome projects without retries. Holland passed 120/120 per variant and Caitlyn 50/50 per variant. No Firefox, WebKit, live hosting, edge headers or live GitHub data checks were run.
- Full-page light and dark captures at 390×844 and 1440×900 had no horizontal overflow, page exceptions or HTTP error responses. Caitlyn matched exactly. Holland's four initial comparisons differed by 125, 119, 119 and 114 pixels respectively at the live terminal clock (maximum 0.00373%). Repeating Holland with fixed browser time yielded zero different pixels in all four pairs.
- A preliminary Holland PostCSS build failed with a missing static asset during CSS URL resolution. The relative Geist Mono path in [fonts.ts](https://github.com/jwh3times/holland-vip/blob/b754fb8fef1686c41dd09b1f5c27cf88d3d0bb46/app/fonts.ts) assumes app-local node_modules. Pointing both Holland variants at the hoisted font resolved it. This is a workspace migration prerequisite. The failed setup attempt is excluded from timing.
- PostCSS uses a conventional app-local plugin config. The loader replaces that config with a Turbopack CSS rule, coupling it to Next's loader support. Retain integration checks on framework upgrades. Both options need a workspace-aware build root. Keep the per-site CSS scan and verify hoisted font resolution. Benchmark scripts should resolve Next from the workspace.

## Reproduce

Use an empty disposable Windows directory, outside both checkouts, and free ports 3100 and 3200. Windows build 26300, Ryzen 7 5800X3D (16 logical processors), Node 26.14.0, npm 11.21.3, Next 16.5.3, Tailwind and both adapters 4.3.5, Playwright 1.66.1 with Chromium headless shell 1260. Have both public Git clones under a common directory with the exact commits pinned in prepare.mjs.txt. This is a minimal workspace rehearsal. Both plugins are installed in the same dependency tree, only one active per trial. No private files are needed.

1. Copy the six .mjs.txt files here into the empty folder, dropping the .txt suffix. Run `node prepare.mjs <parent-of-clones>` there. It uses git archive, pins direct dependencies, hoists shared tools and uses Holland's overrides. Copy package-lock.json.txt as package-lock.json. Run `npm ci --ignore-scripts --no-fund --no-audit` with matching Chromium already installed. The original lock came from npm install with the same flags and --prefer-online. Verify the lock SHA-256 in results.json.
2. Run `node runner.mjs samples` once per fresh workspace. It sets the workspace Turbopack root, adjusts the benchmark font path and forces Holland's committed snapshot fallback. It parks build outputs under unique hv359-* names beside the temporary directory, changes and restores CSS, and stops its own dev process tree. Reserve several GB for temporary outputs.
3. Run `node browser.mjs` then `node pixels.mjs`. The runner serves the final four exports locally and overrides only the test server and base URL plus worker count, reporting and retries. Run `node browser.mjs "^3-holland" shots` and `node pixels.mjs` to exclude the clock. Run `node summary.mjs` for statistics and `node compare.mjs` for normalized differences. Empty difference lists mean all normalized files match.
4. Retain results, then remove only the disposable workspace and its trial outputs. No integration changes were applied to either source checkout.
