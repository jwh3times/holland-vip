### Changed

- Local runs use this project's own ports, so it can run beside other local projects without a
  port collision. `npm run dev` and Playwright's server now listen on 3100 instead of the Next.js
  default 3000, and `npm run preview` serves the static export on 41800. The Playwright global
  setup's "foreign server" error names the configured port. `docs/agents/local-runs.md` lists the
  ports under a new Ports section. No site behavior changes.
