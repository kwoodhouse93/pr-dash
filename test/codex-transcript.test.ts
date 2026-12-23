import { describe, expect, it } from 'vitest'
import { type CodexTurn, codexItems, codexTranscript, messageCodex, stopCodex } from '../src/server/codex-transcript.ts'
import type { AskCodex } from '../src/station/codex-sessions.ts'
import { CallRefused } from '../src/station/socket-rpc.ts'

const OLD = '019b4000-0000-7000-8000-00000000000a'
const NEW = '019b4000-0001-7000-8000-00000000000b'
const turn = (id: string, status: CodexTurn['status'], items: CodexTurn['items'] = []): CodexTurn => ({ id, status, items })

/** Codex's server, answering from `answers`. A function there is called with what was asked, and may throw. */
function server(answers: Record<string, unknown>) {
  const calls: [string, Record<string, unknown>][] = []
  const ask: AskCodex = (use) =>
    use(async (method, params) => {
      if (method === 'initialize') return {}
      calls.push([method, params as Record<string, unknown>])
      const answer = answers[method]
      return typeof answer === 'function' ? answer(params) : (answer ?? {})
    })
  return { ask, calls, asked: () => calls.map(([method]) => method) }
}
const status = (type: string, ...activeFlags: string[]) => ({ thread: { status: { type, activeFlags } } })
const refuse = () => {
  throw new CallRefused('no active turn')
}

describe('a Codex conversation', () => {
  it('gives messages and steps in words, without the thinking or the shell around a command', () => {
    const items = codexItems([
      turn(OLD, 'completed', [
        { id: 'item-1', type: 'userMessage', content: [{ type: 'text', text: 'Fix it' }, { type: 'image' }] },
        { id: 'r', type: 'reasoning' },
        { id: 'c1', type: 'commandExecution', command: "/bin/zsh -lc 'npm test'", commandActions: [{ type: 'unknown' }] },
        { id: 'c2', type: 'commandExecution', command: "/bin/zsh -lc 'cat a.ts'", commandActions: [{ type: 'read', name: 'a.ts' }] },
        {
          id: 'c3',
          type: 'commandExecution',
          command: '/bin/zsh -lc "cat a.ts && rg b"',
          commandActions: [{ type: 'read', name: 'a.ts' }, { type: 'search' }],
        },
        { id: 'f', type: 'fileChange', changes: [{ path: '/w/a.ts' }, { path: '/w/b.ts' }] },
        { id: 'item-2', type: 'agentMessage', text: 'Done.' },
      ]),
      turn(NEW, 'inProgress', [{ id: 'item-3', type: 'userMessage', content: [{ type: 'text', text: 'Thanks' }] }]),
    ])
    expect(items.map((item) => [item.id, item.type === 'step' ? item.kind : item.type, item.text])).toEqual([
      ['item-1', 'user', 'Fix it'],
      ['c1', 'run', 'Running `npm test`'],
      ['c2', 'read', 'Reading a.ts'],
      ['c3', 'run', 'Running `cat a.ts && rg b`'],
      ['f', 'edit', 'Editing a.ts'],
      ['f-1', 'edit', 'Editing b.ts'],
      ['item-2', 'agent', 'Done.'],
      ['item-3', 'user', 'Thanks'],
    ])
    expect(items.every((item, index) => index === 0 || item.at > items[index - 1]!.at)).toBe(true)
  })

  it('puts an entry in the same place however much is read with it', () => {
    const said = (id: string) => ({ id, type: 'agentMessage', text: id })
    const [first, second] = [turn(OLD, 'completed', [said('a')]), turn(NEW, 'completed', [said('b')])]
    expect(codexItems([first, second])[1]).toEqual(codexItems([second])[0])
  })

  it('reads the newest turns in order, and further back from the mark Codex gave', async () => {
    const { ask, calls } = server({
      'thread/read': status('active'),
      'thread/turns/list': {
        data: [turn(NEW, 'inProgress', [{ id: 'b', type: 'agentMessage', text: 'b' }]), turn(OLD, 'completed', [{ id: 'a', type: 'agentMessage', text: 'a' }])],
        nextCursor: 'mark',
      },
    })
    expect(await codexTranscript('s', null, ask)).toMatchObject({ items: [{ id: 'a' }, { id: 'b' }], earlier: 'mark', ended: null, waiting: false, asks: null })
    await codexTranscript('s', 'mark', ask)
    expect(calls.at(-1)).toMatchObject(['thread/turns/list', { threadId: 's', cursor: 'mark' }])
  })

  it('tells one between turns, one waiting in its terminal and one that is closed apart', async () => {
    const read = async (answer: object) => {
      const { ended, waiting } = await codexTranscript('s', null, server({ 'thread/read': answer, 'thread/turns/list': { data: [], nextCursor: null } }).ask)
      return [ended, waiting]
    }
    expect(await read(status('idle'))).toEqual([null, true])
    expect(await read(status('active', 'waitingOnApproval'))).toEqual([null, true])
    expect(await read(status('notLoaded'))).toEqual(['finished', false])
  })

  it('says so when no Codex is running', async () => {
    const ask: AskCodex = () => Promise.reject(Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }))
    await expect(codexTranscript('s', null, ask)).rejects.toThrow('Codex is not running on this machine.')
  })
})

describe('a message to Codex', () => {
  const turns = (...data: CodexTurn[]) => ({ data, nextCursor: null })

  it('goes into the turn that is going, and otherwise starts one', async () => {
    const busy = server({ 'thread/read': status('active'), 'thread/turns/list': turns(turn(NEW, 'inProgress')) })
    await messageCodex('s', 'Hello', 'send-1', busy.ask)
    expect(busy.calls.at(-1)).toMatchObject(['turn/steer', { expectedTurnId: NEW, clientUserMessageId: 'send-1', input: [{ text: 'Hello' }] }])
    const idle = server({ 'thread/read': status('idle'), 'thread/turns/list': turns(turn(NEW, 'completed')) })
    await messageCodex('s', 'Hello', 'send-1', idle.ask)
    expect(idle.calls.at(-1)).toMatchObject(['turn/start', { threadId: 's', clientUserMessageId: 'send-1' }])
  })

  it('starts a turn when the one it was for has just ended', async () => {
    const { ask, asked } = server({ 'thread/read': status('active'), 'thread/turns/list': turns(turn(NEW, 'inProgress')), 'turn/steer': refuse })
    await messageCodex('s', 'Hello', 'send-1', ask)
    expect(asked().slice(-2)).toEqual(['turn/steer', 'turn/start'])
  })

  it('is not sent twice, nor to a session that is closed', async () => {
    const had = turn(NEW, 'completed', [{ id: 'u', type: 'userMessage', clientId: 'send-1' }])
    const again = server({ 'thread/read': status('idle'), 'thread/turns/list': turns(had) })
    await messageCodex('s', 'Hello', 'send-1', again.ask)
    expect(again.asked()).toEqual(['thread/read', 'thread/turns/list'])
    const closed = server({ 'thread/read': status('notLoaded') })
    await expect(messageCodex('s', 'Hello', 'send-1', closed.ask)).rejects.toThrow('no longer open')
    expect(closed.asked()).toEqual(['thread/read'])
  })

  it('says it may have arrived when Codex does not confirm it', async () => {
    const lost = () => {
      throw new Error('The server closed the connection.')
    }
    const { ask } = server({ 'thread/read': status('idle'), 'thread/turns/list': turns(), 'turn/start': lost })
    await expect(messageCodex('s', 'Hello', 'send-1', ask)).rejects.toThrow('may have arrived')
    const unread = server({ 'thread/read': lost })
    await expect(messageCodex('s', 'Hello', 'send-1', unread.ask)).rejects.toThrow('closed the connection')
  })
})

describe('stopping Codex', () => {
  it('stops the turn that is going, and leaves one between turns alone', async () => {
    const busy = server({ 'thread/turns/list': { data: [turn(NEW, 'inProgress')], nextCursor: null } })
    await stopCodex('s', busy.ask)
    expect(busy.calls.at(-1)).toEqual(['turn/interrupt', { threadId: 's', turnId: NEW }])
    const idle = server({ 'thread/turns/list': { data: [turn(NEW, 'completed')], nextCursor: null } })
    await stopCodex('s', idle.ask)
    expect(idle.asked()).toEqual(['thread/turns/list'])
  })

  it('is content when the turn ended by itself, and says so when it did not', async () => {
    let reads = 0
    const ended = server({
      'thread/turns/list': () => ({ data: [turn(NEW, reads++ ? 'completed' : 'inProgress')], nextCursor: null }),
      'turn/interrupt': refuse,
    })
    await stopCodex('s', ended.ask)
    const stuck = server({ 'thread/turns/list': { data: [turn(NEW, 'inProgress')], nextCursor: null }, 'turn/interrupt': refuse })
    await expect(stopCodex('s', stuck.ask)).rejects.toThrow('no active turn')
  })
})
