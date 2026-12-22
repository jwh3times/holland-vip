# Site parity

`scripts/site-parity.mjs` records what a visitor, browser or crawler observes on one deployment of a
site, and compares another deployment with it. It exists for the hosting migration
([#363](https://github.com/jwh3times/holland-vip/issues/363)), under the checks and thresholds
[#349](https://github.com/jwh3times/holland-vip/issues/349) set.

## Use

```bash
# The live domain. Refuses, with exit 1, a deployment that disagrees with itself.
node scripts/site-parity.mjs capture --site caitlyn --kind live --out <directory>

# A Worker preview, or a rollback target such as a pinned Pages deployment.
node scripts/site-parity.mjs capture --site caitlyn --kind preview --url <url> --out <directory>
node scripts/site-parity.mjs capture --site caitlyn --kind rollback --url <url> --out <directory>

# A static export, served locally with its own `_headers`.
node scripts/site-parity.mjs capture --site caitlyn --kind export --export <out> --out <directory>

node scripts/site-parity.mjs compare --baseline docs/baselines/caitlyn --candidate <directory>
```

`compare` exits 0 on a pass, 1 on a regression and 2 when a difference needs a person. A capture
takes about two minutes, most of it five Lighthouse runs that nothing else should compete with.

A site is a profile in `scripts/parity/sites/`: its routes, variants, files, masks and browser
checks. Adding one there and to `SITES` covers another site.

## What each result means

| Severity   | Meaning                                                                                 |
| ---------- | --------------------------------------------------------------------------------------- |
| `BLOCK`    | A routing, content, security, SEO, analytics or browser regression, or missing evidence |
| `REVIEW`   | A caching, compression, header, layout or pixel change a person must explain            |
| `ADVISORY` | A performance median past its threshold; never changes the verdict                      |
| `SKIPPED`  | A check this kind of target cannot answer, with the reason                              |

Screenshots need review above 0.1% changed pixels, where a pixel counts once a channel moves by more
than 8 of 255, or on any size change. Performance is flagged at a 5-point score drop, 10% LCP
growth, 0.02 CLS, 20% TTFB growth or 5% transfer growth.

Build output is compared by type, because Next.js renames a chunk whenever its bytes change: every
candidate asset must load with the baseline's headers, and the font files must be identical.

## Checks only the live domain can answer

Cloudflare changes these on the custom domain and on no preview or `pages.dev` host, so another kind
of target lists them as skipped. They must be checked on the live domain after a switch.

- Plain HTTP redirecting to HTTPS.
- The four-hour cache lifetime on static files. Elsewhere they revalidate on every request.
- Email obfuscation and the script-detection snippet in the HTML, and the managed crawler rules
  ahead of the site's own `robots.txt`. The capture undoes the first and fingerprints the last
  apart, so a page's links and text and the site's own rules still compare on every target.
- Delivery to Web Analytics. Pages also adds the beacon on `pages.dev`, so a rollback target must
  carry it; a preview must not, and must answer `noindex`.

## Environment

Pixels and timings only compare within one environment, so a capture records its platform, CPU and
Chromium version and `compare` skips both when they differ. To compare elsewhere, such as in CI,
first recapture the baseline there from the pinned Pages deployment (`--kind rollback`). Its URL is
in the private companion's `verification/` folder.

## Proving the comparison

`scripts/parity/mismatch-fixture.mjs <export> <new directory>` copies an export and breaks one thing
per kind of evidence. Capture it with `--kind export` and compare it: every fault it prints must be
reported. A clean copy of the same export must report none.

## Baselines

Each baseline is a `capture.json` and its screenshots in `docs/baselines/<site>/`. Keep them for at
least 90 days after the site's cutover and through any longer rollback window. Replace one only by
recapturing the live site, never by hand.
