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
