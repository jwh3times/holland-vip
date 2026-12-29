import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";

/**
 * Sets outputs of the current GitHub Actions step. Does nothing elsewhere.
 * @param {Record<string, string | number | boolean>} outputs
 * @param {Record<string, string | undefined>} [env]
 */
export async function setOutputs(outputs, env = process.env) {
  if (!env.GITHUB_OUTPUT) return;
  const lines = Object.entries(outputs).map(([name, value]) => {
    assert(!/[\r\n]/.test(String(value)), `The output ${name} must be one line`);
    return `${name}=${value}\n`;
  });
  await appendFile(env.GITHUB_OUTPUT, lines.join(""));
}

/**
 * Adds Markdown to the summary of the current GitHub Actions run. Does nothing elsewhere.
 * @param {string} markdown
 * @param {Record<string, string | undefined>} [env]
 */
export async function addSummary(markdown, env = process.env) {
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, markdown);
}
