/**
 * The Codex sessions open on a machine. A Codex started in a terminal runs its session in one server that all of the
 * user's share, so that server is asked, over its socket, with the app-server protocol's own listing. It is only read
 * from: nothing here joins a session, so Codex never sends it an approval to answer.
 *
 * The server keeps a session for a while after its terminal is closed, and calls it idle, as it does one that is open
 * and has finished its turn. So an idle one counts only while a Codex terminal is open in its folder.
 */
import { execFile } from 'node:child_process'
import { existsSync, readlinkSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OpenSession } from '../shared/machines.ts'
import { callOverSocket } from './socket-rpc.ts'
import type { SessionSampler } from './sessions.ts'
import { readBranch, worktreeRoot } from './worktrees.ts'

const TIMEOUT_MS = 5000
/** The most the server lists at once. */
const LIMIT = 100

/** A thread as Codex's app-server lists it, as far as this reads it. Its `preview` is the first prompt, so it is not read. */
type CodexThread = {
  id?: unknown
  cwd?: unknown
  name?: unknown
  createdAt?: unknown
  originator?: unknown
  status?: { type?: unknown; activeFlags?: unknown }
}

type Call = (method: string, params: object) => Promise<unknown>
export type AskCodex = <T>(use: (call: Call) => Promise<T>) => Promise<T>

/** Where the server that every Codex terminal here shares is spoken to. */
export const codexSocket = () => path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'app-server-control/app-server-control.sock')

/** The open sessions among `threads`, newest first. `terminals` has the folder of each Codex terminal. */
export function openThreads(threads: CodexThread[], terminals: string[]): OpenSession[] {
  const free = new Map<string, number>()
  for (const dir of terminals) free.set(dir, (free.get(dir) ?? 0) + 1)
  const loaded = threads.flatMap((thread) => {
    if (typeof thread?.id !== 'string' || typeof thread.cwd !== 'string') return []
    const type = thread.status?.type
    if (type !== 'active' && type !== 'idle' && type !== 'systemError') return []
    return [{ id: thread.id, cwd: thread.cwd, thread, active: type === 'active' }]
  })
  const takeTerminal = (dir: string) => {
    const left = free.get(realDir(dir)) ?? 0
    free.set(realDir(dir), left - 1)
    return left > 0
  }
  // The ones at work have their terminals first, so an idle one cannot be taken to be open in one of those.
  for (const { active, cwd } of loaded) if (active) takeTerminal(cwd)
  return loaded
    .filter(({ active, cwd }) => active || takeTerminal(cwd))
    .map(({ id, cwd, thread, active }) => {
      const worktree = worktreeRoot(cwd)
      const flags = Array.isArray(thread.status?.activeFlags) ? thread.status.activeFlags : []
      return {
        harness: 'codex',
        id,
        title: typeof thread.name === 'string' && thread.name ? thread.name : path.basename(cwd),
        status: !active ? 'idle' : flags.length > 0 ? 'waiting' : 'working',
        worktree,
        branch: worktree ? readBranch(worktree) : null,
        startedAt: typeof thread.createdAt === 'number' ? thread.createdAt * 1000 : Date.now(),
        viaT3: typeof thread.originator === 'string' && /^t3/i.test(thread.originator),
      }
    })
}

/** The process ids of the Codex terminals in what `ps` printed as pid, terminal and command. Servers and one-off runs are not terminals. */
export function parseCodexTerminals(text: string): number[] {
  return text.split('\n').flatMap((line) => {
    const [, pid, tty, command = '', next = ''] = /^\s*(\d+)\s+(\S+)\s+(\S+)(?:\s+(\S+))?/.exec(line) ?? []
    if (!pid || !tty || /^\?+$/.test(tty) || path.basename(command) !== 'codex') return []
    return ['app-server', 'exec', 'e', 'review', 'mcp-server', 'exec-server'].includes(next) ? [] : [Number(pid)]
  })
}

async function readTerminals(): Promise<string[]> {
  const pids = parseCodexTerminals(await run('ps', ['-axo', 'pid=,tty=,args=']))
  if (pids.length === 0) return []
  if (process.platform === 'darwin') {
    // lsof exits with an error when one of the processes has gone, and still prints the rest.
    const listed = await run('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fn'])
    return listed.split('\n').flatMap((line) => (line.startsWith('n/') ? [line.slice(1)] : []))
  }
  return pids.flatMap((pid) => {
    try {
      return [readlinkSync(`/proc/${pid}/cwd`)]
    } catch {
      return []
    }
  })
}

export function createCodexSampler(options: { ask?: AskCodex | null; terminals?: () => Promise<string[]> } = {}): SessionSampler {
  const socket = codexSocket()
  const terminals = options.terminals ?? readTerminals
  const ask: AskCodex = options.ask ?? ((use) => callOverSocket(socket, TIMEOUT_MS, use))

  return {
    async sample() {
      // The server starts with the first Codex terminal, so without its socket no session is open.
      if (!options.ask && !existsSync(socket)) return []
      let threads: CodexThread[]
      try {
        threads = await ask(async (call) => {
          await call('initialize', { clientInfo: { name: 'pr-dash-station', title: 'PR Dash', version: '1' }, capabilities: null })
          const ids = listOf(await call('thread/loaded/list', {}))
          if (ids.length === 0) return []
          const listed = await call('thread/list', {
            limit: LIMIT,
            sortKey: 'updated_at',
            useStateDbOnly: true,
            includedThreadIds: ids.slice(0, LIMIT),
          })
          return listOf(listed) as CodexThread[]
        })
      } catch (error) {
        // The socket outlives a server that stopped.
        if (['ECONNREFUSED', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return []
        throw error
      }
      const idle = threads.some((thread) => thread?.status?.type === 'idle' || thread?.status?.type === 'systemError')
      return openThreads(threads, idle ? await terminals() : [])
    },
  }
}

function listOf(answer: unknown): unknown[] {
  const data = (answer as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error('Codex did not answer with a list.')
  return data
}

function realDir(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return dir
  }
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => (error && !stdout ? reject(error) : resolve(stdout)))
  })
}
