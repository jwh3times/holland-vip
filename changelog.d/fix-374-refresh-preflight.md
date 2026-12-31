### Fixed

- The Worker publisher now rejects a GitHub data refresh unless the manifest identifies it
  as a refresh and the exported homepage reports live data. Ordinary builds can still use
  the committed snapshots.
