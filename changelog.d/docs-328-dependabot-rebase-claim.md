### Fixed

- The Dependabot catch-up guidance in `docs/agents/merging.md` and `docs/agents/releases.md` no
  longer claims `@dependabot rebase` drops a fix someone pushed to the PR (#328). It now gives
  GitHub's documented reason not to rebase such a PR: Dependabot stops rebasing once others commit
  to it, and only `@dependabot recreate` overwrites their edits. It also notes that updating the
  branch can't clear a conflict, so a conflicting PR goes to `@dependabot recreate` and the fix is
  pushed again.
