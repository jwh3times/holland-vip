import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pollDeploymentStatus } from "./verify-worker.mjs";

// Only this step needs credentials. Keep raw Wrangler metadata out of the job log.
const output = await readFile(process.argv[2], "utf8");
const status = await pollDeploymentStatus(output, () =>
  execFileSync(
    process.execPath,
    ["node_modules/wrangler/bin/wrangler.js", "deployments", "status", "--json"],
    {
      encoding: "utf8",
      timeout: 12_000,
    }
  )
);
process.stdout.write(status);
