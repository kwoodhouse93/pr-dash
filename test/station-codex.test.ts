import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type AskCodex, createCodexSampler, openThreads, parseCodexTerminals } from '../src/station/codex-sessions.ts'
import { createSessionSampler } from '../src/station/sessions.ts'
import { callOverSocket, createFrameReader, encodeFrame } from '../src/station/socket-rpc.ts'

let dir = ''
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'codex-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const active = (...activeFlags: string[]) => ({ type: 'active', activeFlags })
const thread = (id: string, status: object, over: object = {}) => ({ id, cwd: dir, name: `Name ${id}`, createdAt: 5, originator: 'codex-tui', status, ...over })
const shown = (threads: object[], terminals: string[] = []) => openThreads(threads, terminals).map((session) => [session.id, session.status])

describe('open Codex sessions', () => {
  it('tells waiting from working, and lists both with no terminal open', () => {
    const threads = [
      thread('a', active()),
      thread('b', active('waitingOnApproval')),
      thread('c', active('waitingOnUserInput')),
      thread('d', { type: 'notLoaded' }),
    ]
    expect(shown(threads)).toEqual([
      ['a', 'working'],
      ['b', 'waiting'],
      ['c', 'waiting'],
    ])
  })

  it('lists an idle one only while a terminal is open in its folder, the newest first', () => {
    const threads = [thread('new', { type: 'idle' }), thread('old', { type: 'idle' })]
    expect(shown(threads)).toEqual([])
    expect(shown(threads, ['/elsewhere'])).toEqual([])
    expect(shown(threads, [dir])).toEqual([['new', 'idle']])
    expect(shown(threads, [dir, dir])).toHaveLength(2)
  })

  it('does not give an idle one the terminal of one at work', () => {
    expect(shown([thread('closed', { type: 'idle' }), thread('busy', active())], [dir])).toEqual([['busy', 'working']])
  })

  it('takes its name and never its prompt', () => {
    const [named, unnamed] = openThreads([thread('a', active(), { preview: 'secret' }), thread('b', active(), { name: null, preview: 'secret' })], [])
    expect(named).toMatchObject({ harness: 'codex', title: 'Name a', startedAt: 5000, viaT3: false })
    expect(unnamed?.title).toBe(path.basename(dir))
    expect(JSON.stringify([named, unnamed])).not.toContain('secret')
  })

  it('finds the terminals among the servers and one-off runs', () => {
    const text = [
      '  11 ttys006  codex --sandbox read-only',
      '  12 ??       /x/bin/codex app-server --listen unix://',
      '  13 ttys001  /x/bin/codex exec fix it',
      '  14 pts/1    /x/bin/codex',
      '  15 pts/1    node /x/bin/codex',
      '  16 ?        codex',
    ].join('\n')
    expect(parseCodexTerminals(text)).toEqual([11, 14])
  })
})

describe('asking Codex', () => {
  const server =
    (answers: Record<string, unknown>, asked: [string, object][] = []): AskCodex =>
    (use) =>
      use(async (method, params) => {
        asked.push([method, params])
        return answers[method]
      })

  it('asks about the loaded sessions alone, and looks for terminals only when one is idle', async () => {
    const asked: [string, object][] = []
    const terminals = vi.fn(async () => [dir])
    const answers = { 'thread/loaded/list': { data: ['a'] }, 'thread/list': { data: [thread('a', active())] } }
    expect(await createCodexSampler({ ask: server(answers, asked), terminals }).sample()).toHaveLength(1)
    expect(asked.map(([method]) => method)).toEqual(['initialize', 'thread/loaded/list', 'thread/list'])
    expect(asked[2]![1]).toMatchObject({ includedThreadIds: ['a'] })
    expect(terminals).not.toHaveBeenCalled()
    answers['thread/list'] = { data: [thread('a', { type: 'idle' })] }
    expect(await createCodexSampler({ ask: server(answers), terminals }).sample()).toHaveLength(1)
  })

  it('has no sessions when the server has stopped, and fails on an answer it cannot read', async () => {
    const stopped: AskCodex = async () => {
      throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
    }
    expect(await createCodexSampler({ ask: stopped }).sample()).toEqual([])
    await expect(createCodexSampler({ ask: server({ 'thread/loaded/list': {} }) }).sample()).rejects.toThrow('list')
  })
})

describe('reading every program', () => {
  const one = openThreads([{ id: 'a', cwd: '/', status: active() }], [])

  it('keeps the others when one fails, and forgets that one after a few failures', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    let up = true
    const flaky = {
      sample: async () => {
        if (!up) throw new Error('no')
        return one
      },
    }
    const sampler = createSessionSampler({ flaky, steady: { sample: async () => one } })
    expect(await sampler.sample()).toHaveLength(2)
    up = false
    expect(await sampler.sample()).toHaveLength(2)
    expect(await sampler.sample()).toHaveLength(2)
    expect(await sampler.sample()).toHaveLength(1)
    expect(quiet).toHaveBeenCalledTimes(1)
    quiet.mockRestore()
  })
})

describe('calls over a socket', () => {
  let server: Server | null = null
  afterEach(() => {
    server?.close()
    server = null
  })

  /** A server that answers each call with `answer`, which writes the bytes itself. */
  async function listen(answer: (message: { id: number; method: string }, write: (bytes: Buffer) => void) => void): Promise<string> {
    const file = path.join(dir, 's')
    server = createServer()
    server.on('upgrade', (_request, socket) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
      socket.on('error', () => {})
      socket.on('data', (frame: Buffer) => {
        // Every call here is short enough to come as one frame with a two-byte head.
        const mask = frame.subarray(2, 6)
        const text = frame.subarray(6).map((byte, at) => byte ^ mask[at % 4]!)
        answer(JSON.parse(Buffer.from(text).toString()), (bytes) => socket.write(bytes))
      })
    })
    await new Promise<void>((ready) => server!.listen(file, ready))
    return file
  }
  function frame(text: string, first = 0x81): Buffer {
    const head = Buffer.alloc(4)
    head[0] = first
    head[1] = 126
    head.writeUInt16BE(Buffer.byteLength(text), 2)
    return Buffer.concat([head, Buffer.from(text)])
  }

  it('gives a call its answer, past notices and split frames', async () => {
    const file = await listen(({ id, method }, write) => {
      write(frame(JSON.stringify({ method: 'notice', params: {} })))
      // The server's own requests count their ids too, and are not answers.
      write(frame(JSON.stringify({ id, method: 'approve?', params: {} })))
      const text = JSON.stringify({ id, result: method })
      write(frame(text.slice(0, 5), 0x01))
      write(frame(text.slice(5), 0x80))
    })
    expect(await callOverSocket(file, 2000, async (call) => [await call('one', {}), await call('two', {})])).toEqual(['one', 'two'])
  })

  it('fails when the server refuses, says nothing in time, or is not there', async () => {
    const file = await listen(({ id, method }, write) => method === 'bad' && write(frame(JSON.stringify({ id, error: { message: 'no such method' } }))))
    await expect(callOverSocket(file, 2000, (call) => call('bad', {}))).rejects.toThrow('no such method')
    await expect(callOverSocket(file, 50, (call) => call('quiet', {}))).rejects.toThrow('in time')
    await expect(callOverSocket(path.join(dir, 'none'), 2000, (call) => call('x', {}))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reads a long frame cut anywhere', () => {
    const heard: string[] = []
    const read = createFrameReader((_opcode, payload) => heard.push(payload.toString()))
    const text = 'x'.repeat(70_000)
    const head = Buffer.alloc(10)
    head[0] = 0x81
    head[1] = 127
    head.writeBigUInt64BE(70_000n, 2)
    const bytes = Buffer.concat([head, Buffer.from(text), frame('next')])
    for (let at = 0; at < bytes.length; at += 999) read(bytes.subarray(at, at + 999))
    expect(heard).toEqual([text, 'next'])
  })

  it('masks what it sends, and gives its length whatever the size', () => {
    for (const [size, head] of [
      [5, 2],
      [300, 4],
      [70_000, 10],
    ] as const) {
      const sent = encodeFrame(1, Buffer.alloc(size, 7))
      expect(sent.length).toBe(head + 4 + size)
      expect(sent[1]! & 0x80).toBe(0x80)
      expect(sent[head + 4]! ^ sent[head]!).toBe(7)
    }
  })
})
