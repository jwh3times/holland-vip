# Open PR

## Fast checks

All from the repository root; together they cover what the required **Build & Lint** check runs
before its build.

- `npm run format:check`, fixed by `npm run format`
- `npm run lint`
- `npx tsc --noEmit` (the type errors the build would hit)
- `npm run sync:agents:check`, fixed by `npm run format` then `npm run sync:agents`, committing the
  regenerated mirrors
- `npm run lint:agents`
- `node scripts/check-docs.mjs`
- `node scripts/check-skills.mjs`
- only when `scripts/` changed: `node --test "scripts/*.test.mjs"`
- `npm run test:unit:coverage` — the 95% thresholds in `vitest.config.ts`

Run the **Unit Tests & Coverage** command for every PR. Unit tests also read workflows,
configuration, public assets and documentation, so even a docs-only change can affect them.

The production build, **Playwright Tests** against the static build, the advisory
**Lighthouse Budget** and **CodeQL** are CI-only checks.
