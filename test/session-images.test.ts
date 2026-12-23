import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/server/app.ts'
import { openDatabase } from '../src/server/db.ts'
import { sessionImage } from '../src/server/session-images.ts'
import { parseMarkdown, T3_IMAGE } from '../src/shared/markdown.ts'

let home = ''
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'pr-dash-images-'))
  mkdirSync(path.join(home, 'userdata', 'attachments'), { recursive: true })
})
afterEach(() => rmSync(home, { recursive: true }))

describe('an image in a T3 Code thread', () => {
  it('is read from the path an agent gave, and only when the file itself is an image', async () => {
    const shot = path.join(home, 'shot.PNG')
    writeFileSync(shot, 'pixels')
    writeFileSync(path.join(home, 'secret.txt'), 'words')
    symlinkSync(path.join(home, 'secret.txt'), path.join(home, 'link.png'))
    expect(await sessionImage('t', shot, home)).toEqual({ type: 'image/png', bytes: Buffer.from('pixels') })
    for (const src of ['secret.txt', 'link.png', 'missing.png'])
      await expect(sessionImage('t', path.join(home, src), home)).rejects.toMatchObject({ status: 404 })
    await expect(sessionImage('t', 'shot.PNG', home)).rejects.toMatchObject({ status: 404 })
  })

  it('is found by its id when it was attached to a message, in its own thread alone', async () => {
    await expect(sessionImage('t', `${T3_IMAGE}image_1`, home)).rejects.toMatchObject({ status: 404 })
    const state = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'))
    state.exec('CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, payload_json TEXT)')
    const payload = JSON.stringify({ context: { records: [{ contextId: 'image_1', attachmentId: 't-a1' }] } })
    state.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?)').run('t', payload)
    state.close()
    writeFileSync(path.join(home, 'userdata', 'attachments', 't-a1.jpg'), 'photo')
    expect(await sessionImage('t', `${T3_IMAGE}image_1`, home)).toEqual({ type: 'image/jpeg', bytes: Buffer.from('photo') })
    await expect(sessionImage('other', `${T3_IMAGE}image_1`, home)).rejects.toMatchObject({ status: 404 })
  })

  it('is given only to a dashboard on this machine', async () => {
    writeFileSync(path.join(home, 'shot.png'), 'pixels')
    const ask = (loopbackOnly: boolean, headers: Record<string, string> = {}) => {
      const address = `http://${loopbackOnly ? '127.0.0.1' : '0.0.0.0'}:4317`
      const app = createApp(openDatabase(path.join(home, `${loopbackOnly}.sqlite`)), { loopbackOnly, address })
      const query = new URLSearchParams({ provider: 't3', thread: 't', src: path.join(home, 'shot.png') })
      return app.request(`${address}/api/agents/session/image?${query}`, { headers: { host: new URL(address).host, ...headers } })
    }
    const given = await ask(true)
    expect([given.status, given.headers.get('content-type'), await given.text()]).toEqual([200, 'image/png', 'pixels'])
    expect((await ask(false)).status).toBe(403)
    expect((await ask(true, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
  })

  it('is told apart from one with an address', () => {
    const image = (src: string) => parseMarkdown(`![Shot](${src})`)[0]
    expect(image('/tmp/a.png')).toMatchObject({ children: [{ type: 'image', src: '/tmp/a.png', alt: 'Shot', local: true }] })
    expect(image(`${T3_IMAGE}image_1`)).toMatchObject({ children: [{ type: 'image', local: true }] })
    for (const src of ['//evil.dev/a.png', '/api/refresh', 'http://x.dev/a.png'])
      expect(image(src)).toMatchObject({ children: [{ type: 'text', text: 'Shot' }] })
  })
})
