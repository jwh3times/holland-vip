import { JSDOM } from "jsdom";

/**
 * @typedef {object} GithubData what one build of the Portfolio baked in from GitHub
 * @property {string | null} source `live`, or `fallback` when any request used a snapshot
 * @property {Record<string, { stars: number, pushed: string } | null>} repositories by Hobby
 *   Project, null for a card without its repository line
 * @property {{ shown: Record<string, number | null>, days: Record<string, number> }} contributions
 *   every total the page shows, and the calendar's count for each date
 */

const number = (text) => (/^[\d,]+$/.test(text ?? "") ? Number(text.replaceAll(",", "")) : null);

/** Reads the GitHub data back out of a page, where it is ordinary text and heatmap cells. */
export function readGithubData(html) {
  const dom = new JSDOM(html);
  const { document } = dom.window;
  try {
    const texts = [...document.querySelectorAll("div, span")].map((element) => ({
      element,
      text: element.textContent.trim(),
    }));
    const stat = (label) =>
      number(
        texts.find(({ text }) => text === label)?.element.previousElementSibling?.textContent.trim()
      );
    const totalOf = (text) => number(/^([\d,]+) contributions/.exec(text ?? "")?.[1]);

    const repositories = {};
    for (const card of document.querySelectorAll("#projects article")) {
      const line = [...card.querySelectorAll("span")]
        .map(({ textContent }) =>
          /^(?:★ ([\d,]+) · )?pushed (\d{4}-\d{2}-\d{2})$/.exec(textContent.trim())
        )
        .find(Boolean);
      repositories[card.querySelector("h3").textContent.trim()] = line
        ? { stars: number(line[1]) ?? 0, pushed: line[2] }
        : null;
    }

    const days = {};
    for (const cell of document.querySelectorAll("[data-level][title]")) {
      const [, count, date] = /^([\d,]+) on (\d{4}-\d{2}-\d{2})$/.exec(cell.title) ?? [];
      if (date) days[date] = number(count);
    }

    return {
      source:
        document
          .querySelector("[data-github-data-source]")
          ?.getAttribute("data-github-data-source") ?? null,
      repositories,
      contributions: {
        shown: {
          "12-month stat": stat("contributions / 12mo"),
          "30-day stat": stat("contributions / 30d"),
          "heatmap total": totalOf(
            texts.find(({ text }) => /^[\d,]+ contributions$/.test(text))?.text
          ),
          "heatmap summary": totalOf(
            document
              .querySelector('[role="img"][aria-label*=" contributions "]')
              ?.getAttribute("aria-label")
          ),
        },
        days,
      },
    };
  } finally {
    dom.window.close();
  }
}

const DAY = 24 * 60 * 60 * 1000;
const sum = (counts) => counts.reduce((total, count) => total + count, 0);

/** Why the data one page shows cannot be right, whatever GitHub answered: it is missing or split. */
export function findDataProblems({ source, repositories, contributions }) {
  const problems = [];
  if (source !== "live" && source !== "fallback") {
    problems.push(`the page names ${source ?? "nothing"} as its GitHub data source`);
  }
  if (Object.keys(repositories).length === 0) problems.push("no repository data");
  for (const [name, repository] of Object.entries(repositories)) {
    if (!repository) problems.push(`${name} shows no repository data`);
  }

  const dates = Object.keys(contributions.days);
  if (dates.length === 0) return [...problems, "no contribution calendar"];
  for (const [index, date] of dates.entries()) {
    const next = new Date(Date.parse(date) + DAY).toISOString().slice(0, 10);
    if (index < dates.length - 1 && dates[index + 1] !== next) {
      problems.push(`the contribution calendar has no ${next}`);
    }
  }
  const counts = Object.values(contributions.days);
  for (const [place, shown] of Object.entries(contributions.shown)) {
    const counted = sum(place === "30-day stat" ? counts.slice(-30) : counts);
    if (shown !== counted) {
      problems.push(`the ${place} says ${shown ?? "nothing"}, the calendar adds up to ${counted}`);
    }
  }
  return problems;
}

/**
 * What a person must explain about data that is sound in itself. A later build has newer data, so
 * only data that went backwards counts: a snapshot, an old build, or a token that sees less.
 */
export function findOlderData(before, after) {
  const changes = [];
  if (before.source !== after.source) {
    changes.push(`built from ${after.source} data, the baseline from ${before.source}`);
  }
  for (const [name, { pushed }] of Object.entries(after.repositories)) {
    const known = before.repositories[name]?.pushed;
    if (known > pushed) changes.push(`${name} was pushed ${pushed}, in the baseline ${known}`);
  }
  const [was, is] = [before.contributions.days, after.contributions.days];
  const [lastWas, lastIs] = [was, is].map((days) => Object.keys(days).at(-1));
  if (lastIs < lastWas) {
    changes.push(`the calendar ends on ${lastIs}, in the baseline on ${lastWas}`);
  }
  const shared = Object.keys(was).filter((date) => date in is);
  const [countWas, countIs] = [was, is].map((days) => sum(shared.map((date) => days[date])));
  if (countIs < countWas) {
    changes.push(
      `${countIs} contributions on the ${shared.length} days both cover, in the baseline ${countWas}`
    );
  }
  return changes;
}
