/**
 * The commit status that keeps a pull request with a migration from being merged (and so deployed
 * by Workers Builds) before the migration is in production (SAG-293, ADR-070). The CI of a pull
 * request (the workflow Migration gate) sets it; the migration workflow turns it green on the commit it applied. The ruleset of
 * `main` requires it. Node only: the Worker never imports this.
 */

/** The name of the status, as the ruleset of `main` requires it. */
export const migrationStatusContext = "Migrations applied to production";

/** GitHub asks for "a short description" and states no limit; 140 characters is a safe cap. */
const maxDescription = 140;

export type CommitStatus = { context: string; state: string };

export type StatusToSet = {
  state: "success" | "pending";
  description: string;
};

/** Every file under `drizzle/` counts, with no exception (owner, 2026-11-27). */
export function touchesMigrations(files: readonly string[]): boolean {
  return files.some((file) => file.startsWith("drizzle/"));
}

/**
 * What the CI of a pull request sets on its head commit, or null to leave it alone.
 * `statuses` come as GitHub lists them, newest first. A green status is never turned back to
 * pending: the migration workflow may have marked this commit before the CI ran again.
 */
export function gateStatus(
  files: readonly string[],
  statuses: readonly CommitStatus[],
  branch: string,
): StatusToSet | null {
  const latest = statuses.find((s) => s.context === migrationStatusContext);
  if (latest?.state === "success") return null;
  if (!touchesMigrations(files)) {
    return {
      state: "success",
      description: "No migration in this pull request",
    };
  }
  return {
    state: "pending",
    description: `Run Database migrations with pr_branch=${branch}`.slice(
      0,
      maxDescription,
    ),
  };
}

/** What the migration workflow sets on the commit whose `drizzle/` it applied to production. */
export function appliedStatus(): StatusToSet {
  return {
    state: "success",
    description: "Applied to production by Database migrations",
  };
}
