/**
 * Makes GitHub unreachable for one build, to prove what the site serves from its committed
 * snapshots. Preload it, with no earlier responses cached in `.next/cache`:
 *
 *   NODE_OPTIONS="--import=./scripts/parity/github-outage.mjs" npm run build
 */
const reachable = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "api.github.com") throw new TypeError("fetch failed: simulated GitHub outage");
  return reachable(input, init);
};
