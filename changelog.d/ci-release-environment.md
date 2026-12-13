### Security

- CI: the `Version` workflow's release job declares `environment: release`, and the release GitHub
  App's private key is an environment secret of `release` instead of a repository secret, which a
  workflow on any branch could read. The environment's deployment-branch policy admits only `main`.
  The workflow header and `docs/agents/merging.md` say where the key lives.
