# Recovering public repository history

Use Node from `.nvmrc`, Git and an authenticated GitHub CLI. Use a restricted directory outside
any checkout. Keep the entire capture, receipts, restores and diagnostic output private. API
responses can include drafts and account metadata. Never upload the directory to CI or attach it
to a PR. The commands have no publication step.

## Capture

Run from the project root. In PowerShell, set `$vault` to an existing protected directory.
Choose fresh output names for every run. Check the exit code after each command and stop on any
failure. Discard partial outputs. Keep each printed SHA-256 receipt separately from its backup in
trusted storage.

```powershell
$h = Join-Path $vault holland
$c = Join-Path $vault caitlyn
$hReceipt = node scripts/history-recovery.mjs capture holland-vip $h
$cReceipt = node scripts/history-recovery.mjs capture caitlyn-holland-vip $c
```

Each inventory lists the symbolic default branch, all advertised refs with raw object IDs
(including annotated tags), reachable objects, commits unique to pull refs, Git LFS pointers,
gitlink targets, notes, unusual refs and checksums. Keep the inventory, records and numbered
assets with **each** copy of the Git data. Preserve the full mirror as a directory and store the
portable bundle independently.

The GitHub export covers repository metadata, issues, pulls, reviews, issue and inline review comments,
commit comments, milestones, labels, releases and their uploaded assets. It is a record export,
not a recreation of account settings, Actions artifacts or the wiki. Discussions
must be disabled. Review notes, unusual refs and PR-only history privately before planning imports.
A Git bundle carries pointer files and gitlinks only. External objects need separate recovery.

## Restore and compare

Restore from each independent copy with the corresponding receipt. Each restore needs a new
directory, works offline and verifies the copied records and assets, full Git integrity, exact
refs and reachable objects. The restored bare repository is `history.git`.

```powershell
node scripts/history-recovery.mjs restore $h $hReceipt mirror "$vault/h-mirror"
node scripts/history-recovery.mjs restore $h $hReceipt bundle "$vault/h-bundle"
node scripts/history-recovery.mjs restore $c $cReceipt mirror "$vault/c-mirror"
node scripts/history-recovery.mjs restore $c $cReceipt bundle "$vault/c-bundle"
node scripts/history-recovery.mjs compare $h $hReceipt $c $cReceipt
```

Comparison rereads live Git refs, exported records and asset bytes. It compares repository identity,
visibility and default branch, ignoring embedded repository statistics and asset download counts.
It checks proposed branch snapshots under
`history/<source-repo>/`, keeps Holland tags and prefixes Caitlyn tags with `history/caitlyn-holland-vip/`.
The overlap count includes only identical tag names shared by both sources.
Destination conflicts, changed refs, LFS or gitlinks
stop the check. The output is a rehearsal only. GitHub records can change independently of Git.
Refresh both captures and repeat both restores and comparison under the publication freeze,
before import and again before publication. Resolve any omission or drift before continuing.

## Rehearse import and reversal

After both independent restores pass, use the same four inputs from a trusted checkout.
Run on a disposable development machine with GitHub read access, Node 26, npm 11 or 12 and
access to the npm registry. The system temporary directory must be private and outside any
Git checkout. Both source repositories must use `main` as their default branch. Review both
source revisions first. The rehearsal runs their build scripts. It needs no deployment credentials.

```powershell
node scripts/rehearse-import.mjs $h $hReceipt $c $cReceipt
```

The command compares each inventory with GitHub, restores both bundles, then works in a
temporary bare repository. It uses Holland as the first parent and Caitlyn as the second,
keeping Holland's original tree in the connecting commit. A separate move commit nests the
two untouched trees under `apps/<source-repo>`. Temporary `refs/archive/` refs keep every
advertised object reachable, including PR-only history. Never push that namespace.

The workspace commit gives both apps private scoped names, moves overrides to the private root
and generates a single lockfile. Two path repairs are confined to this experiment. Turbopack
needs the workspace root to resolve hoisted packages in both applications. Holland's local
Geist Mono path must reach the root copy of `geist`. Keep both existing CSS integrations.
Review the generated dependency choices and verify font loading independently before adopting
these changes in the real conversion.

A fresh full mirror clone without local object sharing verifies the exact ref set, object
coverage, first-parent chain, source trees and Git integrity. Its detached checkout runs
`npm ci` and each workspace build. Both must produce `out/index.html`. A new corrective
commit then restores Holland's starting tree on top of the workspace commit and repeats
history verification. This simulates a reviewed correction after publication without
rewriting ancestry. The command checks live sources again and returns JSON. Keep diagnostics
private. On failure stop, discard partial results, resolve the cause and refresh stale
captures. The temporary clone is removed on success or failure. No branch is published.

### Checkpoint protection before publication

Use the [approved mapping](https://github.com/jwh3times/holland-vip/issues/352#issuecomment-7925968315).
Before any real publication, require rulesets preventing updates and deletion of the original
Holland tags, `history/**` tags and branches, and `migration/**` checkpoint tags. Restrict
creation to the authorized import, review any bypass explicitly, and exclude these refs from
release selection, deployment and cleanup. Verify the effective rules independently.

The rehearsal creates each checkpoint once and verifies its target again from the fresh clone.
When advancing `main` to the workspace or corrective commit, Git verifies all expected refs
in the same transaction. If a checkpoint has moved, the transaction fails and leaves `main`
unchanged.
The `migration/` tags are `holland-vip/pre-import`, `caitlyn-holland-vip/pre-import`,
`histories-connected` and `workspaces-established`. Reserve `automation-consolidated` until
automation actually moves. Local checks neither install rulesets nor authorize a freeze or import.
