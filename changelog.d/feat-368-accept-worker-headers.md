### Added

- The parity comparison lists the four response header differences the owner accepted for Caitlyn's
  Cloudflare Worker as `ACCEPTED`, so they no longer fail it. Only those exact values on a Caitlyn
  preview are accepted: any other header change is still reported, and so are the same four on
  another site or kind of target (#368).
- The comparison of Caitlyn's first Worker with its production baseline, which passes, is recorded
  in `docs/baselines/caitlyn/comparisons/worker.json` (#368).

### Fixed

- The severity table in `docs/site-parity.md` says that a changed content type or security header
  fails a comparison. It had listed every header change as one to review (#368).
