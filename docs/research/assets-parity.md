# Workers Static Assets parity for both portfolios

[Question 346](https://github.com/jwh3times/holland-vip/issues/346) · Documentation review, no hosted test.

**Try assets only for both sites.** Each exports static files ([Jerry](../../next.config.ts),
[Caitlyn](https://github.com/jwh3times/caitlyn-holland-vip/blob/main/next.config.ts)).
Point `assets.directory` at `./out`, omit the script entry point and set
`not_found_handling` to `404-page` explicitly. [Pages infers this choice](https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/).
No current requirement demonstrates a need for runtime code.

## What to verify on a hosted candidate

- **Routes.** [Automatic slash handling](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/)
  maps `/file` to `file.html`, redirects `/file.html` and `/file/` with 307 and
  prefers a trailing slash for folder indexes. Compare the actual export inventory with
  Pages, recording status and Location without following redirects, including `/` and
  `/index.html`. Check that each export contains `404.html`.
  [Workers serves the nearest error document with status 404](https://developers.cloudflare.com/workers/static-assets/routing/static-site-generation/).
  Try a nested miss and a missing JS asset as well as an unknown page. Reject a homepage fallback.
- **Redirects.** [Static redirects](https://developers.cloudflare.com/workers/static-assets/redirects/)
  support path rules but exclude host matching. Verify or retain a separate
  [Single Redirect](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/settings/)
  scoped to www.holland.vip. Check the root in one hop and compare path and query preservation
  with production. Query preservation is opt-in. Keep Caitlyn's host outside this rule.
- **Headers and caching.** Keep each export's own `_headers` at the asset root.
  [Workers parses these rules for asset responses](https://developers.cloudflare.com/workers/static-assets/headers/).
  Compare security headers on both 200 and 404, checking duplicate values and the effective CSP.
  [Jerry](../../public/_headers) allows blob images and denies forms.
  [Caitlyn](https://github.com/jwh3times/caitlyn-holland-vip/blob/main/public/_headers)
  allows same-origin forms and omits blob images. Ordinary GETs default to
  `public, max-age=0, must-revalidate` with ETag. Check conditional requests on an unchanged
  chunk and fresh HTML plus working chunk URLs after a redeploy. Revalidation cannot guarantee
  all requests see one release.
- **Analytics.** [Cloudflare distinguishes Pages setup from automatic injection on proxied sites](https://developers.cloudflare.com/web-analytics/get-started/).
  Confirm hostname coverage separately. Keep `no-transform` off and avoid adding a second snippet.
  Check each custom hostname for a single beacon, successful RUM and CSP errors. A preview
  URL alone cannot prove production injection. If injection fails, check zone settings first.

## Site-specific acceptance

- [Jerry HTTP](../../scripts/check-production-smoke.mjs) requires homepage identity, exact
  directive parity, security headers, robots, sitemap, manifest, OG image, security.txt,
  real 404 and www redirect to the canonical root (301/302/307/308).
  [Browser smoke](../../scripts/check-production-browser.mjs) checks the injected script
  and successful `/cdn-cgi/rum` delivery.
- [Caitlyn HTTP](https://github.com/jwh3times/caitlyn-holland-vip/blob/main/scripts/smoke.mjs)
  requires direct 200s for home, sitemap and robots, a 404 containing “Page Not Found”
  and security checks including absence of no-transform on both HTML responses.
  [Custom-domain Chromium checks](https://github.com/jwh3times/caitlyn-holland-vip/blob/main/.github/workflows/smoke.yml)
  exercise CSP and recovery. Replace the Pages-specific deployment wait for a Workers trial.
  Treat beacon delivery here as an additional parity check.

Only reconsider runtime logic if a required response cannot be expressed through static
files and zone rules, for example a per-request nonce. Script-generated responses would
need their own [header handling](https://developers.cloudflare.com/workers/static-assets/headers/).
