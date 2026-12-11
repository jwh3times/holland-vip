# Releases

## Scheme

stamp-on-tag — `.github/workflows/version.yml` tags every merge to `main`
`v<major>.<minor>.<build>`. Each branch's entries live in its own `changelog.d/<branch-slug>.md`
fragment; the workflow stamps them into the merge's dated section and tags the merge commit
(ADR-0006).

## Ask before bumping

always

## Merging into main

`main`'s required status checks are strict: a PR merges only when it is up to date with `main` and
its checks pass on that state, so after one PR merges, every other open PR is behind and waits for
an update and a fresh CI run. No branch names a version, so open PRs merge in any order and catching
up never touches the changelog.

- **A feature PR** catches up by merging `origin/main` into its branch, or with the "Update branch"
  button. A pushed branch is never rebased.
- **A Dependabot PR** that only Dependabot has pushed to catches up through a `@dependabot rebase`
  comment. Don't update its branch: a merge commit pushed to it stops Dependabot from rebasing it
  later. Once someone pushes a fix to the branch, Dependabot stops rebasing it. Catch that PR up by
  updating the branch (`gh pr update-branch <n>` or "Update branch"), never `@dependabot rebase`.
  Updating the branch can't clear a conflict. If the PR conflicts or has gone red, the maintainer
  posts `@dependabot recreate`, which overwrites the fix, and the fix is pushed again onto the
  recreated branch. A Dependabot PR writes no fragment, and `version.yml` gives its merge a
  section from its PR title.

Merge with a merge commit, the only method the repository allows: every first-parent commit on
`main` is one release, and the stamp commit `version.yml` pushes straight to `main` is the only
other way onto it.
