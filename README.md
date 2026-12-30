<!-- Temporary preview verification -->

# Holland.VIP

Jerry Holland's professional portfolio, built as a statically exported Next.js site and deployed
to [holland.vip](https://holland.vip) through Cloudflare Pages.

## Stack

- Next.js 16+ App Router and React 19
- TypeScript 7
- Tailwind CSS v4 with CSS-defined design tokens
- Vitest and Testing Library for unit/component tests
- Playwright for end-to-end tests
- Oxlint and Prettier

The production artifact is the portable `out/` directory. The application has no API routes,
runtime server, or runtime environment-variable dependency.

## Getting started

Use the Node version pinned in `.nvmrc`:

```bash
git clone https://github.com/jwh3times/holland-vip.git
cd holland-vip
nvm use
npm ci
npm run dev
```

Open <http://localhost:3100>. The local ports are listed in
[Local runs](docs/agents/local-runs.md#ports).

The public repository is self-contained. Maintainers restoring confidential workspace context can
install the independent private companion with:

```bash
npm run bootstrap:private
```

See [Workspace bootstrap](docs/agents/workspace-bootstrap.md) for machine recovery and credential
handling.

## Commands

| Command                            | Purpose                                 |
| ---------------------------------- | --------------------------------------- |
| `npm run dev`                      | Start the Next.js development server    |
| `npm run build`                    | Build the static export into `out/`     |
| `npm run preview`                  | Serve the built static export           |
| `npm run preview:worker`           | Serve it in the local Workers runtime   |
| `npm run smoke:production`         | Verify the deployed HTTP contract       |
| `npm run smoke:production:browser` | Verify the deployed browser contract    |
| `npm run lint`                     | Run Oxlint                              |
| `npm run lint:fix`                 | Apply safe Oxlint fixes                 |
| `npm run format`                   | Format the repository with Prettier     |
| `npm run format:check`             | Check formatting                        |
| `npm run test:unit`                | Run unit and component tests            |
| `npm run test:unit:coverage`       | Run the gated V8 coverage suite         |
| `npm run test:lighthouse`          | Audit the built export against budgets  |
| `npm test`                         | Run all Playwright projects             |
| `npm run sync:main`                | Fast-forward public and private `main`  |
| `npm run sync:agents`              | Regenerate Claude/Codex agent artifacts |
| `npm run sync:agents:check`        | Verify generated agent artifacts        |
| `npm run lint:agents`              | Check agent sources stay tool-neutral   |
| `npm run refresh:github-snapshots` | Refresh both validated GitHub fallbacks |

Playwright starts its own server. Set `E2E_TARGET=build` after `npm run build` to exercise the same
static-export target used in CI, or `PLAYWRIGHT_BASE_URL` to test a deployment or a server already
running.

After `npm run build`, `npm run test:lighthouse` runs the versioned performance and best-practices
budgets against `out/`. It uses Playwright's managed Chromium; install that browser once with
`npx playwright install chromium` if it is not already available.

## Architecture

Site copy lives in typed modules under `content/`; components render it without owning prose.
`app/page.tsx` composes the ordered sections. Build-time GitHub data uses committed, validated
fallback snapshots so tokenless and offline builds still succeed.

Read [Architecture](docs/architecture.md) before changing page composition, theming, the content
boundary, GitHub data fetching, test topology, deployment, or agent-artifact synchronization.
The domain vocabulary is defined in [CONTEXT.md](CONTEXT.md).

## Editing the portfolio

- Copy, roles, skills, and project descriptions: `content/`
- Contact email and social URLs: `lib/site-config.ts`
- Metadata: `app/layout.tsx`
- Page composition: `app/page.tsx`
- Theme tokens and semantic utilities: `app/globals.css`
- Static assets, response headers and redirects: `public/`

## Deployment and releases

Cloudflare Pages builds `main` with `npm run build` and publishes `out/`. No GitHub Actions workflow
deploys production. `public/_headers` is the source of truth for production security headers.

After CI passes on `main`, `Deploy Worker` promotes changed output from the tested export to
Cloudflare Workers Static Assets at a `workers.dev` address only. See
[Worker deployment](docs/architecture.md#worker-deployment).

The `Worker Preview` workflow publishes the export CI built for a pull request as a preview on
`workers.dev`, on a separate Worker, and links it in a comment on the pull request. For a fork or
Dependabot, a maintainer starts it by hand after reviewing the commit. The preview is removed when the
pull request closes. See [Worker previews](docs/architecture.md#worker-previews).

Every merge to `main` creates a `v<major>.<minor>.<build>` tag and GitHub Release. The release line
comes from `package.json`, and `scripts/next-version.mjs` computes the exact version. Each branch
writes its changelog entries to a `changelog.d/` fragment, which the release workflow stamps into
[CHANGELOG.md](CHANGELOG.md) under the version its merge mints.

## Contributing

Bug reports, accessibility fixes, and focused improvements are welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), and the private
reporting process in [SECURITY.md](SECURITY.md).

## License

Licensed under the [MIT License](LICENSE).
