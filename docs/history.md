# History

PR Dash writes down what ran, where and for how long, once a minute for as long as it is running, whether or not a page is open. It is kept on the machine PR Dash runs on, in `history.sqlite` beside the dashboard's own database, and nowhere else. A station keeps nothing. Minutes when this machine slept or PR Dash was closed are missing, and nothing fills them in.

The file can be deleted while PR Dash is closed. That loses the past and nothing else. The code is `src/server/history.ts` (the file) and `src/server/history-recorder.ts` (what goes in it).

The sessions and machines are shown under **History** on the Agents page: a column for each of the last 30 days, and the timeline of the day picked (`src/web/history.tsx`). `/api/history` gives the days and `/api/history/:day` one of them. Today and yesterday are added up as they are read, so they are never behind. Nothing shows the totals from before those 30 days yet. An open session draws its last two hours from it, and the **Now** side says how long the session has been working or waiting: `/api/agents/threads?shown=1` gives the last 24 hours as `recent`.

| Table | One row for | Kept for |
|---|---|---|
| `session_minutes` | Each minute of a session on a machine: working, waiting for you or idle, with its worktree's memory and CPU where known | 30 days |
| `machine_minutes` | Each minute of a machine shown in the popover: average and highest CPU, highest memory, fullest disk | 30 days |
| `sessions` | Each session: title, provider, machine, pull request, when it was seen, its minutes of each kind and the tokens it used | A year |
| `session_days` | Each day, machine, provider and repository: sessions and their minutes | For ever |
| `machine_days` | Each day and machine: minutes heard from, CPU and memory | For ever |
| `usage_hours` | The tokens used in each hour, by machine, session, model, tool, repository and way of paying | A year |
| `jobs` | Each build, test run or other heavy command an agent waited for: when, how long, what kind, its session and repository | A year |
| `plan_hours` | What each plan allowed when its program last heard in that hour: how much of each window was used, and what was billed on top | A year |
| `github_windows` | Each hour of GitHub's GraphQL allowance: when it ended, its limit and the points everything had spent when PR Dash last asked | 30 days |
| `github_spend` | The points PR Dash spent in each of those hours, by query | 30 days |

With five sessions going around the clock on three machines it comes to about 20 MB. No prompt or reply is kept, except that a session started with your own prompt is titled by its first line, as it is on the Agents page.

- A session is known by its provider, environment and id there, so one that PR Dash started and T3 Code also lists is one row.
- Cloud agents have no minutes. They count on the day they started, for as long as their provider says they took, so a gap here loses nothing.
- `reported_cost_usd` is only ever what a provider says a session cost, which today is Inspect. It is never worked out from tokens: usage at API prices is not what a subscription bills.
- `tokens` is what a session had used when it was last seen, by model, for Claude Code, Codex and the T3 Code threads that run them. It is for the whole session and not for a day of it. No price is put on it. The Usage page values `usage_hours` at API prices as it is read, and says so; nothing keeps that figure.
- `usage_hours` comes from each machine's transcripts (`src/server/usage-poll.ts`), asked for once a minute from the last hour it told of. A machine that was away, or PR Dash being closed, loses nothing: transcripts go back about 30 days. What a machine says of a session's hour replaces what it said before. Cloud agents are not in it. Do not add it to `sessions.tokens`, which counts the same tokens another way. [Usage](machines.md#usage) says how the way of paying is known.
- `jobs` comes with `usage_hours`, from the same transcripts. The first time a machine tells of any, PR Dash asks it for all it has. [Jobs](machines.md#jobs) says what counts as one.
- Days are the local ones. The last four are added up again every hour, since a cloud session is listed for three days after it ends.
- An agent sharing a worktree with another has no memory or CPU of its own.
