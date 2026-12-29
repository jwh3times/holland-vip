# Delivery

When the maintainer starts `/deliver`, the run checks the paths each pull request changes.
A match leaves the pull request open for review. The maintainer can lift a hold in the first
list for one run. The second list always takes precedence.

The [delivery settings](../../.agents/skills/deliver/settings/delivery.md) define the pattern
syntax and the built-in holds on the guard, hooks and merge rules.

## Held paths

- `(^|/)(app|components)/` — Review layout, navigation and interactions in both themes.
- `(^|/)content/` — Check portfolio claims and wording before publication.
- `(^|/)public/(?!(?:_headers|_redirects|\.well-known/security\.txt)/?$)` — Check published assets, screenshots and site metadata.
- `(^|/)lib/(site-config|accent)\.ts$` — Verify contact links, social profiles and theme colors.
- `(^|/)(LICENSE(\.md)?|THIRD_PARTY_NOTICES\.md|CODE_OF_CONDUCT\.md)$` — Review changes to license terms, attribution and conduct rules.

## Always held paths

- `^\.github/(workflows|actions)/` — Workflows and local actions can use credentials, publish builds or write to the repository.
- `(^|/)scripts/((deploy|publish|preview)(-[\w-]+)?|remove-previews|validate-preview-export)\.mjs$` — These scripts select, publish or remove builds.
- `(^|/)scripts/verify-(preview|worker|cloudflare-deployment)\.mjs$` — These checks verify deployment identity and access to Cloudflare resources.
- `(^|/)scripts/(build-manifest|plain-request|check-production-(browser|smoke))\.mjs$` — Deployment checks rely on these helpers to identify the build and verify what the host serves.
- `(^|/)scripts/(next-version|check-changelog|stamp-changelog)\.mjs$` — These scripts determine which versions and release notes get published.
- `(^|/)(wrangler(\.[^/]+)?\.(jsonc?|toml)|next\.config\.[cm]?[jt]s)$` — Hosting and export settings control bindings, routes and the files deployed.
- `(^|/)public/(_headers|_redirects|\.well-known/security\.txt)$` — Review changes to security policy, request routing and vulnerability reporting.
- `(^|/)(\.env(\.[^/]+)?|\.npmrc|\.dev\.vars(\.[^/]+)?|CODEOWNERS|SECURITY\.md)$` — Protect credential configuration, review ownership and security reporting.
- `(^|/)(lib/github-fetch\.ts|scripts/refresh-github-snapshots\.mjs)$` — Check where the build and snapshot refresh send the GitHub token.
- `(^|/)scripts/(bootstrap-private|sync-agents|sync-main)\.mjs$` — These scripts handle repository access, hook registration or synchronization across checkouts.
- `(^|/)(migrations|drizzle)/` — Reverting a merge cannot undo an applied database migration.
