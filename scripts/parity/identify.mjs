import { readPage } from "./page-content.mjs";

const API = "https://api.github.com";
const COMMITS_SEARCHED = 15;

async function getJson(path) {
  const response = await fetch(`${API}${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "site-parity" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
  return response.json();
}

async function buildIdAt(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  return response.ok ? readPage(await response.text()).buildId : null;
}

/**
 * Finds the Cloudflare Pages deployment serving a build: the newest commit on main whose Pages
 * check links to a deployment with the same Next.js build ID. Matching the build, not the commit,
 * is what tells two deployments of one commit apart.
 */
export async function identifyDeployment({ repository, buildId }) {
  const commits = await getJson(`/repos/${repository}/commits?per_page=${COMMITS_SEARCHED}`);
  for (const { sha } of commits) {
    const name = encodeURIComponent("Cloudflare Pages");
    const { check_runs: checks } = await getJson(
      `/repos/${repository}/commits/${sha}/check-runs?check_name=${name}`
    );
    for (const { conclusion, completed_at: deployedAt, output } of checks) {
      const url = /https:\/\/[0-9a-f]+\.[\w-]+\.pages\.dev/.exec(output?.summary ?? "")?.[0];
      if (conclusion !== "success" || !url) continue;
      if ((await buildIdAt(url)) === buildId) return { commit: sha, deployedAt, url };
    }
  }
  throw new Error(
    `No Pages deployment of the last ${COMMITS_SEARCHED} commits is build ${buildId}`
  );
}
