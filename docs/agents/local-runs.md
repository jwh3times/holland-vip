# Local runs

Traps on the development machine, mostly the maintainer's Windows checkout.

- **Only Chromium is installed locally.** A bare `npx playwright test` reports every Firefox, WebKit
  and Mobile Safari test failed in about 3 ms (`Executable doesn't exist`). Run
  `npx playwright test --project=chromium --project="Mobile Chrome"`, which matches CI, and say in a
  PR that Firefox and WebKit weren't run. Don't run `npx playwright install` unasked: it is a large
  download.
- **A Playwright bump strands the installed Chromium.** Each Playwright release pins its own browser
  revision, and the browsers live in a per-machine cache, so after a bump (a Dependabot PR or any
  `@playwright/test` change in the lockfile) the Chromium-only run above also fails with
  `Executable doesn't exist`. `npx playwright install chromium` fixes it: both local projects run on
  Playwright's `chromium` browser, and it brings the headless shell with it. It is the same large
  download, so ask first; the guard asks too. CI never sees this, because every workflow installs
  its browser before running.
- **A unit-test timeout under load is not a red.** A full `npm run test:unit:coverage` can fail a
  test with only Vitest's `Test timed out in 5000ms` (the default `testTimeout`, which
  `vitest.config.ts` leaves alone) while other agents, worktrees or heavy jobs share the machine.
  Before calling it red, run that file alone (`npx vitest run <file>`), then the full suite again
  once the machine is quiet, and say in the PR which run counted. Any other error, or a timeout that
  comes back on a quiet machine, is a real failure.
- **`next dev` edits `AGENTS.md`**, and a local Playwright run starts it. Unless
  `experimental.agentUpgrade` is `false`, each start appends a `nextjs-agent-upgrade` block ("Next.js
  upgrade reminders") when it is missing, separate from the `nextjs-agent-rules` block. That diff is
  generated, not another session's work, and returns on the next start if removed.
- **There is no `shellcheck`.** Shell scripts get `bash -n` only; say so rather than implying they
  were linted.
- **Never print a credential helper's output.** `git credential fill` returned a live GitHub token
  from the Windows Credential Manager, because a configured helper answers before the one under
  test. To exercise a helper, reset the inherited list (`git config --local credential.helper ""`,
  then add yours), pass a canary value, and compare against it:

  ```bash
  pass=$(printf 'protocol=https\nhost=github.com\n\n' | SYNC_PAT=canary git credential fill \
    | grep '^password=' | cut -d= -f2)
  [ "$pass" = "canary" ] && echo "helper won" || echo "another helper answered"
  ```

  CI needs the same reset. Read auth failures precisely: a 403 naming a user means the credential
  was accepted but unauthorized, `could not read Username` means none was supplied, 401 means it was
  rejected.

- **No agent credential reads the Cloudflare zone's settings.** The Wrangler login can read the
  zone's existence and the Pages project, deployments and domains, but bot management, zone
  settings, rulesets and DNS return 403. For zone facts, ask the maintainer for a dashboard read or a
  scoped read token instead of probing again; public HTTP observation and the Pages API need no
  extra access.
- **Recapturing a hobby-project screenshot** ([architecture](../architecture.md#page-composition-and-content)): the images are
  generated from each project's own sample data, rendered with Playwright's Chromium from this
  repository's `node_modules`. Nearcited's is captured in dark mode. Magic Agenda's and Nearcited's
  local Supabase stacks have separate port blocks, so both can run at once. Show the maintainer the image
  before committing.

## Ports

Every repository on the maintainer's machine has its own host ports so that any mix of them can run
at once; the machine-wide map is `C:\dev\PORTS.md` there (other checkouts may not have it). This
repository has no web-stack slot and no Supabase block. It owns the private block **41800–41899**:
take any new port from it, the lowest unused first, and add it to this table.

| Port  | Service                                                    | Set in                                                              |
| ----- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| 3100  | `npm run dev` (`next dev -p 3100`); Playwright's `baseURL` | `package.json` `dev`; `playwright.config.ts` `baseURL`, `webServer` |
| 3100  | Playwright's `serve out` in CI and with `E2E_TARGET=build` | `playwright.config.ts` `webServer.command`                          |
| 41800 | `npm run preview` (`npx serve out -l 41800`)               | `package.json` `preview`                                            |
| 41801 | `npm run preview:worker` (`wrangler dev --port 41801`)     | `package.json` `preview:worker`; `deploy-worker.yml`                |
| —     | Lighthouse CI serves `out/` on an ephemeral port           | `lighthouserc.cjs` `staticDistDir`                                  |
| —     | `site-parity.mjs` serves an export on an ephemeral port    | `scripts/parity/serve-export.mjs` `serveExport`                     |

`next dev -p` stops with an error when its port is taken. `serve` 14 does not: it silently moves to a
random port (its `--no-port-switching` flag is a no-op), so check the URL it prints.
