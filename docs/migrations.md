# Migrations: the workflow with approval

The migrations of `drizzle/` reach the staging and production databases through the GitHub Actions workflow **Database migrations** (`.github/workflows/migrate.yml`, [ADR-066](adr/066-migration-workflow.md), SAG-267). It applies them to staging first, then waits for the owner's approval in GitHub, and only then applies them to production. Nobody types a connection string for a normal migration. The hand procedure of the `apply-migration` skill stays as the fallback.

Never paste a connection string into the repository, an issue, a pull request or a chat.

## Applying a migration (each time)

Every migration is applied **before the merge**, with the pull request open, even one the code could live without ([ADR-070](adr/070-merge-waits-for-migration.md)): Workers Builds deploys `main` as soon as it is merged. This is enforced. The workflow **Migration gate** of a pull request that changes anything under `drizzle/` leaves the commit status **Migrations applied to production** pending, the ruleset of `main` requires it, and the last step of **Apply to production** turns it green on the commit it applied. A push after the migration (including **Update branch**) makes a new commit that starts pending: run the workflow again with the same `pr_branch`. It applies nothing and only marks the new commit.

1. If the migration changes or deletes data (the plan below marks it "changes or deletes data"), take a Neon snapshot of production first ([backups](backups.md)). The check is on purpose cautious: replacing a `CHECK` constraint (`DROP CONSTRAINT` then `ADD CONSTRAINT`) also asks for it, and a snapshot takes a minute.
2. GitHub, the repository, **Actions**, **Database migrations**, **Run workflow**:
   - **Use workflow from:** `main` (always; any other branch is refused).
   - **pr_branch:** the branch of the pull request (for example `feat/SAG-12-saga-page`). Only that marks its commit so it can be merged. Empty applies the migrations of `main`: only to recover, for example when a merge went through the ruleset's bypass.
   - **snapshot_taken:** tick it only if you took the snapshot of step 1.
3. Open the run. The job **Plan (no database)** lists the new migrations with their SQL in its summary. It fails if a migration that is already on `main` was edited.
4. **Apply to staging** runs by itself. Its summary says the database (`sagashelf_staging`), the role, the newest applied migration and the SQL it is about to run. If it fails, production is not touched.
5. **Apply to production** waits: **Review deployments**, tick `production-db`, read the summaries, **Approve and deploy**. When it ends, its summary says `Newest applied migration now: <tag>`. That tag is the new "last applied migration" of the handoff. With `pr_branch` set, its last step marks the pull request commit, and the pull request can be merged.

The workflow takes from the pull request branch **only the folder `drizzle/`**, at the commit the plan read: a later push to the branch does not change what an approved run applies, and the code that holds the secret is always `main`'s.

`drizzle/applied-sha256.json` holds the SHA-256 of every migration file, and a unit test (`server/migrations/migration-files.test.ts`, part of `npm run check`) fails if a file and its line disagree. A new migration adds its line in the pull request that adds the file (the failing test prints the line). The line of a migration that is on `main` never changes. The test only catches an edit that forgot the line; what really stops an edited migration is the workflow: before migrating, each database job compares the SHA-256 that drizzle-kit stored for every applied migration with the file, and stops on a difference.

## When a step fails

| Message                                                                           | What it means and what to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Start this workflow on main`                                                     | Run it again with **Use workflow from: main** and the branch in `pr_branch`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `couldn't find remote ref refs/heads/<branch>`                                    | The branch in `pr_branch` was deleted when its PR was merged. Nothing was changed. Run it again with `pr_branch` empty: the migration is on `main` now.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `A migration of main changed`                                                     | The branch edited a migration that is on `main`. Undo that edit and write a new migration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `DATABASE_URL is empty`                                                           | The environment has no secret `MIGRATION_DATABASE_URL` (setup, step 3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `Could not connect to the database`                                               | The secret is wrong, the password was reset, or the string is the pooled one. Make a new direct string (setup, step 1) and replace the secret.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `This secret opens X, not sagashelf_staging` / `which this job must never change` | The secrets of the two environments are swapped or point at the wrong database. Nothing was changed. Fix the secrets.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `N tables of public belong to another role`                                       | The role of the secret would create tables the app and the backup cannot read. Nothing was changed. Use the main role or set up `migrator` again (setup, step 1).                                                                                                                                                                                                                                                                                                                                                                                                          |
| `... changes or deletes data: take a Neon snapshot`                               | Take the snapshot, then run again with **snapshot_taken** ticked. Staging already has the migration; running again is safe (drizzle-kit skips what is applied).                                                                                                                                                                                                                                                                                                                                                                                                            |
| `The migrations this database already has do not match drizzle/`                  | Nothing was changed. Either a migration of another branch was applied here and never merged (`another branch's migration`), or a file changed after this database applied it (`changed after it was applied here`). drizzle-kit itself would say nothing and the schemas would drift apart. Tell the agent which line it printed. For an old migration found on the first run (a draft applied before the file was final), the agent compares the schema with the file and, if they agree, gives you an `UPDATE` of that row's `hash` inside `begin; ... rollback;` first. |
| The migration itself fails                                                        | drizzle-kit runs all the pending migrations in one transaction, so a failure leaves none of them applied. Read the error in the log, fix the migration in the pull request and run again.                                                                                                                                                                                                                                                                                                                                                                                  |

## One-time setup (the owner, about 20 minutes)

Do it for **staging first**, try a run, and only then production.

### 1. The role of the secret (Neon)

The workflow must create tables with **the same owner as the existing ones** (the main role of the project): a table owned by another role could not be read by the app or by `backup_reader`, whose default privileges cover only tables of the main role ([backups](backups.md)). The workflow checks this before every migration and stops if it is not so.

Roles belong to a Neon branch: do this once on the branch `staging` and once on the production branch.

**Option A, tried first: a role `migrator` with its own password that acts as the main role.** Its password can be reset without touching the Worker. In the **SQL Editor**, branch `staging` (any database), replace `<main role>` with the name of the main role (the user of the address that **Connect** shows) and run:

```sql
CREATE ROLE migrator WITH LOGIN PASSWORD '<a new long password>';
GRANT "<main role>" TO migrator;
ALTER ROLE migrator SET role = '<main role>';
```

- If `GRANT` answers **`permission denied to grant role`**, Neon does not let the main role share itself (plain Postgres 18 refuses it too, tried on 2026-11-23). Run `DROP ROLE migrator;` and use **option B**. **Neon refused it on 2026-11-23** (`permission denied to grant role "neondb_owner"`), so both environments use option B today.
- If all three worked, make the address by hand like the one of `backup_reader` ([backups](backups.md), step 2): **Connect**, database `sagashelf_staging` (production: the default database), **Connection pooling off**, and replace only `<main role>:<main password>` between `//` and `@` with `migrator:<the new password>`. Keep it in your password manager.

**Option B: the main role's own direct address.** **Connect**, the right database, **Connection pooling off** (no `-pooler` in the host), copy. Resetting this password later also breaks every place that uses it (the Worker, if its `DATABASE_URL` uses the main role): rotate both together ([secrets](secrets.md)).

### 2. The two environments (GitHub)

Repository, **Settings**, **Environments**, **New environment**:

- **`staging-db`:** Deployment branches and tags, **Selected branches and tags**, add `main`. No reviewers.
- **`production-db`:** **Required reviewers**: you. **Prevent self-review: off** (you are the only reviewer and the one who starts the run; on, nobody could approve). **Allow administrators to bypass configured protection rules: off.** Deployment branches and tags, **Selected branches and tags**, add `main`.

On the Free plan these exist only while the repository is public ([GitHub docs](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments), read 2026-11-23). If the repository turns private, the reviewers and the environment secrets are ignored: delete the secrets before.

### 3. The secrets (GitHub)

In each environment, **Environment secrets**, **Add secret**, name `MIGRATION_DATABASE_URL`, value the **direct** address of step 1 for that branch (`staging-db`: the one of `sagashelf_staging`; `production-db`: production's). They are environment secrets, never repository secrets: no other workflow can read them, and the production one is given to the job only after the approval.

### 4. The first run

Run the workflow from `main` with nothing in `pr_branch`. Both summaries must say role = the main role, `Migrations to apply now: None`, and the newest applied migration of the handoff. Then the setup is done.

### 5. The required status (GitHub, once, after SAG-293 is merged)

**Settings**, **Rules**, **Rulesets**, the ruleset of `main`, **Require status checks to pass**, **Add checks**: `Migrations applied to production`, with **GitHub Actions** as its source (a status set any other way then does not count). Before saving, check that a pull request opened after the merge shows the status (green without migrations). Pull requests already open have none: re-run their **Migration gate** run once, or push to them. Until this rule exists, the status only informs.

### 6. The Actions policy (GitHub, once, before 2026-12-02)

From 2026-12-02 GitHub blocks `pull_request_target` in public repositories unless a policy allows it, and the gate runs on it (ADR-070, amendment of SAG-296). **Settings**, **Actions**, **Policies**, **New policy**: name "Allow pull_request_target for the Migration gate", **Enforcement status** Active, **Target workflows**: **Add target**, **Include by pattern**, `.github/workflows/migration-gate.yml` (and nothing else included, not "All workflows"), **Restrict events** on with only `pull_request_target` allowed, **Restrict actors** and **Require lockfile** off. Renaming the gate's file means changing this pattern too.

## The fallback by hand

If GitHub Actions is down or the workflow cannot be used, the `apply-migration` skill has the one-line PowerShell command. Use the direct address of the main role (or `migrator`) in your own terminal only.

Because the address is not a local one, `npm run db:migrate` stops first (SAG-204): it shows the host, the database and the migrations it is about to apply, and asks you to **type the name of that database** (for staging, `sagashelf_staging`). Any other answer, or a terminal that cannot ask, changes nothing. It also stops, changing nothing, when the migrations the database already has do not match `drizzle/` (see that message under [When a step fails](#when-a-step-fails)). Read the host and the list before you type: the name says which database, not which Neon branch.

## Rotating

Reset the password of the role in Neon (on that branch), make the new direct address, and replace `MIGRATION_DATABASE_URL` in that environment. With option B, also replace the Worker's `DATABASE_URL` right after ([secrets](secrets.md)).
