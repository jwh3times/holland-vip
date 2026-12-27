// @vitest-environment node
import { describe, expect, it } from "vitest";
import { choosePreviewSource } from "@/scripts/preview-source.mjs";
import { asyncMock } from "./async-mock";

const REPOSITORY = "jwh3times/holland-vip";
const FORK = "someone/holland-vip";
const HEAD = "a".repeat(40);
const RUN = 7012345678;

type Json = Record<string, unknown>;

const pull = (change: Json = {}) => ({
  number: 12,
  state: "open",
  user: { login: "jwh3times" },
  head: { sha: HEAD, repo: { full_name: REPOSITORY } },
  base: { ref: "main" },
  ...change,
});
const ciRun = (change: Json = {}) => ({
  id: RUN,
  run_attempt: 1,
  path: ".github/workflows/ci.yml",
  event: "pull_request",
  conclusion: "success",
  head_sha: HEAD,
  head_repository: { full_name: REPOSITORY },
  pull_requests: [{ number: 12 }],
  ...change,
});
const fromFork = { head: { sha: HEAD, repo: { full_name: FORK } } };
const fromDependabot = { user: { login: "dependabot[bot]" } };

/** GitHub's answers; `runs` is what its run search returns for the reviewed commit. */
function github({
  pr = pull(),
  run = ciRun(),
  runs = [run],
}: { pr?: Json; run?: Json; runs?: Json[] } = {}) {
  return asyncMock((path: string) => {
    if (path === "/pulls/12") return pr;
    if (path === `/actions/runs/${RUN}`) return run;
    if (path.startsWith("/actions/workflows/ci.yml/runs?")) {
      const query = new URLSearchParams(path.split("?")[1]);
      expect(Object.fromEntries(query)).toMatchObject({
        head_sha: HEAD,
        event: "pull_request",
        status: "success",
      });
      return { workflow_runs: runs };
    }
    throw new Error(`Unexpected request: ${path}`);
  });
}

const automatic = (answers = {}) =>
  choosePreviewSource({ github: github(answers), repository: REPOSITORY, runId: String(RUN) });
const requested = (answers = {}, sha = HEAD) =>
  choosePreviewSource({ github: github(answers), repository: REPOSITORY, pr: "12", sha });

describe("choosing what to preview", () => {
  describe("when CI finishes", () => {
    it("takes the pull request's tested commit and the run that tested it", async () => {
      expect(await automatic()).toEqual({
        pr: 12,
        headSha: HEAD,
        runId: String(RUN),
        runAttempt: 1,
      });
    });

    it("looks past a closed pull request that shares the commit", async () => {
      const api = github({ run: ciRun({ pull_requests: [{ number: 11 }, { number: 12 }] }) });
      const answers = asyncMock((path: string) =>
        path === "/pulls/11" ? pull({ number: 11, state: "closed" }) : api(path)
      );
      expect(
        await choosePreviewSource({ github: answers, repository: REPOSITORY, runId: String(RUN) })
      ).toMatchObject({ pr: 12 });
    });

    it.each([
      ["a fork", { pr: pull(fromFork) }, "maintainer"],
      ["Dependabot", { pr: pull(fromDependabot) }, "maintainer"],
      [
        "a commit that is no longer the newest",
        { run: ciRun({ head_sha: "b".repeat(40) }) },
        "newer commit",
      ],
      ["a closed pull request", { pr: pull({ state: "closed" }) }, "not open"],
      [
        "a run no pull request is open for",
        { run: ciRun({ pull_requests: [] }) },
        "No open pull request",
      ],
      [
        "a pull request into another branch",
        { pr: pull({ base: { ref: "next" } }) },
        "does not target main",
      ],
    ])("skips %s and says why", async (_, answers, reason) => {
      expect(await automatic(answers)).toEqual({ skip: expect.stringContaining(reason) as string });
    });

    it.each([
      ["failed", { conclusion: "failure" }],
      ["was not for a pull request", { event: "push" }],
      ["is another workflow's", { path: ".github/workflows/smoke.yml" }],
    ])("refuses a run that %s", async (_, change) => {
      await expect(automatic({ run: ciRun(change) })).rejects.toThrow("successful CI run");
    });
  });

  it("refuses a run that is not given by its ID before asking GitHub anything", async () => {
    const api = github();
    await expect(
      choosePreviewSource({ github: api, repository: REPOSITORY, runId: "1/../2" })
    ).rejects.toThrow("by its ID");
    expect(api).not.toHaveBeenCalled();
  });

  describe("when a maintainer asks", () => {
    it.each([
      ["a fork", { pr: pull(fromFork), run: ciRun({ head_repository: { full_name: FORK } }) }],
      ["Dependabot", { pr: pull(fromDependabot) }],
      ["this repository", {}],
    ])("takes the reviewed commit from %s", async (_, answers) => {
      expect(await requested(answers)).toMatchObject({ pr: 12, headSha: HEAD, runId: String(RUN) });
    });

    it("takes the newest of several runs of the commit", async () => {
      const runs = [ciRun({ id: 5 }), ciRun({ id: 9, run_attempt: 3 }), ciRun({ id: 7 })];
      expect(await requested({ runs })).toMatchObject({ runId: "9", runAttempt: 3 });
    });

    it("refuses when the pull request moved on after the review", async () => {
      const pr = pull({ head: { sha: "b".repeat(40), repo: { full_name: REPOSITORY } } });
      await expect(requested({ pr })).rejects.toThrow("newer commit");
    });

    it("refuses a commit whose checks have not passed", async () => {
      await expect(requested({ runs: [] })).rejects.toThrow("no successful CI run");
    });

    it("ignores another repository's run of the same commit", async () => {
      const runs = [ciRun({ head_repository: { full_name: FORK } })];
      await expect(requested({ runs })).rejects.toThrow("no successful CI run");
    });

    it("refuses a closed pull request", async () => {
      await expect(requested({ pr: pull({ state: "closed" }) })).rejects.toThrow("not open");
    });

    it.each([
      ["a short commit", "12", "a".repeat(7)],
      ["more than a commit", "12", `${HEAD}\nrun-id=1`],
      ["a branch name", "12", "main"],
      ["a malformed pull request", "12/../13", HEAD],
      ["no pull request", "", HEAD],
    ])("refuses %s before asking GitHub anything", async (_, pr, sha) => {
      const api = github();
      await expect(
        choosePreviewSource({ github: api, repository: REPOSITORY, pr, sha })
      ).rejects.toThrow("full commit SHA");
      expect(api).not.toHaveBeenCalled();
    });
  });
});
