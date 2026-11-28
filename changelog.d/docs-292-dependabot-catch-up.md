### Fixed

- `docs/agents/releases.md` and `docs/agents/merging.md` no longer say a Dependabot PR catches up
  only through `@dependabot rebase` (#292). That holds while only Dependabot has pushed to it; once
  someone pushes a fix, a rebase would drop it, so the PR catches up by updating its branch, and
  the maintainer posts `@dependabot recreate` if it has gone red. No site behavior changes.
