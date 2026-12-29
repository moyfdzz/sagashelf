---
description: Write the state of the day into CLAUDE.local.md so the next session can start with "continúa"
---

Rewrite `CLAUDE.local.md` (ignored by git) with the state of the project right now, so a new session can start from it. Keep the whole file **under 40 lines**: it is loaded in every session.

1. Look first: `git status --short`, `git branch --show-current`, `git log --oneline -5`, `gh pr list`, and the ticket that is In Progress (`gh project item-list 1 --owner moyfdzz --limit 500 --format json`, the items whose status is In Progress; the issues are in `moyfdzz/sagashelf-tickets`).
2. Write these sections, in English, short:
   - **Where we are:** branch, last commit on `main`, open PRs, the ticket In Progress and its status, the last migration applied in production.
   - **Doing now:** the step we were in, and what the owner was last told or asked to do. If the owner has to do something by hand, say which step and what they had not answered yet.
   - **Next:** the next 1 to 3 things, in order, with the ticket numbers.
   - **Waiting for the owner:** decisions, as ticket numbers or one line each. Things to try in production do **not** go here: check that the ticket of every feature merged in the session says what is still to try or what was seen, and write there what is missing (a new ticket only for a failure or a check that needs the owner's hands).
   - **Watch out:** only things that are true today and not in `docs/agent-notes.md` (a flaky check, an issue that was left open or closed by mistake, something unverified).
3. Leave out whatever is in `docs/agent-notes.md`, in `CLAUDE.md` or in the tickets. Point to a ticket instead of copying it.
4. **Never write a secret**: no connection string, key, token, passphrase, webhook address or email. Names only.
5. If this session taught a lesson that will still be true in a month, it belongs in `docs/agent-notes.md` or the rule of its area in `.claude/rules/`, not here: tell me, and propose the line (a change to that file goes in a PR with a ticket). Until that PR is opened, keep it in `CLAUDE.local.md` as one line marked "pending for the next PR".
6. If the file `GUIA-DEL-PROYECTO.local.md` exists (the owner's study guide, in Spanish, ignored by git), update the sections this session changed: a new decision or ADR, the architecture, the stack, a new piece of technical debt, or the numbers of section 2 (count them, do not guess). Change the date at the top. Skip it when nothing of that changed, and say which sections you touched.
7. Tell me, in Spanish and in two or three lines, what the next session will find, and remind me that I can start it with "continúa".
