/**
 * The Claude Code sessions open on a machine, from `claude agents --json`, the documented way to ask. Each run costs
 * about 0.2 s of CPU and 115 MB, so it is run when Claude Code's own session files change, and now and then in case
 * one was missed. Those files are undocumented, so only two things are taken from them: that something changed, and
 * whether T3 Code started a session, which nothing else says.
 */
import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OpenSession } from '../shared/machines.ts'
import type { SessionSampler } from './sessions.ts'
import { readBranch, worktreeRoot } from './worktrees.ts'

/** How long an answer stands while no session file changes. */
export const CLAUDE_READ_MS = 30_000
const TIMEOUT_MS = 10_000

type Listed = { pid?: unknown; cwd?: unknown; startedAt?: unknown; sessionId?: unknown; name?: unknown; status?: unknown }

/** The sessions in what `claude agents --json` printed. A session with no status, as one in the background may have, is taken to be at work. */
export function parseClaudeSessions(text: string, viaT3: (pid: number) => boolean): OpenSession[] {
  const listed: unknown = JSON.parse(text)
  if (!Array.isArray(listed)) throw new Error('claude agents did not print a list.')
  return (listed as Listed[]).flatMap((item) => {
    if (typeof item?.sessionId !== 'string' || typeof item.pid !== 'number' || typeof item.cwd !== 'string') return []
    const worktree = worktreeRoot(item.cwd)
    return [
      {
        harness: 'claude',
        id: item.sessionId,
        title: typeof item.name === 'string' && item.name ? item.name : path.basename(item.cwd),
        status: item.status === 'waiting' ? 'waiting' : item.status === 'idle' ? 'idle' : 'working',
        worktree,
        branch: worktree ? readBranch(worktree) : null,
        startedAt: typeof item.startedAt === 'number' ? item.startedAt : Date.now(),
        viaT3: viaT3(item.pid),
      } satisfies OpenSession,
    ]
  })
}

/** Where the `claude` command is. A service's PATH often lacks the folder Claude Code installs itself in. */
function findClaude(): string | null {
  const folders = [...(process.env.PATH ?? '').split(path.delimiter), path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
  for (const folder of folders.filter(Boolean)) {
    const file = path.join(folder, 'claude')
    try {
      accessSync(file, constants.X_OK)
      return file
    } catch {
      // Not there; try the next.
    }
  }
  return null
}

/** Null when Claude Code is not installed. */
function listWithCommand(): Promise<string> | null {
  const command = findClaude()
  if (!command) return null
  return new Promise((resolve, reject) => {
    execFile(command, ['agents', '--json'], { cwd: os.homedir(), timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    )
  })
}

/** Each session file and when it last changed, as one line of text. Empty when no session is open. */
function filesIn(dir: string): string {
  try {
    return readdirSync(dir)
      .filter((name) => /^\d+\.json$/.test(name))
      .map((name) => `${name} ${statSync(path.join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0}`)
      .join('\n')
  } catch {
    return ''
  }
}

export function createClaudeSampler(options: { dir?: string; list?: () => Promise<string> | null; now?: () => number } = {}): SessionSampler {
  const dir = options.dir ?? path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'sessions')
  const list = options.list ?? listWithCommand
  const now = options.now ?? Date.now
  let last: { files: string; at: number; sessions: OpenSession[] } | null = null

  function viaT3(pid: number): boolean {
    try {
      return (JSON.parse(readFileSync(path.join(dir, `${pid}.json`), 'utf8')) as { entrypoint?: unknown }).entrypoint === 't3-code'
    } catch {
      return false
    }
  }

  return {
    async sample() {
      const files = filesIn(dir)
      if (!files) {
        last = null
        return []
      }
      if (last && last.files === files && now() - last.at < CLAUDE_READ_MS) return last.sessions
      const at = now()
      // Kept before the answer is in, so a command that fails is not tried again at every sample.
      last = { files, at, sessions: last?.sessions ?? [] }
      const printed = await list()
      last = { files, at, sessions: printed === null ? [] : parseClaudeSessions(printed, viaT3) }
      return last.sessions
    },
  }
}
