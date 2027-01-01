### Fixed

- Worker verification now retries stale deployment status after upload so a delayed traffic
  update can settle. Verification still fails unless the new version receives all traffic.
