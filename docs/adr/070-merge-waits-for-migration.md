# ADR-070: A pull request with a migration cannot be merged before the migration is in production

- **Status:** Accepted
- **Date:** 2026-11-27
- **Implementation:** Partial (SAG-293): the status, the two workflow steps and the docs are in the repository; the owner adds the status to the ruleset of `main` after the merge
- **Tickets:** SAG-293, SAG-296
- **Amends:** [ADR-066](066-migration-workflow.md) (its consequence "the order with the deploy is still a rule written in the pull request, not enforced", and its phase 2, set aside)

## Context

Workers Builds deploys `main` as soon as a pull request is merged. Under ADR-066 the order "migration before the merge" was a rule written in `docs/migrations.md` and in the pull request, and nothing checked it. On 2026-11-27 the pull request of SAG-275 was merged before its two migrations were applied: the new code was deployed at once, and the library, profile and entry pages failed in production for a few minutes, until the workflow Database migrations ran. No data was lost. ADR-066 had left phase 2 (the deploy waits for the migration) "only if a deploy reaches production before its migration".

## Decision

- **A commit status, `Migrations applied to production`, required by the ruleset of `main`.** The workflow **Migration gate** (`.github/workflows/migration-gate.yml`) sets it on the head commit of every pull request. It is green when the pull request changes nothing under `drizzle/`, and pending when it changes anything there.
- **The workflow Database migrations turns it green.** Its production job ends with a step that marks the commit whose `drizzle/` it applied, the one named by `pr_branch`. Only that job and the gate job get `statuses: write`; neither needs another secret, and nothing of the pull request touches the database.
- **A green status is never turned back to pending by the CI.** The workflow can mark a commit before its CI runs again. A push after the migration makes a new commit, which starts pending: run the workflow again with the same `pr_branch`. It applies nothing (drizzle-kit skips what is applied) and marks the new commit.
- **No exceptions (owner, 2026-11-27).** Every pull request that touches `drizzle/` waits, including a migration the code could live without and a pull request that only adds a migration. `docs/migrations.md` no longer allows applying one after the merge.
- **The gate runs on `pull_request_target`, with `main` checked out.** A `pull_request` run started by Dependabot gets a read-only token by default, and one from a fork always does; `pull_request_target` has neither limit and runs `main`'s version of the script, so a branch cannot change what sets its own status. It reads the pull request only through the API (its list of files) and never checks out or runs its code, which is what makes this trigger safe with a token that can write.
- The logic is a pure function with unit tests (`server/migrations/migration-gate.ts`) and a small script that talks to GitHub (`scripts/migration-gate.ts`).

## Alternatives considered

- **Phase 2 of ADR-066: the deploy runs in GitHub Actions after the migration.** It enforces the order by the pipeline, but needs a Cloudflare API token with Workers rights as a secret and replaces the required check `Workers Builds`. More moving parts and a new powerful secret for the same protection. Rejected for now.
- **A check that fails and must be run again after the migration.** A required check computed when the pull request is pushed would stay red until someone reran it. The status written by the workflow itself needs no rerun.
- **Only a warning** (a comment or a check that does not block). It would not have stopped the merge of SAG-275. Rejected.
- **Running the gate as a job of `ci.yml` on `pull_request`.** Simpler, but every Dependabot pull request would depend on `permissions:` raising its read-only token, a fork's pull request could never set the status, and a branch could edit the script that marks it green. Rejected after the review of SAG-293.

## Consequences

- A pull request with a migration cannot be merged, and so cannot be deployed, before its `drizzle/` is in production. The merge button says why: the status is pending with the text "Run Database migrations with pr_branch=<branch>".
- Any push after the migration, including "Update branch", needs one more run of the workflow (a minute and one approval).
- The hand procedure (the `apply-migration` skill) does not set the status. After applying by hand, run the workflow with the branch to mark it; if GitHub Actions cannot be used at all, the owner bypasses the ruleset for that merge, knowingly.
- Anybody with write access can set a status by hand, the owner included. When adding the rule, the owner may pick **GitHub Actions** as its expected source, so a status set any other way does not count (both workflow steps use the `GITHUB_TOKEN`, which is the GitHub Actions app).
- A change to the gate itself (the workflow or `scripts/migration-gate.ts`) runs only once it is on `main`; its pull request is checked by the unit tests alone.
- Pull requests already open when the rule is added have no status on their head commit: re-run their **Migration gate** run (or push to them) once.
- It does not stop a deploy that does not come from a merge (a rollback or a manual deploy of an old version from the Cloudflare dashboard).

## Amendment (SAG-296, 2026-11-28): an Actions policy keeps `pull_request_target`

GitHub blocks `pull_request_target` by default in public repositories from 2026-12-02, unless an event policy of the repository allows it. The security log recorded `workflows.actions_policy_violation` (evaluate mode, allowed) for the gate's run on pull request #298. Without the gate, no pull request gets `Migrations applied to production`, which the ruleset requires of every pull request, so nothing could be merged.

- **Decision:** a repository policy (**Settings**, **Actions**, **Policies**), named "Allow pull_request_target for the Migration gate", **Active**, targets only the path `.github/workflows/migration-gate.yml` and restricts its events to `pull_request_target`. It restricts no actor (Dependabot's pull requests need the gate too) and does not require a lockfile. Created by the owner on 2026-11-28 ([edge setup](../edge-setup.md), section 19).
- **Why this is safe:** the gate still never checks out or runs the code of the pull request (the decision above). The policy allows the event for that one file only; any other workflow that used it would be blocked.
- **Alternatives:** `pull_request` with `statuses: write` (the branch would carry its own copy of the gate and could change what marks it green, rejected above); `pull_request` plus a `workflow_run` workflow from `main` that sets the status (GitHub's general advice; the docs do not say whether `workflow_run` is restricted, it needs a merge before 2026-12-02, and GitHub Actions was unavailable on this account that day). Kept as the way out if the policy stops fitting.
- **Consequence:** a setting that lives in GitHub, not in the repository. Renaming the gate's file needs the policy's path changed when it is merged, or the gate stops running.

## References

- GitHub REST API, "Commit statuses", <https://docs.github.com/en/rest/commits/statuses>, read 2026-11-27: `state` "Can be one of: `error`, `failure`, `pending`, `success`"; "Statuses are returned in reverse chronological order. The first status in the list will be the latest one."; "Users with push access in a repository can create commit statuses for a given SHA."; "there is a limit of 1000 statuses per sha and context within a repository". The description is only "A short description of the status", with no stated limit (the script cuts it at 140 characters to be safe).
- GitHub, "Troubleshooting Dependabot on GitHub Actions", <https://docs.github.com/en/code-security/dependabot/troubleshooting-dependabot/troubleshooting-dependabot-on-github-actions>, read 2026-11-27: "By default, GitHub Actions workflows triggered by Dependabot get a `GITHUB_TOKEN` with read-only permissions."; "You can use the `permissions` key in your workflow to increase the access for the token"; and a two-step process "that includes `pull_request_target` which does not have these limitations".
- GitHub, "Events that trigger workflows", `pull_request_target`, <https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows>, read 2026-11-27: "This event runs in the context of the default branch of the base repository, rather than in the context of the merge commit"; `GITHUB_SHA` is the "Last commit on default branch"; "Avoid using this event if you need to build or run code from the pull request."
- GitHub, "Available rules for rulesets", "Require status checks to pass before merging", <https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets>, read 2026-11-27: "Required status checks can be checks or statuses."; "Any person or integration with write permissions to a repository can set the state of any status check in the repository"; a rule can name "an app as the expected source of status updates", and then "If the status is set by any other person or integration, merging won't be allowed."
- GitHub, "Securely using pull_request_target", <https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target>, read 2026-11-28: the default policy "blocks the `pull_request_target` event in public repositories"; it "Does not apply to private or internal repositories" and "Does not replace an applicable event policy that you have already configured"; "On December 2, 2026, GitHub will enforce the default policy for affected repositories that were using the default `pull_request_target` policy before general availability"; "Only allow `pull_request_target` when it is necessary."
- GitHub, "Controlling workflow execution", <https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution>, read 2026-11-28: a repository's policies are under **Settings**, **Actions**, **Policies**; "Event rules control which events are permitted"; "GitHub features are exempt from these restrictions for the built-in processes that they run on GitHub Actions".
