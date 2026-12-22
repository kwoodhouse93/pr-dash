/**
 * Who may read a station: the person who owns the machine on the tailnet, and anyone it is told to allow.
 *
 * `tailscale serve` puts the caller's login on each request it passes on, and takes off any the caller wrote. It adds
 * none for a tagged device or for Funnel, so those are refused, as is anything that did not come through it.
 */
import { execFile } from 'node:child_process'
import type { IncomingMessage } from 'node:http'

/** How long the owner is taken as known, and how soon it is asked for again after no answer. */
export const OWNER_KEPT_MS = 10 * 60_000
export const OWNER_RETRY_MS = 5000
const TIMEOUT_MS = 5000

/** `unknown` is when the caller is not on the list and the owner cannot be told. */
export type Verdict = 'allowed' | 'refused' | 'unknown'
export type Access = (request: IncomingMessage) => Promise<Verdict>

export function createAccess(options: { allow?: string[]; owner?: () => Promise<string | null>; now?: () => number } = {}): Access {
  const { owner: readOwner = tailnetOwner, now = Date.now } = options
  const allow = new Set((options.allow ?? []).map((login) => login.trim().toLowerCase()).filter(Boolean))
  let known: { owner: Promise<string | null>; until: number } | null = null

  function owner(): Promise<string | null> {
    if (known && now() < known.until) return known.owner
    const asked = { owner: readOwner().catch(() => null), until: now() + OWNER_KEPT_MS }
    known = asked
    void asked.owner.then((login) => {
      if (!login) asked.until = now() + OWNER_RETRY_MS
    })
    return asked.owner
  }

  return async (request) => {
    // The header is only Tailscale's word on this machine. From anywhere else the caller could have written it.
    if (!isLoopback(request.socket.remoteAddress)) return 'refused'
    const login = request.headers['tailscale-user-login']
    if (typeof login !== 'string' || !login) return 'refused'
    const caller = login.toLowerCase()
    if (allow.has(caller)) return 'allowed'
    const known = await owner()
    if (!known) return 'unknown'
    return known.toLowerCase() === caller ? 'allowed' : 'refused'
  }
}

function isLoopback(address: string | undefined): boolean {
  return address !== undefined && (address === '::1' || /^(::ffff:)?127\./.test(address))
}

/** The login of whoever added this machine to the tailnet, from `tailscale status --json`. A tagged machine belongs to nobody. */
export function ownerOf(raw: unknown): string | null {
  const status = raw as { Self?: { UserID?: number; Tags?: string[] | null }; User?: Record<string, { LoginName?: unknown }> } | null
  const self = status?.Self
  if (!self || self.UserID === undefined || self.Tags?.length) return null
  const login = status?.User?.[String(self.UserID)]?.LoginName
  return typeof login === 'string' && login ? login : null
}

function tailnetOwner(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const command = process.env.TAILSCALE_BIN || 'tailscale'
    execFile(command, ['status', '--json', '--peers=false'], { timeout: TIMEOUT_MS }, (error, stdout) => {
      if (error) return reject(error)
      try {
        resolve(ownerOf(JSON.parse(stdout)))
      } catch (reason) {
        reject(reason)
      }
    })
  })
}
