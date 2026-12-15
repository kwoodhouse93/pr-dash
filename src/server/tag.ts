import { createHash } from 'node:crypto'

/** The HTTP entity tag for a body, so the same body always has the same one. */
export function tagOf(body: string): string {
  return `"${createHash('sha1').update(body).digest('base64url')}"`
}
