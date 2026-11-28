// Sets the commit status "Migrations applied to production" (SAG-293, ADR-070).
//   npx tsx scripts/migration-gate.ts pr       CI of a pull request: green without migrations,
//                                              pending with them (never undoes a green one)
//   npx tsx scripts/migration-gate.ts applied  the migration workflow, after production: green
// Reads GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL and COMMIT; `pr` also PR_NUMBER and
// PR_BRANCH, and `applied` takes TARGET_URL (the run) when set. The token needs `statuses: write`
// (and `pull-requests: read` for `pr`). It never reads or prints any other secret.
import {
  appliedStatus,
  type CommitStatus,
  gateStatus,
  migrationStatusContext,
  type StatusToSet,
} from "../server/migrations/migration-gate";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is empty`);
  return value;
}

const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
const repository = required("GITHUB_REPOSITORY");
const token = required("GITHUB_TOKEN");
const commit = required("COMMIT");
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("COMMIT is not a commit");

async function github(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`${api}/repos/${repository}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      ...(init?.body ? { "content-type": "application/json" } : {}),
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} to ${path}`);
  }
  return response.json();
}

/** Every file the pull request changes (GitHub lists at most 3,000). */
async function changedFiles(pr: string): Promise<string[]> {
  const files: string[] = [];
  for (let page = 1; page <= 30; page++) {
    const batch = (await github(
      `/pulls/${pr}/files?per_page=100&page=${page}`,
    )) as { filename: string }[];
    files.push(...batch.map((f) => f.filename));
    if (batch.length < 100) break;
  }
  return files;
}

async function setStatus(status: StatusToSet, targetUrl?: string) {
  await github(`/statuses/${commit}`, {
    method: "POST",
    body: JSON.stringify({
      context: migrationStatusContext,
      ...status,
      ...(targetUrl ? { target_url: targetUrl } : {}),
    }),
  });
  console.log(`${status.state} on ${commit}: ${status.description}`);
}

const mode = process.argv[2];
if (mode === "pr") {
  const pr = required("PR_NUMBER");
  if (!/^\d+$/.test(pr)) throw new Error("PR_NUMBER is not a number");
  const files = await changedFiles(pr);
  // Read just before writing: the migration workflow may have marked the commit meanwhile. A
  // mark that lands in the moment between this read and the write is turned back to pending;
  // running Database migrations again marks it.
  const statuses = (await github(
    `/commits/${commit}/statuses?per_page=100`,
  )) as CommitStatus[];
  const status = gateStatus(files, statuses, required("PR_BRANCH"));
  if (status) await setStatus(status);
  else console.log(`${commit} is already marked as applied.`);
} else if (mode === "applied") {
  await setStatus(appliedStatus(), process.env.TARGET_URL);
} else {
  throw new Error("Usage: migration-gate.ts pr | applied");
}
