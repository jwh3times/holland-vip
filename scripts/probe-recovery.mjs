import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { readPage } from "./parity/page-content.mjs";
import { SITES } from "./parity/sites/index.mjs";

export async function probe(
  { site, fallback, build, samples, from, authorizedAt, target },
  {
    request = fetch,
    now = Date.now,
    wait = delay,
    report = (record) => console.log(JSON.stringify(record)),
  } = {}
) {
  assert(Object.hasOwn(SITES, site), "Invalid site");
  const { liveUrl, repository } = SITES[site];
  const origin = target ?? liveUrl;
  assert(
    /^https:\/\/[a-z0-9.-]+$/.test(origin) &&
      new URL(origin).origin === origin &&
      origin !== fallback,
    "Invalid HTTPS target"
  );
  const project = repository.split("/")[1];
  assert(
    /^https:\/\/[0-9a-f]{8}\.[a-z-]+\.pages\.dev$/.test(fallback) &&
      fallback.endsWith(`.${project}.pages.dev`),
    "Invalid pinned Pages URL"
  );
  assert(Number.isSafeInteger(samples) && samples >= 2, "Invalid sample count");
  assert(typeof build === "string" && /^[\w-]+$/.test(build), "Invalid build ID");
  const timed = authorizedAt !== undefined || from !== undefined;
  const start = Date.parse(authorizedAt);
  if (timed) {
    assert(from && /^[\w-]+$/.test(from) && from !== build, "Invalid starting build");
    assert(
      start <= now() && new Date(start).toISOString().replace(".000Z", "Z") === authorizedAt,
      "Invalid authorization time"
    );
  }
  const title = site === "caitlyn" ? "Caitlyn Holland" : "Jerry Holland | Senior Software Engineer";
  async function sample(url, role) {
    let status, page;
    try {
      const response = await request(url, {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
      });
      status = response.status;
      page = readPage(await response.text());
    } catch {
      throw new Error(`${role} HTTPS request failed`);
    }
    assert.equal(status, 200, `${role} HTTP ${status}`);
    assert.equal(page.metadata.title, title, `${role} site mismatch`);
    return page.buildId;
  }
  let confirmations = 0;
  for (let i = 0; i < samples; i++) {
    if (i) await wait(5000);
    const [publicBuild, fallbackBuild] = await Promise.all([
      sample(origin, "public"),
      sample(fallback, "fallback"),
    ]);
    assert.equal(fallbackBuild, build, "Fallback build changed");
    if (timed && i === 0) assert.equal(publicBuild, from, "Expected initial build");
    if (publicBuild === build) confirmations++;
    else assert(timed && confirmations === 0 && publicBuild === from, "Unexpected public build");
    const end = now();
    const elapsedMs = timed ? end - start : undefined;
    if (timed)
      assert(
        elapsedMs >= 0 && elapsedMs <= 15 * 60_000,
        "Recovery exceeded 15 minutes or clock moved backwards"
      );
    report({
      site,
      isolated: origin !== liveUrl,
      at: new Date(end).toISOString(),
      publicBuild,
      fallbackBuild,
      elapsedMs,
    });
  }
  assert(confirmations >= 2, "Pinned build not confirmed twice");
}

if (import.meta.main) {
  try {
    const string = { type: "string" };
    const { values } = parseArgs({
      options: {
        site: string,
        target: string,
        fallback: string,
        build: string,
        samples: string,
        from: string,
        "authorized-at": string,
      },
    });
    await probe({
      ...values,
      samples: Number(values.samples ?? 3),
      authorizedAt: values["authorized-at"],
    });
  } catch (error) {
    console.error(JSON.stringify({ at: new Date().toISOString(), error: error.message }));
    process.exitCode = 1;
  }
}
