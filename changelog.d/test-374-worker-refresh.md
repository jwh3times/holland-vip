### Added

- Added regression tests for scheduled and manual Worker refreshes. They check that two
  refreshes of the same commit get distinct build IDs and that fallback data triggers an
  Actions error before the build can be published.
