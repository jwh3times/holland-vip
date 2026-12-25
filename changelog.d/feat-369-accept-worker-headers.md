### Added

- The comparison of Holland.VIP's first Cloudflare Worker with its production baseline, which
  passes, is recorded in `docs/baselines/holland-vip/comparisons/worker.json` (#369).

### Changed

- The parity comparison also lists the four response header differences as `ACCEPTED` on a
  Holland.VIP Worker preview, now that the owner has accepted them for this site as well as
  Caitlyn's. Any other header change still fails or asks for review (#369).
