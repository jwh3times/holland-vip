# Contributing to holland.vip

This is a personal portfolio site, so most content changes are reserved for the
site's owner — but bug reports, accessibility fixes, dependency bumps, and small
correctness improvements are very welcome. Thanks for helping!

By participating, you agree to abide by our [Code of Conduct](./CODE_OF_CONDUCT.md).

## Getting set up

Follow the [Getting started](./README.md#getting-started) section of the README
(Node version pinned in `.nvmrc` — run `nvm use` — then `npm ci`,
`npm run dev`).

## Workflow

1. **Open an issue first** for anything non-trivial so we can agree on the approach.
2. Create a branch named `<type>/<issue#>-<slug>` (for example
   `fix/215-contribution-timeout`) and make your change in small, focused commits.
3. Ensure everything is green locally — these mirror the CI jobs:

   ```bash
   npm run lint && npm run format:check   # Build & Lint job (with npm run build)
   node --test scripts/history-recovery.test.mjs scripts/probe-recovery.test.mjs scripts/rehearse-import.test.mjs scripts/rehearse-releases.test.mjs  # Local fixtures
   npm run build
   npm run test:unit:coverage             # Unit Tests & Coverage job (95% gate)
   npm test                               # Playwright E2E (CI runs Chromium projects)
   ```

4. Open a Pull Request and fill in the template. CI (build/lint/format, unit coverage, E2E),
   CodeQL, the dependency-review check and the changelog check must pass, and the branch must be up
   to date with `main`: merge `main` into it when another PR lands first, rather than rebasing.

## Standards

- **Formatting** — Prettier owns formatting; run `npm run format` before
  committing. A PR fails CI if formatting drifts.
- **Tests** — unit coverage is gated at **95%** (statements/branches/functions/
  lines), so new components generally need a test in `tests/unit/`.
- **Conventions** — use CSS-variable utilities and the `cn()` helper; keep literal colors out of
  components. Stable architecture and invariants live in
  [docs/architecture.md](./docs/architecture.md); agent-specific rules live in
  [AGENTS.md](./AGENTS.md).

## Security issues

Do not report vulnerabilities in public issues — see [SECURITY.md](./SECURITY.md)
for the private disclosure process.
