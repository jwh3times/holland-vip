### Added

- A `Worker Preview` workflow publishes the export CI built for a pull request to Cloudflare Workers,
  at a `workers.dev` address of its own, and keeps one comment on the pull request with the links,
  the tested commit and the result. It fails unless both addresses serve that exact build with
  `noindex`, no analytics and no bindings. A fork's or Dependabot's pull request gets a preview only
  when a maintainer starts the workflow with the commit they reviewed. The live site is not touched
  (#371).
- A `Worker Preview Cleanup` workflow removes a pull request's preview when it closes and, daily, any
  preview left without an open pull request (#371).

### Changed

- CI's export artifact includes `build.json`, which names the commit, build and workflow run it came
  from (#371).

### Security

- Nothing from a pull request runs with the preview credentials: the workflows use only `main`'s code
  and check that the export holds nothing but static files. The previews have a Worker of their own,
  and each run stops if its credentials can reach a production Worker or Cloudflare Pages (#371).
