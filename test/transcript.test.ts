import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { openDatabase } from '../src/server/db.ts'
import { t3Transcript } from '../src/server/t3-transcript.ts'
import { joinTranscript, type Transcript, transcriptParts } from '../src/shared/transcript.ts'

const said = (at: number, text = `${at}`) => ({ id: `${at}`, at, type: 'agent' as const, text, cut: false })
const step = (at: number) => ({ id: `${at}`, at, type: 'step' as const, kind: 'run' as const, text: `${at}` })
const stretch = (from: number, to: number, earlier: number | null): Transcript => ({
  items: Array.from({ length: to - from + 1 }, (_, index) => said(from + index)),
  earlier,
  ended: null,
})

describe('a conversation', () => {
  it('puts the steps between two messages together', () => {
    const parts = transcriptParts([said(0), step(1), step(2), said(3), step(4)])
    expect(parts.map((part) => (part.type === 'steps' ? part.steps.length : part.type))).toEqual(['agent', 2, 'agent', 1])
  })

  it('keeps what was read further back when a new read meets it, and not when there is a gap', () => {
    const known = stretch(0, 10, null)
    const joined = joinTranscript(known, stretch(8, 12, 8))
    expect(joined.items.map((item) => item.at)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(joined.earlier).toBeNull()
    expect(joinTranscript(known, stretch(20, 22, 20))).toEqual(stretch(20, 22, 20))
  })
})

describe('reading a T3 Code thread', () => {
  it('reads cut messages in full, turns tool calls into steps and drops the thinking', async () => {
    const tool = vi.fn(async (_name: string, args: Record<string, unknown>) =>
      args.view === 'activity'
        ? {
            thread: { status: 'completed' },
            items: [
              { itemId: 'd', position: 3, type: 'assistant_message', text: 'Lo', textTruncated: true },
              { itemId: 'a', position: 0, type: 'user_message', text: 'Fix it' },
              { itemId: 'b', position: 1, type: 'reasoning', text: 'Hm' },
              { itemId: 'c', position: 2, type: 'command_execution', text: 'npm test' },
            ],
          }
        : { items: [{ itemId: 'd', position: 3, type: 'assistant_message', text: 'Long answer' }] },
    )
    const read = await t3Transcript({ threadId: 't', environmentId: 'env', before: null }, tool as never)
    expect(read).toEqual({
      items: [
        { id: 'a', at: 0, type: 'user', text: 'Fix it', cut: false },
        { id: 'c', at: 2, type: 'step', kind: 'run', text: 'Running `npm test`' },
        { id: 'd', at: 3, type: 'agent', text: 'Long answer', cut: false },
      ],
      earlier: null,
      ended: 'finished',
    })
    expect(tool.mock.calls[1]?.[1]).toMatchObject({ threadId: 't', environmentId: 'env', view: 'messages', afterPosition: 2 })
  })

  /** T3 Code stops a read at a size, whatever number was asked for. */
  const capped = (count: number, size: number, type: string) =>
    vi.fn(async (_name: string, args: Record<string, unknown>) => {
      const all = Array.from({ length: count }, (_, position) => ({
        itemId: `${position}`,
        position,
        type,
        text: 'x',
        textTruncated: args.view === 'activity',
      }))
      const { beforePosition: before, afterPosition: after } = args as { beforePosition?: number; afterPosition?: number }
      const items = after === undefined ? all.slice(0, before).slice(-size) : all.slice(after + 1).slice(0, size)
      return { thread: { status: 'running' }, items }
    })

  it('says there is more before a read that was stopped short, and goes further back when asked', async () => {
    const tool = capped(200, 30, 'command_execution')
    const newest = await t3Transcript({ threadId: 't', environmentId: null, before: null }, tool as never)
    expect(newest).toMatchObject({ earlier: 170, ended: null })
    expect(tool).toHaveBeenCalledTimes(1)
    const back = await t3Transcript({ threadId: 't', environmentId: null, before: 170 }, tool as never)
    expect([back.items[0]?.at, back.items.at(-1)?.at, back.earlier]).toEqual([50, 169, 50])
    expect((await t3Transcript({ threadId: 't', environmentId: null, before: 50 }, tool as never)).earlier).toBeNull()
  })

  it('reads on for cut messages that one read did not reach', async () => {
    const read = await t3Transcript({ threadId: 't', environmentId: null, before: null }, capped(12, 5, 'assistant_message') as never)
    expect(read.items.every((item) => item.type === 'agent' && !item.cut)).toBe(true)
    const back = await t3Transcript({ threadId: 't', environmentId: null, before: 12 }, capped(12, 5, 'assistant_message') as never)
    expect(back.items).toHaveLength(12)
    expect(back.items.every((item) => item.type === 'agent' && !item.cut)).toBe(true)
  })
})

describe('who a conversation is given to', () => {
  it('is only a dashboard on this machine, and only for a whole question', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pr-dash-transcript-'))
    const ask = (loopbackOnly: boolean, query: string) => {
      const address = `http://${loopbackOnly ? '127.0.0.1' : '0.0.0.0'}:4317`
      const app = createApp(openDatabase(path.join(dir, `${loopbackOnly}.sqlite`)), { loopbackOnly, address })
      return app.request(`${address}/api/agents/session${query}`, { headers: { host: new URL(address).host } })
    }
    expect((await ask(false, '?thread=t')).status).toBe(403)
    expect((await ask(true, '')).status).toBe(400)
    expect((await ask(true, '?thread=t&before=-1')).status).toBe(400)
    rmSync(dir, { recursive: true })
  })
})
