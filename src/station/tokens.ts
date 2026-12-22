/**
 * How many tokens each open session has used, added up from the transcript its program keeps. Only the counts and the
 * model's name are taken from it. A transcript grows to tens of megabytes, so each is read on from where the last read
 * stopped, and a line is only parsed when it holds counts. The files are undocumented: one that cannot be found or read
 * leaves its session without a count.
 */
import { existsSync, readdirSync } from 'node:fs'
import { open } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ModelTokens, OpenSession } from '../shared/machines.ts'

const CHUNK = 1024 * 1024
const DAY_MS = 24 * 60 * 60_000

/** Reads one kind of transcript, a line at a time in order. */
type Reader = { marks: string[]; line(entry: unknown, add: (tokens: ModelTokens) => void): void }

const count = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0)

/** Claude Code writes a line for each part of a reply, and repeats the whole reply's counts on every one. */
function claudeReader(): Reader {
  let last: unknown = null
  return {
    marks: ['"usage"'],
    line(entry, add) {
      const message = (entry as { message?: { id?: unknown; model?: unknown; usage?: Record<string, unknown> } } | null)?.message
      if (!message?.usage || typeof message.model !== 'string' || message.id === last) return
      last = message.id
      const { input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens } = message.usage
      add({
        model: message.model,
        input: count(input_tokens),
        cacheRead: count(cache_read_input_tokens),
        cacheWrite: count(cache_creation_input_tokens),
        output: count(output_tokens),
      })
    },
  }
}

/** Codex writes a line for each reply. Its input takes in what came from the cache. */
function codexReader(): Reader {
  let model = 'codex'
  return {
    marks: ['"token_usage_record"', '"turn_context"'],
    line(entry, add) {
      const { type, payload } = (entry ?? {}) as { type?: unknown; payload?: { model?: unknown; usage?: Record<string, unknown> } }
      if (type !== 'turn_context' && type !== 'token_usage_record') return
      // An older Codex names the model only where a turn starts.
      const named = typeof payload?.model === 'string' ? payload.model : null
      if (type === 'turn_context') model = named ?? model
      if (type !== 'token_usage_record' || !payload?.usage) return
      const cacheRead = count(payload.usage.cached_input_tokens)
      const cacheWrite = count(payload.usage.cache_write_input_tokens)
      const input = Math.max(0, count(payload.usage.input_tokens) - cacheRead - cacheWrite)
      add({ model: named ?? model, input, cacheRead, cacheWrite, output: count(payload.usage.output_tokens) })
    },
  }
}

type Transcript = { read(): Promise<Map<string, ModelTokens>> }

function followTranscript(file: string, makeReader: () => Reader): Transcript {
  let offset = 0
  let rest = Buffer.alloc(0)
  let reader = makeReader()
  let totals = new Map<string, ModelTokens>()

  const add = (tokens: ModelTokens) => addTo(totals, tokens)
  function take(line: Buffer) {
    if (!reader.marks.some((mark) => line.includes(mark))) return
    let entry: unknown
    try {
      entry = JSON.parse(line.toString('utf8'))
    } catch {
      return
    }
    reader.line(entry, add)
  }

  return {
    async read() {
      const handle = await open(file, 'r')
      try {
        const { size } = await handle.stat()
        // Shorter than before, so it was written afresh.
        if (size < offset) {
          offset = 0
          rest = Buffer.alloc(0)
          reader = makeReader()
          totals = new Map()
        }
        while (offset < size) {
          const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(Math.min(CHUNK, size - offset)), 0, undefined, offset)
          if (bytesRead === 0) break
          offset += bytesRead
          const text = rest.length > 0 ? Buffer.concat([rest, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead)
          let start = 0
          for (let end = text.indexOf(10); end !== -1; end = text.indexOf(10, start)) {
            take(text.subarray(start, end))
            start = end + 1
          }
          // Copied, so that the start of a line does not hold on to the whole chunk.
          rest = Buffer.from(text.subarray(start))
        }
        return totals
      } finally {
        await handle.close()
      }
    },
  }
}

function addTo(totals: Map<string, ModelTokens>, { model, input, cacheRead, cacheWrite, output }: ModelTokens) {
  if (input + cacheRead + cacheWrite + output === 0) return
  const total = totals.get(model) ?? { model, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  totals.set(model, {
    model,
    input: total.input + input,
    cacheRead: total.cacheRead + cacheRead,
    cacheWrite: total.cacheWrite + cacheWrite,
    output: total.output + output,
  })
}

const list = (dir: string, recursive = false): string[] => {
  try {
    return readdirSync(dir, { recursive, encoding: 'utf8' })
  } catch {
    return []
  }
}

/** A session's own transcript, in the folder of the project it was started in, and one for each of its subagents. */
function claudeFiles(home: string, id: string, known: string | undefined): string[] {
  const projects = path.join(home, 'projects')
  const main =
    known ??
    list(projects)
      .map((project) => path.join(projects, project, `${id}.jsonl`))
      .find((file) => existsSync(file))
  if (!main) return []
  const subagents = path.join(path.dirname(main), id, 'subagents')
  return [
    main,
    ...list(subagents, true)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => path.join(subagents, name)),
  ]
}

/** Codex files a session under the day it started, by the machine's clock. */
function codexFiles(home: string, id: string, startedAt: number, known: string | undefined): string[] {
  if (known) return [known]
  for (const at of [startedAt, startedAt - DAY_MS, startedAt + DAY_MS]) {
    const day = new Date(at)
    const dir = path.join(home, 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'))
    const name = list(dir).find((item) => item.endsWith(`-${id}.jsonl`))
    if (name) return [path.join(dir, name)]
  }
  return []
}

export type TokenCounter = {
  /** These sessions with what each has used so far. One whose transcript is not found is given back as it is. */
  count(sessions: OpenSession[]): Promise<OpenSession[]>
}

export function createTokenCounter(options: { claudeHome?: string; codexHome?: string } = {}): TokenCounter {
  const claudeHome = options.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
  const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
  let known = new Map<string, Map<string, Transcript>>()

  async function tokensOf({ harness, id, startedAt }: OpenSession, transcripts: Map<string, Transcript>): Promise<ModelTokens[]> {
    const [main] = transcripts.keys()
    const files = harness === 'claude' ? claudeFiles(claudeHome, id, main) : codexFiles(codexHome, id, startedAt, main)
    const totals = new Map<string, ModelTokens>()
    // One after another, so that a session with many subagents does not have them all in memory at once.
    for (const file of files) {
      const transcript = transcripts.get(file) ?? followTranscript(file, harness === 'claude' ? claudeReader : codexReader)
      transcripts.set(file, transcript)
      for (const tokens of (await transcript.read()).values()) addTo(totals, tokens)
    }
    return [...totals.values()]
  }

  async function countAll(sessions: OpenSession[]): Promise<OpenSession[]> {
    const next: typeof known = new Map()
    const counted: OpenSession[] = []
    for (const session of sessions) {
      const key = `${session.harness}:${session.id}`
      const transcripts = known.get(key) ?? new Map<string, Transcript>()
      next.set(key, transcripts)
      const tokens = await tokensOf(session, transcripts).catch(() => [])
      counted.push(tokens.length > 0 ? { ...session, tokens } : session)
    }
    // What was read of a session that has closed is let go.
    known = next
    return counted
  }

  // One count at a time, or two would both take in the same lines.
  let last: Promise<unknown> = Promise.resolve()
  return {
    count(sessions) {
      const next = last.then(() => countAll(sessions))
      last = next.catch(() => undefined)
      return next
    },
  }
}
