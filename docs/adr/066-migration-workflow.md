# ADR-066: Migrations through a GitHub workflow, staging first, production after the owner's approval

- **Status:** Accepted
- **Date:** 2026-11-23
- **Implementation:** Partial (SAG-267): the workflow, the checks and the docs are in the repository; the role, the two environments and their secrets are made by the owner with the steps of [docs/migrations.md](../migrations.md)
- **Tickets:** SAG-267
- **Amended by:** [ADR-070](070-merge-waits-for-migration.md) (SAG-293): a required commit status now keeps a pull request with a migration from being merged before the migration is in production
- **Supersedes:** the "applied by hand" part of [ADR-002](002-data-postgres-neon-drizzle.md). **Builds on:** [ADR-065](065-staging.md) (staging), [ADR-036](036-daily-encrypted-database-copy.md) (backups and `backup_reader`)

## Context

Production migrations were applied from the owner's PowerShell with the direct connection string pasted into the terminal (ADR-002, the `apply-migration` skill). It worked, but it depended on a person, on the right branch, at the right moment with the deploy; nothing recorded who applied what and when; and since ADR-065 every migration must also reach `sagashelf_staging`, which was a second paste of a second string.

## Decision

- **A workflow started by hand, `.github/workflows/migrate.yml`**, with three jobs: **plan** (no secret: checks and lists), **staging** (applies to `sagashelf_staging`), and **production** (waits for the approval, then applies). Production runs only after staging succeeded in the same run.
- **Two GitHub environments, `staging-db` and `production-db`**, each with the secret `MIGRATION_DATABASE_URL` (a direct, not pooled, address) and the deployment branch rule `main` only. `production-db` has the owner as required reviewer, "prevent self-review" off (the owner is the only reviewer and starts the runs) and no administrator bypass. GitHub gives an environment secret to a job only after the reviewers approve.
- **Trust comes from `main`, not from the branch.** A `workflow_dispatch` run executes the YAML of the ref it is started on, so an environment that accepted pull request branches would let a branch rewrite the workflow and read the secret. The workflow is always started on `main` (the plan job refuses anything else and the environments enforce it); to apply a migration before the merge it takes the branch name as an input and copies **only `drizzle/`** from it, at the commit the plan job read, so the migrations are applied before the merge as before without running any code of the branch.
- **The role creates tables with the same owner as the existing ones.** A separate role with its own rights would own the tables it creates: the app could not read them and the default privileges of `backup_reader` would not cover them. So the secret is either a role `migrator` that is a member of the main role with `ALTER ROLE migrator SET role = <main role>` (its own password, the same tables), or, if Neon refuses that grant, the main role itself. Before migrating, the workflow checks that every table of `public` belongs to the role it connects as, and stops otherwise.
- **Checks before any change:** the staging job requires `current_database()` to be `sagashelf_staging` and the production job refuses it, so swapped secrets stop before a statement runs. The plan job refuses a branch that changes, removes or reorders a migration of `main`, or adds one older than the last.
- **The snapshot stays manual.** The production job refuses a pending migration with `DROP`, `DELETE`, `UPDATE`, `TRUNCATE` or `ALTER COLUMN ... TYPE` (comments and the `ON DELETE` / `ON UPDATE` of a foreign key aside) unless the run was started with "snapshot taken" ticked.
- **The database must agree with the files before anything runs.** drizzle-kit compares only the newest `created_at`, so it says nothing when a database has a migration the folder does not know (another branch's, applied to staging and never merged, which would also make it skip an older new one) or when a file changed after it was applied (it is never run again). Each database job reads every row of `drizzle.__drizzle_migrations` and stops on either. The first run may find old drift: the local development database had a draft of `0036` (2026-11-23).
- **Applied migrations are never edited:** `drizzle/applied-sha256.json` holds the SHA-256 of every migration file, and a unit test fails when a file and its line disagree. It catches an edit that forgot its line; a pull request that changes both passes it, and is then stopped by the database check above on the next run (and by the plan job when it is applied before the merge).
- **No run on push to `main`:** migrations are applied before the merge (or right after, by hand from the Actions tab).
- **The hand procedure stays as the fallback** (the `apply-migration` skill), for when GitHub Actions cannot be used.

## Alternatives considered

- **A dedicated `migrator` role with only DDL rights.** The tables it creates would be its own (see above). Rejected.
- **An environment that accepts pull request branches.** The branch would run its own version of the workflow with the secret. Rejected for the `drizzle/`-only copy.
- **A Neon branch made through the Neon API as the snapshot.** It needs a Neon API key as one more secret with power over every branch, for a step that takes the owner a minute in the console. Left for later.
- **Running on push to `main` when `drizzle/**` changes.** Migrations are applied before the merge, so the run would almost always find nothing; and an unattended run on production is what the approval is for.
- **Moving the deploy into the same workflow (migrate, then `wrangler deploy`).** It would enforce the order by the pipeline, but needs a Cloudflare API token with Workers rights and replaces the required check `Workers Builds: sagashelf`. Left out of SAG-267 (its phase 2).

## Consequences

- No person types a connection string for a normal migration, the run records who approved what and when, and staging always receives a migration before production.
- The order with the deploy is still a rule written in the pull request, not enforced.
- Two more secrets with the power to change the database live in GitHub. They are environment secrets (no other workflow can read them) and the production one needs the owner's approval for each use.
- On the Free plan, required reviewers and environment secrets exist only while the repository is public. If it turns private they are ignored, so the secrets must be deleted before.
- The destructive-word check errs on the side of asking: replacing a `CHECK` constraint (`DROP CONSTRAINT`, then `ADD CONSTRAINT`) also asks for the snapshot.
- Neon refused option A (below), so each secret is the main role's address (`neondb_owner`), and rotating it means rotating the Worker's `DATABASE_URL` too (when the Worker uses the main role).

## Open questions

None. Whether Neon lets the main role grant its membership to `migrator` was open: Neon refused it on the branch `staging` on 2026-11-23 (`permission denied to grant role "neondb_owner"`), as plain Postgres 18 does without the `ADMIN` option. Both environments use option B, the main role's direct address.

## References

- GitHub, "Deployments and environments", <https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments>, and "Managing environments for deployment", read 2026-11-23: "If you are on a GitHub Free, GitHub Pro, or GitHub Team plan, required reviewers are only available for public repositories."; "If the environment requires approval, a job cannot access environment secrets until one of the required reviewers approves it."; "The deployment branch or tag rule is matched against the `GITHUB_REF` of the workflow run."; with "Prevent self-review" on, "users who initiate a deployment cannot approve the deployment job".
- Neon, "Manage roles" and "Manage database access", <https://neon.com/docs/manage/roles> (updated 2026-11-19, read 2026-11-23): "In Neon, roles belong to a branch"; "When you create a child branch, roles in the parent branch are duplicated in the child branch."; roles created with SQL "are not granted membership in the neon_superuser role".
- drizzle-orm 0.45, `pg-core/dialect.js`, `migrate()` (read 2026-11-23): it reads the newest `created_at` of `drizzle.__drizzle_migrations` and runs every later migration of the journal in one transaction.
