# AGENTS.md

Authoritative guidance for coding agents working in this repository.

## Start here

- Inspect `package.json` and the relevant config before restating commands, versions, or thresholds.
- Read [Architecture](docs/architecture.md) when changing page composition, content ownership,
  theming, GitHub build data, testing topology, deployment, releases, or agent synchronization.
- Read [CONTEXT.md](CONTEXT.md) before naming or changing portfolio domain concepts.
- Route work through [Work tracking](docs/agents/issue-tracker.md); GitHub owns all work state and
  its public/private boundary is authoritative.
- Read [Development flow](#development-flow) before a code edit, or when routing work
  without a ready Issue, judging an exemption, or naming a branch or PR.
- Read [Merging](docs/agents/merging.md) once a PR is open, and [Local runs](docs/agents/local-runs.md)
  before running Playwright, shell checks or credential helpers on a development machine.
- This Next.js version may differ from training data. Read the relevant guide under
  `node_modules/next/dist/docs/` before changing Next.js behavior.

## Non-negotiable constraints

- Preserve `output: "export"`; every route and feature must work as a static export.
- Keep runtime environment variables, API routes, server-only behavior, and SSR out of the app.
- Never write a resolved credential value into `.env`; `.gitignore` ignores every env file except
  `.env.example`/`.env.tpl`. A value a wizard or script captures goes by its kind: non-secret
  configuration to `.env`; a credential CI needs to the secret store (`set_secret`); a credential a
  local command must resolve to 1Password, with only its unresolved `op://` reference in `.env`; any
  other credential to the human's 1Password alone, writing nothing. `/wizard`'s `write_env` does not
  refuse a value `ask_secret` captured, so check each call when writing the script.
- Keep images compatible with `images.unoptimized: true`.
- Put static assets in `public/` and reference them with root paths.
- Define the site's security headers only in `public/_headers`; `headers()` in
  `next.config.ts` is ignored for this export. Editing the CSP here changes a deployment contract
  the daily production smoke check enforces directive by directive (see
  `docs/architecture.md`); the edit and the Cloudflare Pages redeploy from `main` must be
  sequenced, since smoke fails against the still-old deployed policy until that redeploy lands.
- Keep CodeQL in GitHub default setup; do not add an advanced CodeQL workflow.
- Pin every `uses:` reference in `.github/workflows/` to a full commit SHA with a trailing
  `# vX.Y.Z` comment, never a mutable tag or branch; Dependabot's `github-actions` ecosystem in
  `.github/dependabot.yml` keeps the SHA and comment in sync.
- Keep `.nvmrc` and `package.json#engines.node` aligned.
- Keep symlinks out of `.agents/skills/`, `.claude/agents/`, `.claude/skills/`, and
  `.codex/agents/`; `scripts/sync-agents.mjs` refuses to follow one and fails the sync build instead of
  copying its target's bytes across the tree.

## Development flow

<!-- shared:development-flow -->

The flow skills are this repository's binding process for changing code. Read
`.agents/skills/open-pr/settings/dev-flow.md` (the routing, exemptions and issue linking) and
`docs/agents/dev-flow.md` (what this repository adds) before the first edit of a change, and
whenever no ready issue exists. `/ask-matt` maps the flow itself.

- **The gate.** Every code edit starts from a ready issue: an open `ready-for-agent` issue whose
  body is a `/to-spec` spec, a `/to-tickets` ticket or a Filing drift record (labelled
  `documentation`, with `## What's wrong`, `## What's needed` and `## Done when`), or that carries a
  `/triage` brief, or a `bug` issue worked through `/diagnosing-bugs`, which needs the number and
  no spec. With none, stop before the first edit and route the user. Reading code, running tests
  and answering questions need no issue.
- **Private work.** A ready issue in the private tracker counts. Its number stays out of the branch,
  the PR, commits and public issues, and it is closed by hand after the merge.
- **The human starts every phase.** `/wayfinder`, `/grill-with-docs`, `/to-spec`, `/to-tickets`,
  `/implement` and `/triage` stay user-invoked. At a phase boundary, name the next command, say in
  one line why, and wait. Inside a phase, use `/tdd`, `/code-review`, `/diagnosing-bugs`,
  `/domain-modeling`, `/codebase-design`, `/prototype` and `/research` whenever they fit. One
  exception, where `/deliver` is installed: a user who types it starts a delivery run, which takes
  the tickets on its list, and only those, from `/implement` to `/land` without stopping. No agent
  starts one.
- **Exempt from the gate:** dependency bumps, changes touching only docs and agent config, release
  prep, and an explicit user waiver recorded in the PR body as `Flow waived by the user: <reason>`.
- **Linking.** Branches are `<type>/<issue#>-<slug>`; the PR body opens with `Closes #N` or
  `Part of #N`.
- **The flow ends at `/open-pr`.** `/implement` stops at a commit; `/open-pr` refreshes the docs,
  writes the changelog and the PR body, and opens the PR (Claude Code's built-in `/ship` is a
  different command, outside this flow). When the user says to merge it, `/land` merges it
  and confirms its release. `/dependabot` reviews the open Dependabot PRs and hands the ones the
  user names to `/land`; nothing merges a Dependabot PR on its own. `/ask-matt` also routes to
  `/pr`, `/retro` and `/implement-spec`, which are not installed here.
- **Tests are proven, reds are read.** Before `/implement` commits a change that adds or changes
  tests, and in `/code-review`, run `/test-prover`: in a scratch worktree it reverts the fix and
  breaks its guards, and every new test must go red. `/open-pr` runs it too. `/land` and
  `/dependabot` read a red check with `/ci-triage`, which never re-runs anything.
  `/records-audit` checks the board, the trackers, the follow-up wiki and the changelog against
  each other; run it weekly, and `/what-next` says when it is due.
- **`/handoff` is the shared skill.** It parks the session for the next one, on either machine or
  harness, closes it out with `/end-session`, and `/lets-go` resumes it. It does not write the
  portable file `/ask-matt` describes, so a `/prototype` detour stays in the session or uses a
  branch.
- **A wizard is not the record.** A step only a human can take follows the `## Procedure` in
  `.agents/skills/open-pr/settings/human-follow-up.md`, whose instructions stand without the script.
- **Research goes where it is safe to keep.** `/research` findings that would expose private
  material go to the private companion, where there is one, never to an ignored folder with no
  repository behind it. Details of an unpublished vulnerability are a draft advisory, never a
  research file.

<!-- /shared:development-flow -->

Outside the gated flow, use `/open-pr` when a branch is ready for review, `/end-session` to record and
tidy a session without pushing, `/handoff` / `/lets-go` to move a session between machines through the
Handoffs folder, `/docs-updater` to audit or refresh the docs outside `/open-pr`, and `/what-next` to
rank the open work and name the next command.

## Code and content boundaries

- `content/` owns portfolio prose. A resume or copy change should not require editing a section
  component.
- `components/sections/` owns rendering; export sections from `components/sections/index.ts`.
- `components/ui/` owns reusable primitives.
- `app/page.tsx` owns ordered page composition and derives each numbered section's `01`, `02`, …
  with `numberAt(index)`. Sections accept and forward their number; they do not choose one.
- `components/ui/section.tsx` owns anchor IDs and the section shell. Add navigable IDs to both
  registries and their navigation label; add intentional deep-link-only IDs to `SECTION_IDS` alone.
- `lib/site-config.ts` owns the contact email and social URLs.
- `lib/accent.ts` owns the accent vocabulary and token table. Read an accent's classes from it
  instead of reconstructing them.

## Styling and React patterns

- Compose classes with `cn()` from `@/lib/utils`; use the `@/*` path alias.
- Use semantic utilities backed by CSS variables in `app/globals.css`; keep literal color values
  out of components.
- Use text glyphs (`●`, `↗`, `▸`, `[~]`, `🔒`) for icons, as the design does; there is no icon
  library.
- Add `"use client"` only where interactivity requires it.
- Theme-dependent components use the shared `useMounted` guard in `lib/use-mounted.ts`; render
  stable placeholder UI until mounted.
- Keep `suppressHydrationWarning` limited to the root `<html>` element.

## GitHub build data

`app/page.tsx` loads the Hobby Projects' repositories (`HOBBY_PROJECT_REPOS`, which must match
`content/hobby-projects.ts`) and contribution history at build time. The shared policy in
`lib/github-fetch.ts` adds the build User-Agent and a per-request timeout, throwing
`GitHubTimeoutError` on expiry. Repository requests are anonymous; contribution requests use
`GITHUB_TOKEN`. Only verified public repository identities reach live output. Unavailable or
rejected repositories omit their snapshots; transient failures, including a timeout, use reviewed
committed data. Missing repository data drops only a card's metadata line, never a card or
section. `parseRepos()` and `parseCalendar()` validate snapshots; malformed snapshots degrade to
empty data instead of failing the build.

Keep this path non-throwing and compatible with tokenless builds. The shared repository and
contribution contracts remain plain `.mjs` so the bare-Node snapshot refresh can import them.

## Verification

Use the narrowest relevant check while working, then run the affected fast gates before handoff:

```bash
npm run lint
npm run format:check
node scripts/sync-agents.mjs --check
npm run lint:agents
npm run test:unit:coverage
npm run build
```

Unit/component tests live in `tests/unit/`. Coverage policy is defined only in
`vitest.config.ts`; pure-JSX sections and shells are intentionally verified through seam tests.

Playwright specs live in `tests/`. Select by role, test ID, or ARIA state rather than Tailwind
classes. Local runs cover five projects; CI downloads the build artifact and runs the Chromium
projects against `out/`. `tests/global-setup.ts` rejects a foreign server already holding port
3100—stop that server instead of weakening the check. Use only the ports in
[Local runs](docs/agents/local-runs.md#ports).

## CI, releases, and deployment

- `.github/workflows/ci.yml` owns lint/build, coverage, static-export Playwright, advisory
  Lighthouse budgets, and changelog validation. The advisory decision and report-review
  responsibility are recorded in `docs/architecture.md` under Lighthouse merge policy.
- `.github/workflows/version.yml` tags every merge to `main` and stamps its changelog section from
  the branch's `changelog.d/` fragment; `scripts/next-version.mjs` is the version source of truth
  ([ADR 0006](docs/adr/0006-stamp-changelog-on-tag.md)).
- `.github/workflows/smoke.yml` checks the deployed site. Cloudflare Bot Fight Mode must stay off
  for GitHub-hosted runners to reach it.
- `.github/workflows/refresh.yml` refreshes baked GitHub data through Pages by default or dispatches
  CI for the Worker when `REFRESH_HOST` selects it. See the cutover sequence in `docs/architecture.md`.
- Cloudflare Pages deploys production directly from GitHub; no workflow here deploys it.
- `.github/workflows/deploy-worker.yml` promotes a tested `main` CI export to a
  `workers.dev` address for the hosting migration (#363). Until the cutover, give `wrangler.jsonc` no
  route, custom domain, binding or script, and keep Workers Builds disconnected. A new page needs its
  own set of rules in `public/_redirects`. See
  [Worker deployment](docs/architecture.md#worker-deployment) for pauses, recovery and monitoring.
- `.github/workflows/worker-preview.yml` publishes a PR's CI export to the separate
  `holland-vip-preview` Worker and links it in a PR comment; `worker-preview-cleanup.yml` removes it.
  Both hold credentials, so never check out or run a PR's code in them. The Actions policy
  `Worker Preview Cleanup triggers` must list every trigger of the cleanup workflow. See
  [Worker previews](docs/architecture.md#worker-previews).

## Documentation ownership

- `README.md`: concise human entry point.
- `docs/architecture.md`: stable technical explanations and pointers.
- `AGENTS.md`: authoritative agent rules; keep always-loaded guidance short.
- `CLAUDE.md` and `.github/copilot-instructions.md`: tool overlays that point here rather than
  copying the architecture.
- `CONTEXT.md`: domain glossary only.
- `CHANGELOG.md`: shipped release history.
- GitHub: the canonical destination and source for every work item. Issues are the unit of work,
  the private [Holland.VIP board](https://github.com/users/jwh3times/projects/8) is the single
  cross-repository view, and draft security advisories carry undisclosed vulnerabilities. Any
  human action an agent's work leaves behind becomes a private `ready-for-human` Issue on the
  board plus a step-by-step runbook in the private wiki (see Work tracking). No Markdown file
  holds a backlog, a next action, an active-Issue list, or a status summary.
- `private/README.md`: confidential storage contract.

Update the owning document when its contract changes. The full map, with each document's update
trigger, is the `Doc map` in [docs/agents/docs.md](docs/agents/docs.md). `/open-pr` runs the
`docs-updater` skill over the branch's changes and writes the changelog entry. Run `npm run format`
before agent synchronization.

## Agent artifacts

Skills install under `.agents/skills/` and are mirrored into generated `.claude/skills/`.
Subagents, when any exist, are authored under `.claude/agents/` and transformed into generated
`.codex/agents/`. After an install, or an edit to a subagent, run:

```bash
npm run format
npm run sync:agents
node scripts/sync-agents.mjs --check
node scripts/check-skills.mjs
npm run lint:agents
```

`npm run lint:agents` rejects authored sources that read wrongly from their mirrored copies, such as
a bare `$0`–`$9` in a `SKILL.md` or a relative link that breaks under `.claude/skills/`.

<!-- shared:shared-skills -->

`end-session`, `handoff`, `lets-go`, `open-pr`, `land`, `dependabot`, `docs-updater`, `what-next`,
`test-prover`, `ci-triage`, `records-audit`, `memory-audit`, `deliver` and `tldr` install from
`jwh3times/skills`. Never edit them here. Reinstalling overwrites a local edit.
A fix goes upstream, and what they need to know about this repository goes in the settings files
under `docs/agents/`. Most skills propose missing settings on first run. To opt in to `deliver`,
the maintainer must write both held-path lists and allow runs in the merging guide on `main`.
See `.agents/skills/deliver/settings/delivery.md`.

The other shared skills come from one `mattpocock/skills` snapshot, pinned by commit: v1.3.2 plus
the unreleased upstream commits up to `4cf254eb8a`. It is the same in every repository, and its
skills are never edited here either: what they need to know goes in this file or `docs/agents/`.
Moving to a newer snapshot is a change in `jwh3times/skills`. Keep
`.agents/skills/` out of every formatter: `scripts/check-skills.mjs` fails when an installed copy
differs from `skills-lock.json`, or the lock from these commands.

Re-running the install is the update; never run `npx skills update`, which leaves `.claude/skills/`
linked to its source instead of copied:

```bash
npx skills add jwh3times/skills -s end-session -s handoff -s lets-go -s open-pr -s land -s dependabot -s docs-updater -s what-next -s test-prover -s ci-triage -s records-audit -s memory-audit -s deliver -s tldr -a codex --copy -y
npx skills add mattpocock/skills#4cf254eb8ad1036500595515332f8b3030c25cce \
  -s ask-matt -s code-review -s codebase-design -s diagnosing-bugs -s domain-modeling -s grill-me \
  -s grill-with-docs -s grilling -s implement -s improve-codebase-architecture -s prototype \
  -s research -s setup-matt-pocock-skills -s tdd -s teach -s to-questionnaire -s to-spec \
  -s to-tickets -s triage -s wait-what -s wayfinder -s wizard -s writing-for-agents \
  -a codex --copy -y
node scripts/sync-agents.mjs
```

`scripts/sync-agents.mjs`, `lint-agent-neutrality.mjs`, `check-docs.mjs`, `check-skills.mjs`,
`guard.mjs`, and `sync-main.mjs`, `next-version.mjs`, `check-changelog.mjs` and
`stamp-changelog.mjs` where this repository carries them, are canonical in `jwh3times/skills` with
their tests: fix them there, then copy them here.
`sync-agents.mjs` also writes the marked blocks in this file: change them in `jwh3times/skills`, not
here. It registers `guard.mjs` in `.claude/settings.json` and `.codex/hooks.json` to stop commands and
edits these rules forbid. In Codex, review and trust the entry in `/hooks` after installation and
whenever the entry changes. Codex skips untrusted hooks and lets `ask` through. This repository's
own additions go in `docs/agents/guard.md`.

<!-- /shared:shared-skills -->

The decision is [ADR 0005](docs/adr/0005-shared-skills-install-from-jwh3times-skills.md).

The generator owns `.claude/skills/` and `.codex/` (see Non-negotiable constraints for the
symlink rule that guards both these and the authored trees). Prettier ignores the canonical scripts and `.agents/skills/`.
Run their suites with `node --test "scripts/*.test.mjs"`.

## Private workspace

Maintainers install the ignored independent companion repository with
`npm run bootstrap:private`. Read [Workspace bootstrap](docs/agents/workspace-bootstrap.md) when
setting up a machine, restoring credentials, or checking portability. Public work and private work
have separate Issues, histories, commits, and pushes.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
