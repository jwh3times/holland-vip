# Merging

From an open pull request to a finished merge. How feature and Dependabot PRs catch up with `main`
is in [releases](releases.md#merging-into-main); this file holds the checks around it and what has
gone wrong.

## Delivery runs

A delivery run's grant covers the pull requests it opens.

Only the maintainer starts a run. The grant applies to the selected tickets for that run.
Pull requests that match an active [path hold](./delivery.md) stay open for maintainer review.

## Before merging

- **The maintainer works sessions in parallel**, from another agent session, an IDE or the web UI,
  so `main` can move mid-task. Before updating a branch, opening a PR or reading a release,
  re-derive the state: `git fetch --all --tags --prune`, `git branch --show-current`,
  `git log --oneline origin/main..HEAD`, and `git reflog` when a branch's base is unclear.
- **Catch a branch up by merging, never by rebasing or force-pushing a pushed branch**, as
  [releases](releases.md#merging-into-main) says. Run `npm ci` after the merge and before the fast
  checks, since the merge may have moved dependencies.
- **Never edit or delete a fragment already on `main`.** It belongs to the merge that added it, and
  `version.yml` releases that merge's copy, so the `Changelog` check rejects the change. A
  correction to a released entry is a new fragment.

## The release

- **`version.yml` stamps and tags asynchronously.** Each run pushes one stamp commit,
  `chore(release): v<x.y.z>[, ...] [skip ci]`, for every merge it releases, and tags each merge
  commit. Pull before cutting the next branch so it starts from the stamped changelog, and update
  another open PR only after the stamp commit lands: it moves `main` again, so a PR updated before
  it is behind once more.
- **A run that ends "main moved during this run" is not a failure**: the run queued behind it
  releases both merges. Any other failed run leaves its merges untagged until a later run succeeds,
  so re-run it once the cause is fixed. A release GitHub App token that fails to mint means the
  `RELEASE_APP_CLIENT_ID` variable, the `RELEASE_APP_PRIVATE_KEY` secret or the App's installation
  on this repository is gone. A stamp push rejected with `GH013` means a rule the App cannot bypass
  now applies to `main`, such as classic branch protection or a ruleset that does not list the App:
  `main`'s protection lives only in rulesets
  ([architecture](../architecture.md#deployment-and-release-checks)).
- **The App's private key is an environment secret of `release`**, and `version.yml`'s job declares
  `environment: release`. The environment's deployment-branch policy admits only `main`, so a
  workflow on another branch cannot read the key, as it could a repository secret. The environment,
  its policy and the secret are set in repository settings, not in code.

## Reading CI

- **`Playwright Tests` and `Lighthouse Budget (advisory)` both red on a no-op diff** is usually Google's Chrome
  apt mirror (`Hash Sum mismatch` in the browser-install step), not the code. Read which step failed
  before the diff, and rerun with `gh run rerun <run-id> --failed`.
- **The Lighthouse job never fails the workflow** (`continue-on-error: true`). Before calling the
  budget met, read its log: a clean run ends "Checking assertions … All results processed!" with no
  failure lines.
- **Lighthouse asserts one representative run, not per-metric medians** (`median-run` in
  `lighthouserc.cjs`), and most of the Total Blocking Time is one hydration task, so a change that adds
  DOM or client components has little headroom. Before pushing such a change, compare the medians of
  two or three local five-run batches (`npm run test:lighthouse`, then `.lighthouseci/lhr-*.json`);
  one batch on a laptop is too noisy. CI's `lighthouse-report` artifact has each run's long tasks.
  An issue's acceptance criteria require fixing a miss, not waiving it as advisory.
- **A green agent-sync job may have tested nothing.** `sync-agents.yml` pushes only when the mirror
  has drift, so on an in-sync PR it passes without exercising its push path.
  `tests/unit/sync-agents-workflow.test.ts` runs that step's script against a local bare `origin`, so
  it covers what the step stages, commits and pushes, but not `SYNC_PAT`, GitHub accepting the push,
  or the checks the push should start. To verify those, open a PR that deliberately leaves drift.
- **`CodeQL` can fail to start on a head.** The PR stays blocked with every other required check green
  and no `CodeQL` check reported, though it normally starts within seconds (#408). If
  `gh api "repos/jwh3times/holland-vip/actions/runs?head_sha=<sha>"` still lists no
  `dynamic/github-code-scanning/codeql` run after five minutes, push one empty commit to the branch.
- **The Worker preview reports in a PR comment, not in a check**, and never blocks a merge. It is
  separate from the `Cloudflare Pages` check. Compare the comment's tested commit with the PR's head
  before relying on it: a head whose CI has not passed leaves the previous report standing. A PR that
  changes the Content-Security-Policy or adds a file type to the export is expected to fail there
  ([architecture](../architecture.md#worker-previews)).

## Reviewing a dependency change

`.gitattributes` marks `package-lock.json` `-diff`, so `git diff` and GitHub show only "Bin". Diff
the blobs to see the real change: `diff <(git show HEAD:package-lock.json) package-lock.json`. A
targeted bump should touch only its package's version, `resolved` and `integrity` lines, whatever
`npm update` reports.

## After the merge

- **A live check can read the previous deployment** just after the `Cloudflare Pages` check succeeds,
  because the edge may still serve it (seen on another site with the same hosting). When a failure
  shows the old value, run the check again a little later before treating it as real.
- **Cached static files keep their old headers after a `public/_headers` change deploys.** Pages send
  the new ones, but Cloudflare's zone cache can revalidate an unchanged file and still serve the
  headers stored with it, so don't count on waiting. The smoke check misses this: it reads the
  security headers only on the homepage and the 404. Only the owner can clear it, in the Cloudflare
  dashboard: zone `holland.vip`, **Caching > Configuration > Purge Everything**, which covers
  Caitlyn's site too and redeploys nothing. Then check a static file's headers, such as
  `/robots.txt`, on each site whose headers changed.
- **Closing an issue doesn't always move its board `Status` to Done.** Re-query the board and set it
  with the mutation ([issue tracker](issue-tracker.md#project-board)) if it is still stale.
- **A published security advisory keeps `closed_at: null` forever**, and that is correct: `closed` is
  the alternative to publishing a draft, never a step after it. Never PATCH a published advisory to
  `closed`; judge one by `state`, `withdrawn_at` and its `patched_versions`.

## Dependabot catch-up

Which way a Dependabot PR catches up depends on whether anyone else has pushed to it
([releases](releases.md#merging-into-main)):

- **Only Dependabot has pushed:** `gh pr comment <n> --body "@dependabot rebase"`. Don't run
  `gh pr update-branch`: the merge commit it pushes stops Dependabot from rebasing the branch later.
- **Someone pushed a fix:** `gh pr update-branch <n>`, never `@dependabot rebase`: Dependabot stops
  rebasing a PR once anyone else has committed to it. Updating the branch can't clear a conflict
  (`gh pr update-branch` exits 1 with "Cannot update PR branch due to conflicts"). If the PR
  conflicts or has gone red, the maintainer posts `@dependabot recreate`, which overwrites the fix,
  and the fix is pushed again onto the recreated branch.
