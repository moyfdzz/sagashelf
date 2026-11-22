/**
 * What a build must look like before `npm run deploy:staging` sends it (SAG-268, ADR-065).
 *
 * Workers Builds deploys to the Worker it is connected to, whatever name the built configuration
 * has. On 2026-11-22 the staging Worker was built with plain `npm run build`, so it got the
 * production configuration, took the custom domains `sagashelf.app` and `www.sagashelf.app`, and
 * the site answered from a Worker without a database for about half an hour. This reads the
 * configuration the build wrote (`build/server/wrangler.json`) and lists every reason not to deploy
 * it as staging; the deploy goes ahead only when the list is empty.
 */
export type BuiltConfig = {
  name?: unknown;
  targetEnvironment?: unknown;
  vars?: Record<string, unknown>;
  routes?: unknown[];
  route?: unknown;
  triggers?: { crons?: unknown[] };
};

export function stagingBuildProblems(config: BuiltConfig): string[] {
  const problems: string[] = [];
  if (config.name !== "sagashelf-staging") {
    problems.push(
      `the Worker name is ${String(config.name)}, not sagashelf-staging`,
    );
  }
  if (config.targetEnvironment !== "staging") {
    problems.push(
      "the build was not made for the staging environment (build with CLOUDFLARE_ENV=staging)",
    );
  }
  if (config.vars?.APP_ENV !== "staging") {
    problems.push("APP_ENV is not staging");
  }
  const publishableKey = config.vars?.CLERK_PUBLISHABLE_KEY;
  if (
    typeof publishableKey !== "string" ||
    !publishableKey.startsWith("pk_test_")
  ) {
    problems.push("the Clerk key is not one of the development instance");
  }
  if ((config.routes ?? []).length > 0 || config.route !== undefined) {
    problems.push("it has routes or custom domains");
  }
  if ((config.triggers?.crons ?? []).length > 0) {
    problems.push("it has Cron Triggers");
  }
  return problems;
}
