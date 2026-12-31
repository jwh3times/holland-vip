import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { probe } from "./probe-recovery.mjs";

const live = "https://holland.vip";
const isolated = "https://drill.example.org";
const fallback = "https://1234abcd.holland-vip.pages.dev";
const options = { site: "holland-vip", fallback, build: "pinned", samples: 3 };
const start = Date.parse("2026-12-30T10:00:00Z");

test("times the transition from authorization through the last verified sample", async () => {
  const recovery = { from: "original", authorizedAt: "2026-12-30T09:45:10Z" };
  const recovering = (url, i) => (url === live && i === 0 ? { id: "original" } : {});
  await assert.rejects(
    rehearsal(recovering, (ms) => (ms === 10000 ? 4000 : ms)).run(recovery),
    /clock moved backwards/
  );
  await assert.rejects(
    rehearsal(recovering, (ms) => ms / 2).run({
      ...recovery,
      authorizedAt: "2026-12-30T09:45:09Z",
    }),
    /15 minutes/
  );
  const transition = rehearsal((url, i) => (url === isolated && i === 0 ? { id: "original" } : {}));
  await transition.run({ ...recovery, target: isolated });
  assert.equal(transition.records[0].isolated, true);
  assert.deepEqual(
    transition.records.map((r) => r.publicBuild),
    ["original", "pinned", "pinned"]
  );
  assert.equal(transition.records.at(-1).elapsedMs, 900000);
  const late = rehearsal((url, i) => (url === live && i === 0 ? { id: "original" } : {}));
  await assert.rejects(
    late.run({ ...recovery, authorizedAt: "2026-12-30T09:45:09Z" }),
    /15 minutes/
  );
  for (const args of [
    { from: "original" },
    { authorizedAt: recovery.authorizedAt },
    { ...recovery, from: "pinned" },
    { ...recovery, authorizedAt: "2026-12-30T10:00:01Z" },
  ]) {
    await assert.rejects(rehearsal(() => ({})).run(args), /Invalid/);
  }
  const stuck = rehearsal((url) => (url === live ? { id: "original" } : {}));
  const wrong = rehearsal((url, i) => (url === live ? { id: i === 0 ? "original" : "stray" } : {}));
  await assert.rejects(wrong.run(recovery), /Unexpected public build/);
  await assert.rejects(stuck.run(recovery), /not confirmed/);
  const last = rehearsal((url, i) => (url === live && i < 2 ? { id: "original" } : {}));
  await assert.rejects(last.run(recovery), /not confirmed/);
  await assert.rejects(rehearsal(() => ({})).run(recovery), /initial build/);
  const reverted = rehearsal((url, i) => (url === live && i !== 1 ? { id: "original" } : {}));
  await assert.rejects(reverted.run(recovery), /Unexpected public build/);
});

test("rejects a single interruption, wrong site or changed pin", async () => {
  const malformed = spawnSync(process.execPath, ["scripts/probe-recovery.mjs", "private-value"], {
    encoding: "utf8",
  });
  assert.equal(malformed.status, 1);
  assert.equal(JSON.parse(malformed.stderr).error, "Invalid probe arguments");
  for (const [target, response, message] of [
    [live, { status: 503 }, /public HTTP 503/],
    [fallback, { status: 302 }, /fallback HTTP 302/],
    [live, { title: "Caitlyn Holland" }, /public site mismatch/],
    [live, { id: "unexpected" }, /Unexpected public build/],
    [fallback, { id: "unexpected" }, /Fallback build changed/],
  ]) {
    const { run, records } = rehearsal((url, i) => (url === target && i === 1 ? response : {}));
    await assert.rejects(run(), message);
    assert.equal(records.length, 1);
  }
  const { run } = rehearsal(() => {
    throw new Error("private details");
  });
  await assert.rejects(run(), /^Error: public HTTPS request failed$/);
  for (const args of [
    { site: "unknown" },
    { samples: 0 },
    { samples: 1 },
    { samples: 1.5 },
    { build: "" },
    { fallback: live },
    { fallback: "https://1234abcd.caitlyn-holland-vip.pages.dev" },
    { target: fallback },
    { target: "http://drill.example.org" },
    { fallback: fallback.replace("https:", "http:") },
    { fallback: fallback + ".example.com" },
  ]) {
    await assert.rejects(run(args), /Invalid/);
  }
});

function rehearsal(answer, wall = (ms) => ms) {
  const records = [];
  let now = start;
  const client = {
    now: () => start + wall(now - start),
    monotonic: () => now - start,
    wait: async (ms) => {
      now += ms;
    },
    report: (record) => records.push(record),
    request: async (url, init) => {
      assert.equal(init.redirect, "error");
      assert.ok(init.signal instanceof AbortSignal);
      assert.ok([live, fallback, isolated].includes(url));
      const {
        id = "pinned",
        status = 200,
        title = "Jerry Holland | Senior Software Engineer",
      } = answer(url, records.length);
      return new Response(`<title>${title}</title><script>{"b":"${id}"}</script>`, { status });
    },
  };
  return { records, run: (args = {}) => probe({ ...options, ...args }, client) };
}

test("samples both pinned and public builds without claiming a recovery", async () => {
  const calls = [];
  const { run, records } = rehearsal((url) => {
    calls.push(url);
    return {};
  });
  await run();
  assert.deepEqual(calls.sort(), [live, live, live, fallback, fallback, fallback].sort());
  assert.deepEqual(
    records.map((row) => row.at),
    ["2026-12-30T10:00:00.000Z", "2026-12-30T10:00:05.000Z", "2026-12-30T10:00:10.000Z"]
  );
  for (const row of records) {
    assert.equal(row.publicBuild, "pinned");
    assert.equal(row.fallbackBuild, "pinned");
    assert.equal(row.elapsedMs, undefined);
  }
});
