### Added

- `scripts/site-parity.mjs` records what a visitor, browser or crawler sees on one deployment of a
  site and compares another deployment with it, for the move to Cloudflare Workers. It covers
  responses, redirects, headers, caching, metadata, page text, browser behavior, accessibility,
  screenshots in both themes and five-run performance medians, and it lists the checks only the live
  domain can answer as skipped. `docs/site-parity.md` explains its use (#365).
- The production baseline for Caitlyn's site is recorded in `docs/baselines/caitlyn/`, with the
  comparisons that proved it: a fresh build and the current deployment pass, and a deliberately
  broken copy fails (#365).
