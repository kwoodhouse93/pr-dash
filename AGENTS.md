# Agent notes

When you change files in this repository, commit the change and push it to `main` before you finish. Do not wait to be asked.

- Commit on `main` and push to `origin/main`.
- Stage only the files for the change. Leave unrelated edits alone.
- Do not commit secrets (`.env`, credentials, tokens).
- Do not force-push `main`, skip hooks, or change git config.
- Skip the commit when there is nothing to commit, or when the user said not to commit or push.

## Release notes

`docs/releases/README.md` is what changed in the dashboard, newest first, one section for each day that changed something. When a change you push is one a person using the dashboard would see or do differently, add a note to it in the same commit. Decide this yourself; do not ask.

- Put the note under today's heading at the top, such as `## 30 November 2026`. Add the heading if today has none.
- A note is a `###` heading that names the thing, then one to three sentences on what it is and where to find it. Plain words, present tense, nothing about how it was built.
- Add a picture when the change can be seen: `npm run capture -- docs/releases/media/2026-11-30/agents-page.png --page agents`. The top of `scripts/capture.ts` has the options. Use `--only` to crop to the part that changed. Record a `.gif` only for something that moves, and keep it to a few seconds.
- Pictures come from the demo only, never from the real dashboard, which shows private work. If the demo has nothing that shows the change, add it to `src/demo`.
- A small fix someone would notice is one line in a list under `### Also`, the last heading of the day.
- Refactors, tests, tooling and fixes nobody would notice get no note.
