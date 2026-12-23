# Agent notes

When you change files in this repository, open a pull request for the change before you finish. Do not wait to be asked.

- Start a branch from the latest `origin/main`, named `{type}/{oneliner}`, such as `feat/agents-page-filter` or `fix/stale-review-count`.
- Stage only the files for the change. Leave unrelated edits alone.
- Run `npm run lint`, `npm run typecheck` and `npm test` before you push. CI runs the same checks, and `main` requires them to pass.
- Push the branch and open a pull request against `main`. Write a short title and a plain description of what changed and why.
- Do not merge the pull request, push to `main` or approve your own work unless the user asks. A merge to `main` publishes the build the desktop app downloads.
- `main` requires an approving review. Only the project owner, `kwoodhouse93`, may bypass it. When they ask you to merge a pull request, use `gh pr merge <number> --squash --admin` once its required checks pass, without asking again. Check that `gh api user --jq .login` prints `kwoodhouse93` first. For anyone else, wait for an approval.
- When you report that a pull request merged, give the short hash (7 characters) of the commit that landed on `main`, not the branch's last commit. The desktop app shows its build the same way, so the two can be compared. `gh pr view <number> --json mergeCommit --jq '.mergeCommit.oid[:7]'` prints it.
- If CI fails on the pull request, fix it on the same branch.
- Do not commit secrets (`.env`, credentials, tokens).
- Do not force-push `main`, skip hooks, or change git config.
- Skip the pull request when there is nothing to commit, or when the user said not to commit or push.

## Release notes

`docs/releases/README.md` is what changed in the dashboard, newest first, one section for each day that changed something. When a change is one a person using the dashboard would see or do differently, add a note to it in the same pull request. Decide this yourself; do not ask.

- Put the note under today's heading at the top, such as `## 30 November 2026`. Add the heading if today has none.
- A note is a `###` heading that names the thing, then one to three sentences on what it is and where to find it. Plain words, present tense, nothing about how it was built.
- Add a picture when the change can be seen: `npm run capture -- docs/releases/media/2026-11-30/agents-page.png --page agents`. The top of `scripts/capture.ts` has the options. Use `--only` to crop to the part that changed. Record a `.gif` only for something that moves, and keep it to a few seconds.
- Pictures come from the demo only, never from the real dashboard, which shows private work. If the demo has nothing that shows the change, add it to `src/demo`.
- A small fix someone would notice is one line in a list under `### Also`, the last heading of the day.
- Refactors, tests, tooling and fixes nobody would notice get no note.
