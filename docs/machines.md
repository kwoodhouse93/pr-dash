# Machines

PR Dash can watch the machines your agents run on: a devbox, a teammate's box, the laptop PR Dash itself runs on. For each machine it shows live CPU, memory and disk, and starts and stops the machines that support it.

Each machine runs a **station**: a small program that measures the machine every second and serves the readings over HTTP. A machine says what else it supports in a **manifest**, which its station serves. This file is the contract between PR Dash and whatever sets a machine up, such as [joinodin/devbox](https://github.com/joinodin/devbox).

The code is `src/shared/machines.ts` (format and rules) and `src/station` (the station).

## The station

- One file, `station.mjs`, built from `src/station` with no npm dependencies. It needs Node 22 or later. CI attaches it to the repository's rolling `payload` release, next to the desktop app's payload.
- It listens on port **7311**. On a devbox, serve it to the tailnet with `tailscale serve`; nothing outside the tailnet should reach it.
- It answers only the person who owns the machine on the tailnet, and anyone in `STATION_ALLOW`. See [Who may read it](#who-may-read-it).
- It runs as an ordinary user. On Linux it reads `/proc`, `/sys/fs/cgroup` and `statfs`, and needs no root.
- On the laptop, PR Dash's own server runs the station's sampler inside itself, so nothing extra is installed.

A reading is a `Sample` in `src/shared/machines.ts`. Memory in use leaves out page cache, which the kernel hands back when asked: on Linux it is `MemTotal` less `MemAvailable`, and the agents' share is their cgroup's `memory.current` less its `file` and `slab_reclaimable` from `memory.stat`. On a devbox most of what the agents' cgroup holds is cache from reading repositories, so `memory.current` alone would put them near their limit when idle. A disk's total leaves out the blocks kept back for root, as `df` does. On a Mac, used memory is active, wired and compressed pages, as Activity Monitor counts it, and `/` counts the whole disk, since the system volume shares it with your files.

Worktrees come from walking `/proc`: each process counts towards the git worktree its working directory is inside, with its branch read from `HEAD`. Processes in a Docker cgroup count towards one `docker` group. Another user's processes cannot be read without root and are left out, as are groups using less than 50 MB and 1% of the CPU. `cpu` is a share of the whole machine, as in a reading.

On a Mac the same comes from `ps` and `lsof`. Processes working in `~/Library` are left out, since macOS may ask the user before letting PR Dash look in another app's folder. There is no `docker` group, because Docker's containers run inside a virtual machine there.

Claude Code sessions come from `claude agents --json`, run as the station's own user, so sessions of another user are not seen. Each run costs about 0.2 s of CPU and 115 MB, so the station looks at the session files in `~/.claude/sessions` every 5 seconds and runs `claude` only when one has changed, or 30 seconds have passed. With no session open it is not run at all. The files are undocumented, so all that is read from them is whether T3 Code started a session. A session is reported with its name, status, worktree and branch, never its prompts or replies. PR Dash leaves out one that it already lists as a T3 Code thread or an Orca agent.

Codex sessions come from the server that every Codex terminal of a user shares, asked every 5 seconds over its socket, `~/.codex/app-server-control/app-server-control.sock`, with the app-server protocol's `thread/loaded/list` and `thread/list`. That takes a few milliseconds and starts nothing. The station only lists: it never joins a session, so it is never sent an approval to answer. The server keeps a session as idle for about a minute after its terminal closes, so an idle one counts only while a Codex terminal is open in its folder. One at work or waiting counts either way, since it carries on without its terminal. Not seen are the desktop app's sessions, `codex exec`, and a Codex started with `--no-daemon`, none of which use that server.

Each Claude Code and Codex session is reported with the tokens it has used, by model. These are added up from the transcript the program keeps, `~/.claude/projects/*/<session>.jsonl` with its `subagents` folder, or `~/.codex/sessions/<day>/rollout-*-<session>.jsonl`. Only the counts and the model's name are taken from it. Each file is read on from where the last read stopped, so 190 MB of them takes about 0.7 s once and then about 17 ms each time. The files are undocumented, so a session whose file is not found or has another shape is reported without tokens. `input` leaves out what was read from the cache or written to it. A session that was forked counts what it carried over too. T3 Code counts no tokens itself: PR Dash gives a thread what the programs in its worktree have used, and nothing when two threads share the worktree or the thread works in the project's own folder. The program closes while a thread is between turns, so a thread that has not worked since PR Dash started has no count until its next turn.

### Usage

`/usage` reads the same transcripts, but those of every session written to in the last 35 days, open or not. Nothing is read until it is asked for. The first read of 2 GB takes about 5 seconds at half a core, and each one after under 0.1 s. Each row is one hour, session, model, repository, tool and way of paying.

- `tool` is what ran the session, as its program names it: `claude:t3-code`, `claude:cli`, `codex:codex-tui`.
- `payer` is `program/credential/account`, such as `claude/login/1a2b3c4d`. The account is a short hash of its id. Claude Code writes down how a request is signed in as it goes, so a session that changes part way counts under both. Codex says which plan it is on after each reply. **A part that was not written down is empty**, as in `claude//1a2b3c4d`: Claude Code has recorded it only since December 2026. PR Dash never guesses one.
- Subagents are paid for as their session is, since their own transcripts do not say. What a forked session copied from another is left out.
- `limits` is what each program last heard of its plan: Claude Code's from `~/.claude.json`, and Codex's from its transcripts. It is only as fresh as that, so each has its `readAt`.
- `caches` has a line for each Claude Code session whose conversation is still in Claude's cache, open or closed: when it was last used, when it goes, and how many tokens it holds. It lasts an hour or five minutes from the last reply, whichever the transcript says it was written for. Codex does not say how long its own lasts, so its sessions have none.

Only counts, times, how it was signed in, and the names of models, tools and repositories are taken, never what was said.

### Jobs

`/usage` also has `jobs`: the heavy commands agents ran, which are what fills a machine. Each is a build, test run, lint, typecheck or install that took 3 seconds or more, with when it began, how long the agent waited for it, its session and its repository. `src/station/jobs.ts` has the list of what counts. Only the kind of work leaves the machine, such as `Go tests`, never the command.

- Claude Code runs the commands of one reply one after another, so each is counted from when the one before it ended.
- One sent to the background lasts until Claude Code says it has ended. One that never ended is left out.
- Commits and pushes are left out: they take the same time however busy the machine is.
- A command that also sleeps, watches or starts a server is left out, since it takes as long as it was told to.
- Time spent waiting for you to allow a command counts too, because the transcript does not tell the two apart.
- Codex says how long each command took, so its jobs are as it gives them.
- What you run yourself in a terminal is not seen.

Settings, as environment variables:

| Variable | Default | |
|---|---|---|
| `PORT` | `7311` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on. `tailscale serve` reaches it there |
| `STATION_MANIFEST` | none | Path of the manifest file to serve |
| `STATION_DISKS` | `/` | Comma-separated mount points to measure, such as `/,/data` |
| `STATION_AGENTS_CGROUP` | `agents.slice` | The cgroup holding the agents, under `/sys/fs/cgroup`, if any |
| `STATION_ALLOW` | none | Comma-separated Tailscale logins, such as `ada@example.com`, that may read it besides the owner |
| `TAILSCALE_BIN` | `tailscale` | The Tailscale command, which is asked who owns the machine |

### Who may read it

Every route needs the caller's Tailscale login, which `tailscale serve` puts on each request as `Tailscale-User-Login` after taking off any the caller sent. The station compares it with the machine's owner, as `tailscale status` gives it, and with `STATION_ALLOW`. Anyone else gets 403. While the owner cannot be found out, a caller who is not in `STATION_ALLOW` gets 503.

- A machine with a Tailscale tag has no owner, so it needs `STATION_ALLOW`.
- A tagged device sends no login, so PR Dash cannot read a station from one.
- The station has to be reached through `tailscale serve`. A request from another address is refused, whatever `HOST` is, because its login could be made up.
- This does not guard against programs on the machine itself, which can write the header themselves. To look at a station from its own machine: `curl -H 'Tailscale-User-Login: <login>' http://127.0.0.1:7311/samples`.

Routes:

| Route | |
|---|---|
| `GET /manifest` | The manifest file as it is. 404 when there is none |
| `GET /samples?since=<ms>` | `{ "samples": [...] }`: readings newer than `since`, oldest first, from the last 15 minutes. Without `since`, all of them |
| `GET /worktrees` | `{ "worktrees": [...] }`: memory and CPU by git worktree, and Docker's containers as one, measured every 5 seconds |
| `GET /sessions` | `{ "sessions": [...] }`: the Claude Code and Codex sessions open on the machine, each with its `harness`, `claude` or `codex`, and its `tokens` where they are known |
| `GET /usage?since=<ms>` | `{ "rows": [...], "limits": [...], "caches": [...], "jobs": [...] }`: the tokens used in each hour from `since`, what each plan signed in to here allows, what Claude still has ready for each session, and the heavy commands that ended after `since`. See [Usage](#usage) and [Jobs](#jobs) |
| `GET /stream` | Server-sent events: one `sample` event a second, each a JSON reading, and one `worktrees` event every 5 seconds, and one `sessions` event when those sessions change, each starting with the latest |

Any other route is 404. A station sends no CORS headers and refuses any request carrying an `Origin` header with 403: only PR Dash's server reads it, and refusing browsers stops a website open on a tailnet device from reading the wake URL. `/stream` takes at most 8 readers at once and answers 503 beyond that.

## The manifest

A JSON file. Everything but `format` and `name` is optional. Each section a machine includes switches on what it describes, and a section PR Dash cannot read is ignored, so the rest still works. Unknown sections are ignored too, so a manifest can carry more than this version reads.

```json
{
  "format": "pr-dash.machine/1",
  "name": "devbox-kieron",
  "kind": "devbox",
  "station": "https://devbox-kieron.tailae7780.ts.net:7311",
  "power": { "wakeUrl": "https://….lambda-url.eu-west-2.on.aws/?token=…" },
  "cost": { "perHour": 0.47, "currency": "USD", "instance": "m7i.2xlarge" },
  "autoStop": { "idleMinutes": 60 },
  "limits": { "agentsSlowedAt": 0.8, "agentsKilledAt": 0.85 },
  "harnesses": { "t3": {}, "orca": {}, "claude": {}, "codex": {} }
}
```

| Field | Meaning |
|---|---|
| `format` | Always `pr-dash.machine/1` for this version |
| `name` | The machine's name, as PR Dash shows it |
| `kind` | A word for what it is, shown as a tag, such as `devbox` |
| `station` | The URL its station answers at, from the tailnet. Without it PR Dash can show nothing about the machine's resources |
| `power.wakeUrl` | A URL that starts and stops it (below) |
| `cost.perHour` | What an hour of running costs, in `currency`. `instance` is shown beside it |
| `autoStop.idleMinutes` | The machine stops itself after this long with nothing to do. Shown, not enforced |
| `limits` | Where the agents' memory limit slows them (`agentsSlowedAt`) and kills them (`agentsKilledAt`), as shares of all memory. On a devbox these are `agents.slice`'s `MemoryHigh` and `MemoryMax` |
| `harnesses` | The agent harnesses installed: any of `t3`, `orca`, `orchestrator`, `claude`, `codex`, each an object (empty for now) |

PR Dash keeps a copy of the manifest, so it can start a machine whose station is down because the machine is stopped. PR Dash reads it again by itself each time the station answers after being away, once an hour while the machine is up, and when a wake URL is refused. A manifest that changes is picked up soonest if the station is restarted with it. **Read again** in Settings fetches it at once.

The wake URL is a secret of sorts: anyone with it can start and stop the machine. The station gives it only to those who [may read it](#who-may-read-it).

### The wake URL

PR Dash appends `&action=start`, `&action=stop` or `&action=status`, and `&format=text`, and reads a one-line answer, as `bin/devbox` in joinodin/devbox does:

| Answer | Meaning |
|---|---|
| 200 | Done. The text names the state where it is asked, such as `The box is running.` |
| 409 on start | Still shutting down: try again shortly |
| 403 | The token is out of date: read the manifest again |

## When a machine needs attention

A machine is **struggling** when any of these hold, and **busy** at the lower line:

| | Busy | Struggling |
|---|---|---|
| CPU, over the last 10 seconds | 80% | 95% |
| Agents' memory, with `limits` | 10 points below `agentsSlowedAt` | `agentsSlowedAt` |
| All memory | 85% | 95% |
| Time stalled on memory (pressure) | 5% | 20% |
| Time stalled on disk (pressure) | 25% | 50% |
| Fullest disk, by space or inodes | 80% | 90% |

Without `limits`, the agents' memory is all memory, judged at 85% and 95%.
