### Changed

- After CI passes on `main`, Deploy Worker publishes the tested export to `workers.dev` when the
  output or hosting settings change. It reports the candidate and live builds. Cloudflare Pages
  continues to serve holland.vip (#373).

### Added

- Maintainers can pause Worker publishing, refresh live GitHub data, redeploy the latest passing
  build or recover an earlier build while paused. A missing `publishing-paused` label blocks
  publication (#373).
- Worker Monitor checks the published build and runs HTTP and browser checks daily and on demand.
  Failed checks include recovery instructions (#373).
