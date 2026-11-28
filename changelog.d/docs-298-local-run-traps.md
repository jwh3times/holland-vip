### Added

- `docs/agents/local-runs.md` records two more development-machine traps (#298, #309). After a
  Playwright bump, even the Chromium-only local run fails with `Executable doesn't exist` until
  `npx playwright install chromium` fetches the matching browser, with the maintainer's yes. A unit
  test that fails only on Vitest's timeout while other work loads the machine is load, not a red:
  re-run the file alone, then the full suite once the machine is quiet. No site behavior changes.
