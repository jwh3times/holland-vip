# Preserving both sites' histories

[Question #348](https://github.com/jwh3times/holland-vip/issues/348)

Both sites use `v1.6.4`. The annotated tag objects differ, as shown by
[Holland's tag](https://api.github.com/repos/jwh3times/holland-vip/git/tags/ecc3f785c807d9b89c642caaa34f1aa96f6ccf40)
and [Caitlyn's tag](https://api.github.com/repos/jwh3times/caitlyn-holland-vip/git/tags/5ff2ed04adf1b19776795ce8d30a423b6f79a5cb).
One bare tag name cannot point to both.

## Import design

For a fresh destination, use each repository slug as S. In a clean staging repository,
[fetch](https://git-scm.com/docs/git-fetch) each frozen source with `--no-tags` to suppress
automatic tag following and these two explicit mappings, substituting S before use.

```text
refs/heads/*:refs/heads/history/S/*
refs/tags/*:refs/tags/history/S/*
```

These preserve branch tips and point each renamed tag ref directly at its original object,
including any annotation and signature. Its embedded name remains the old one.
If retaining Holland in place, leave its existing refs intact, reserve a disjoint namespace
for Caitlyn and snapshot Holland's old main before advancing it. Check destination rules
and name collisions first. [Push only the intended refs](https://git-scm.com/docs/git-push).
A mirror push can force updates and delete unrelated destination refs.

Build a new integration commit with both original default tips as parents. One option is
a [non-squashed merge](https://git-scm.com/docs/git-merge) allowing unrelated histories
when needed. In a disposable checkout, start from the first tip, move its files under
its site directory in a new commit, then use the
[ours strategy with no commit](https://git-scm.com/book/en/v2/Git-Tools-Advanced-Merging#_subtree_merge)
and [read the second tree under its prefix](https://git-scm.com/docs/git-read-tree)
before committing. Verify both directory trees against their respective source tips.
Older commits retain original paths. [Rewriting paths throughout history](https://git-scm.com/docs/git-filter-branch)
changes IDs. Squashing alone omits source ancestry. Side branches need their own refs.

## Acceptance evidence

1. Freeze writes and save each source's [advertised heads and tags](https://git-scm.com/docs/git-ls-remote)
   with `git ls-remote --refs --heads --tags`. Record default branches separately.
   Compare every mapped name and exact object ID against a fresh destination listing,
   including the raw annotated tag IDs. Reject missing or unexpected entries in each namespace.
2. From independent full clones, compare the union of source
   [reachable object IDs](https://git-scm.com/docs/git-rev-list) from
   `git rev-list --objects --branches --tags --no-object-names` against the destination.
   Require zero missing IDs and a clean [git fsck --full](https://git-scm.com/docs/git-fsck).
   Require [git merge-base --is-ancestor](https://git-scm.com/docs/git-merge-base)
   to succeed for both old default tips against new main. This covers reachable history
   under the captured refs only. Deleted branches and hidden refs need separate evidence.

## GitHub records

Keep original repositories and URLs available, [archiving](https://docs.github.com/en/repositories/archiving-a-github-repository/archiving-repositories)
retired sources after verification. Independently export all pages of these records
and reconcile counts and original IDs per repository.

- [Releases](https://docs.github.com/en/rest/releases/releases) including drafts visible to
  maintainers, prereleases, title, notes, author, timestamps, tag mapping and target.
  Download uploaded assets and verify sizes and digests. Keep drafts private.
- [Issues](https://docs.github.com/en/rest/issues) including original numbers, URLs,
  authors, dates, state, body, labels, assignees, milestones, comments, timeline and
  relationships. Preserve attachments and distinguish [pull requests](https://docs.github.com/en/rest/pulls)
  with their reviews and inline discussions. Key links by repository and number.

Git refs alone carry none of those GitHub records. Retain a source-to-destination
crosswalk if recreating any entries. This is a proposed verification procedure.
No histories were imported.
