import { execSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import lock from "../../package-lock.json";
import manifest from "../../package.json";

test("npm resolves an exact PostCSS update while retaining the transitive override", () => {
  const dir = mkdtempSync(join(tmpdir(), "postcss-update-"));
  try {
    // Dependabot requests an exact version. Reuse the locked release to avoid registry access.
    const postcss = lock.packages["node_modules/postcss"].version;
    const devDependencies = { ...manifest.devDependencies, postcss };
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...manifest, devDependencies }));
    copyFileSync("package-lock.json", join(dir, "package-lock.json"));

    execSync("npm install --package-lock-only --offline --ignore-scripts --no-audit", {
      cwd: dir,
      stdio: "pipe",
    });
    expect(manifest.overrides.postcss).toBe("$postcss");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
