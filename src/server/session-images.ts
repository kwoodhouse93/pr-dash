import { existsSync, readdirSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { T3_IMAGE } from '../shared/markdown.ts'
import { Refused } from './errors.ts'
import { T3_HOME } from './t3-home.ts'

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const MAX_BYTES = 32 * 1024 * 1024

const gone = () => new Refused('That image is no longer on this machine.', 404)

/** An image shown in a T3 Code thread on this machine: a file an agent named by its path, or one attached to a message. */
export async function sessionImage(threadId: string, src: string, home = T3_HOME()): Promise<{ type: string; bytes: Buffer }> {
  const named = src.startsWith(T3_IMAGE) ? attachedFile(threadId, src.slice(T3_IMAGE.length), home) : src
  if (!named || !path.isAbsolute(named)) throw gone()
  // The type goes by the file itself, so that a link called an image does not give out something else.
  const file = await realpath(named).catch(() => null)
  const type = file && TYPES[path.extname(file).toLowerCase()]
  if (!type) throw gone()
  const found = await stat(file)
  if (!found.isFile() || found.size > MAX_BYTES) throw gone()
  return { type, bytes: await readFile(file) }
}

/**
 * The file behind an image attached to a message. T3 Code's own state file is the only place that says which it is, and
 * can change shape between versions, so anything unexpected reads as no file.
 */
function attachedFile(threadId: string, contextId: string, home: string): string | null {
  const state = path.join(home, 'userdata', 'statev2.sqlite')
  if (!existsSync(state)) return null
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(state, { readOnly: true })
    const rows = db
      .prepare('SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id = ? AND instr(payload_json, ?) > 0')
      .all(threadId, contextId) as { payload_json: string }[]
    for (const row of rows) {
      const { context } = JSON.parse(row.payload_json) as { context?: { records?: { contextId?: string; attachmentId?: string }[] } }
      const id = context?.records?.find((record) => record.contextId === contextId)?.attachmentId
      const folder = path.join(home, 'userdata', 'attachments')
      const name = id && readdirSync(folder).find((item) => path.parse(item).name === id)
      if (name) return path.join(folder, name)
    }
    return null
  } catch {
    return null
  } finally {
    db?.close()
  }
}
