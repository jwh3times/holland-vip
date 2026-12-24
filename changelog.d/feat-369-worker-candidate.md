### Added

- The `Deploy Worker` workflow, started by hand on `main`, publishes the static export to a
  Cloudflare Worker with only a `workers.dev` address. It builds and tests the export once, uploads
  that same export, and fails unless the Worker serves exactly that build, asks search engines not
  to index it and loads no analytics. Cloudflare Pages still serves holland.vip (#369).
- Each export the workflow publishes carries its identity in `/build.json`: site, commit, build ID,
  time, and workflow run and attempt. The workflow keeps the Worker's version and deployment IDs
  beside it as an artifact (#369).
- `npm run preview:worker` serves the export in the local Workers runtime, with the real security
  headers and redirects, and `PLAYWRIGHT_BASE_URL` points the browser tests at a server or
  deployment that is already running (#369).

### Changed

- `public/_redirects` declares the permanent redirects that Cloudflare Pages already gave
  `/index.html`, `/404.html` and their variants, because Workers would answer them with temporary
  ones (#369).
