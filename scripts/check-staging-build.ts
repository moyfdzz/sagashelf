// Refuses to deploy a build as staging unless it really is the staging configuration (SAG-268,
// ADR-065). Run by `npm run deploy:staging`, the deploy command of the staging Worker in Workers
// Builds, right before `wrangler deploy --config build/server/wrangler.json`: the deploy is given the
// very file checked here, never the redirect of `.wrangler/deploy` or the root `wrangler.jsonc`,
// which is production's and would take the custom domains.
//
// Usage: CLOUDFLARE_ENV=staging npm run build, then npm run deploy:staging
import { existsSync, readFileSync } from "node:fs";

import {
  stagingBuildProblems,
  type BuiltConfig,
} from "../server/staging-build-check";

const path = "build/server/wrangler.json";
if (!existsSync(path)) {
  console.error(
    `No ${path}: build first with CLOUDFLARE_ENV=staging npm run build`,
  );
  process.exit(1);
}

const config = JSON.parse(readFileSync(path, "utf8")) as BuiltConfig;
const problems = stagingBuildProblems(config);
if (problems.length > 0) {
  console.error("Refusing to deploy this build as staging:");
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
console.log("The build is the staging configuration: deploying.");
