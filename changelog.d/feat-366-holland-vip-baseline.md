### Added

- The production baseline for this site is recorded in `docs/baselines/holland-vip/`, with the
  comparisons that proved it: a fresh build and the current deployment pass, a build made while
  GitHub is unreachable needs review, and a deliberately broken copy fails (#366).
- `scripts/site-parity.mjs` reads the GitHub data a build baked into the page and judges it on its
  own. Newer data passes, older or fallback data needs review, and missing, shortened or
  contradictory data fails (#366).
- The parity tool checks that a site's other addresses, such as `www`, still lead to the same path,
  and refuses a baseline whose pages do not each load exactly one analytics beacon (#366).

### Changed

- Parity captures mask date-dependent text in page metadata as well as in the page, and paint
  sections that are off screen before scanning and photographing them. Each comparison keeps both
  sides' performance samples (#366).
