import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { rm, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { databasePath } from './db.ts'

export class GitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitError'
  }
}

export class GitCancelled extends Error {
  constructor() {
    super('Cancelled')
    this.name = 'GitCancelled'
  }
}

const REF = /^(?!@)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]+$/
const OID = /^[0-9a-f]{40}$/

/** The git process an operation is running, so a cancel can stop it. */
type Scope = { child: ReturnType<typeof execFile> | null; interruptible: boolean }
/** Operations a cancel can reach, by the owner that started them, such as a merge queue entry. */
const owned = new Map<string, Scope>()
const running = new AsyncLocalStorage<Scope>()
/** The tail of the work queued on each mirror. Every operation on a mirror runs alone, so a fetch never meets another's ref locks or worktree. */
const tails = new Map<string, Promise<unknown>>()

function exclusive<T>(mirror: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(mirror)
  const result = (tails.get(key) ?? Promise.resolve()).then(work)
  const tail = result.catch(() => undefined)
  tails.set(key, tail)
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key)
  })
  return result
}

function scoped<T>(mirror: string, owner: string | undefined, work: () => Promise<T>): Promise<T> {
  return exclusive(mirror, async () => {
    const scope: Scope = { child: null, interruptible: true }
    if (owner) owned.set(owner, scope)
    try {
      return await running.run(scope, work)
    } finally {
      if (owner && owned.get(owner) === scope) owned.delete(owner)
    }
  })
}

/** Stop the git process the owner is running. Work still waiting for its mirror checks `shouldStop` when it starts. */
export function interruptGit(owner: string) {
  const scope = owned.get(owner)
  if (scope?.interruptible) scope.child?.kill('SIGTERM')
}

function assertRef(ref: string) {
  if (!REF.test(ref) || ref.startsWith('-') || ref.endsWith('.lock')) {
    throw new GitError(`Refusing to use branch name "${ref}".`)
  }
}

function assertOid(oid: string) {
  if (!OID.test(oid)) throw new GitError(`Refusing to use commit "${oid}".`)
}

function git(cwd: string | null, args: string[], token: string | null): Promise<string> {
  const header = token === null ? [] : ['-c', `http.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`]
  const prefix = cwd ? ['-C', cwd] : []
  const scope = running.getStore()
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...prefix, ...header, ...args],
      {
        timeout: 180_000,
        maxBuffer: 10 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (error, stdout, stderr) => {
        if (scope?.child === child) scope.child = null
        if (error) {
          const killed = error.killed || /SIGTERM/.test(error.message)
          if (killed) {
            reject(new GitCancelled())
            return
          }
          const text = `${stderr || ''}`.trim().split('\n').at(-1) || error.message
          reject(new GitError(text.slice(0, 300)))
          return
        }
        resolve(String(stdout).trim())
      },
    )
    if (scope) scope.child = child
  })
}

async function ensureMirror(dir: string, remote: string, token: string | null) {
  if (existsSync(path.join(dir, 'HEAD'))) {
    await git(dir, ['remote', 'set-url', 'origin', remote], null)
    return
  }
  mkdirSync(path.dirname(dir), { recursive: true })
  await git(null, ['clone', '--bare', remote, dir], token)
}

export function abortRebases(mirror: string): Promise<void> {
  return exclusive(mirror, () => abortAll(mirror))
}

async function abortAll(mirror: string) {
  if (!existsSync(path.join(mirror, 'HEAD'))) return
  const listed = await git(mirror, ['worktree', 'list', '--porcelain'], null).catch(() => '')
  const trees = listed
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
    .filter((tree) => path.resolve(tree) !== path.resolve(mirror))
  for (const tree of trees) {
    await git(tree, ['rebase', '--abort'], null).catch(() => undefined)
    await git(mirror, ['worktree', 'remove', '--force', tree], null).catch(() => undefined)
    await rm(tree, { recursive: true, force: true }).catch(() => undefined)
  }
}

export function mirrorsRoot(): string {
  return path.join(path.dirname(databasePath()), 'mirrors')
}

export function mirrorPath(repo: string): string {
  const slash = repo.indexOf('/')
  const owner = slash === -1 ? 'repo' : repo.slice(0, slash)
  const name = slash === -1 ? repo : repo.slice(slash + 1)
  return path.join(mirrorsRoot(), owner, `${name}.git`)
}

export async function removeMirror(repo: string): Promise<void> {
  const root = path.resolve(mirrorsRoot())
  const target = path.resolve(mirrorPath(repo))
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new Error('Refusing to delete a mirror outside the mirrors directory.')
  }
  await rm(target, { recursive: true, force: true })
}

export class AlreadyBased extends GitError {
  constructor(branch: string, base: string) {
    super(`${branch} is already based on ${base}.`)
    this.name = 'AlreadyBased'
  }
}

function refspec(ref: string): string {
  return `+refs/heads/${ref}:refs/heads/${ref}`
}

async function fetchHeads(mirror: string, token: string | null, refs: string[]) {
  await git(mirror, ['fetch', '--prune', 'origin', ...refs.map(refspec)], token)
}

/** Replay `branch` onto the latest tip of `base`, using their merge base as the cutoff. */
export function rebaseOntoTip(input: Parameters<typeof ontoTip>[0]): Promise<string> {
  return scoped(input.mirror, input.owner, () => ontoTip(input))
}

async function ontoTip(input: {
  mirror: string
  remote: string
  token: string | null
  base: string
  branch: string
  expectedOid: string
  shouldStop?: () => boolean
  owner?: string
}): Promise<string> {
  assertRef(input.base)
  assertRef(input.branch)
  const expected = input.expectedOid.toLowerCase()
  assertOid(expected)
  if (input.shouldStop?.()) throw new GitCancelled()
  await ensureMirror(input.mirror, input.remote, input.token)
  await fetchHeads(input.mirror, input.token, [input.base, input.branch])
  const remoteOid = (await git(input.mirror, ['rev-parse', `refs/heads/${input.branch}`], null)).toLowerCase()
  if (remoteOid !== expected) throw new GitError(`${input.branch} moved on the remote.`)
  const baseOid = (await git(input.mirror, ['rev-parse', `refs/heads/${input.base}`], null)).toLowerCase()
  const mergeBase = await git(input.mirror, ['merge-base', `refs/heads/${input.base}`, `refs/heads/${input.branch}`], null)
    .then((oid) => oid.toLowerCase())
    .catch(() => '')
  if (!OID.test(mergeBase)) throw new GitError(`${input.branch} has no common history with ${input.base}.`)
  if (mergeBase === baseOid) throw new AlreadyBased(input.branch, input.base)
  return replay({
    mirror: input.mirror,
    token: input.token,
    onto: input.base,
    branch: input.branch,
    cutoffOid: mergeBase,
    expectedOid: expected,
    shouldStop: input.shouldStop,
  })
}

export function rebaseOnto(input: Parameters<typeof onto>[0]): Promise<string> {
  return scoped(input.mirror, input.owner, () => onto(input))
}

async function onto(input: {
  mirror: string
  remote: string
  token: string | null
  trunk: string
  branch: string
  cutoffOid: string
  expectedOid: string
  shouldStop?: () => boolean
  owner?: string
}): Promise<string> {
  assertRef(input.trunk)
  assertRef(input.branch)
  const cutoff = input.cutoffOid.toLowerCase()
  const expected = input.expectedOid.toLowerCase()
  assertOid(cutoff)
  assertOid(expected)
  if (input.shouldStop?.()) throw new GitCancelled()
  await ensureMirror(input.mirror, input.remote, input.token)
  await fetchHeads(input.mirror, input.token, [input.trunk, input.branch])
  const remoteOid = (await git(input.mirror, ['rev-parse', `refs/heads/${input.branch}`], null)).toLowerCase()
  if (remoteOid !== expected) throw new GitError(`${input.branch} moved on the remote.`)
  const kind = await git(input.mirror, ['cat-file', '-t', cutoff], null).catch(() => '')
  if (kind !== 'commit')
    throw new GitError(`${input.branch} is not built on the latest commit (${cutoff.slice(0, 7)}) of the branch below it. Restack and push it, then retry.`)
  return replay({
    mirror: input.mirror,
    token: input.token,
    onto: input.trunk,
    branch: input.branch,
    cutoffOid: cutoff,
    expectedOid: expected,
    shouldStop: input.shouldStop,
  })
}

async function replay(input: {
  mirror: string
  token: string | null
  onto: string
  branch: string
  cutoffOid: string
  expectedOid: string
  shouldStop?: () => boolean
}): Promise<string> {
  if (input.shouldStop?.()) throw new GitCancelled()
  const worktree = await mkdtemp(path.join(tmpdir(), 'pr-dash-rebase-'))
  try {
    await git(input.mirror, ['worktree', 'add', '--detach', worktree, input.onto], null)
    try {
      await git(worktree, ['rebase', '--onto', input.onto, input.cutoffOid, input.branch], null)
    } catch (error) {
      await git(worktree, ['rebase', '--abort'], null).catch(() => undefined)
      const stuck = error instanceof GitError ? /^Could not apply ([0-9a-f]{7,})/i.exec(error.message)?.[1] : null
      if (stuck) {
        throw new GitError(`${input.branch} conflicts with ${input.onto}: commit ${stuck.slice(0, 7)} does not apply. Resolve it on the branch and push.`)
      }
      throw error
    }
    if (input.shouldStop?.()) throw new GitCancelled()
    const next = (await git(worktree, ['rev-parse', 'HEAD'], null)).toLowerCase()
    const scope = running.getStore()
    if (scope) scope.interruptible = false
    try {
      await git(
        worktree,
        ['push', 'origin', `HEAD:refs/heads/${input.branch}`, `--force-with-lease=refs/heads/${input.branch}:${input.expectedOid}`],
        input.token,
      )
    } finally {
      if (scope) scope.interruptible = true
    }
    return next
  } finally {
    await git(worktree, ['rebase', '--abort'], null).catch(() => undefined)
    await git(input.mirror, ['worktree', 'remove', '--force', worktree], null).catch(() => undefined)
    await rm(worktree, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Moves `branch` forward to `toOid`, the head of `source`, which has the branch's head in its history.
 * Nothing is rewritten: the push only adds commits, and fails if either branch moved on the remote.
 */
export function fastForward(input: Parameters<typeof forward>[0]): Promise<void> {
  return scoped(input.mirror, input.owner, () => forward(input))
}

async function forward(input: {
  mirror: string
  remote: string
  token: string | null
  branch: string
  source: string
  expectedOid: string
  toOid: string
  shouldStop?: () => boolean
  owner?: string
}): Promise<void> {
  assertRef(input.branch)
  assertRef(input.source)
  const expected = input.expectedOid.toLowerCase()
  const to = input.toOid.toLowerCase()
  assertOid(expected)
  assertOid(to)
  if (input.shouldStop?.()) throw new GitCancelled()
  await ensureMirror(input.mirror, input.remote, input.token)
  await fetchHeads(input.mirror, input.token, [input.branch, input.source])
  const branchOid = (await git(input.mirror, ['rev-parse', `refs/heads/${input.branch}`], null)).toLowerCase()
  if (branchOid !== expected) throw new GitError(`${input.branch} moved on the remote.`)
  const sourceOid = (await git(input.mirror, ['rev-parse', `refs/heads/${input.source}`], null)).toLowerCase()
  if (sourceOid !== to) throw new GitError(`${input.source} moved on the remote.`)
  try {
    await git(input.mirror, ['merge-base', '--is-ancestor', expected, to], null)
  } catch {
    throw new GitError(`${input.source} is not built on the latest commit of ${input.branch}. Restack and push the stack, then retry.`)
  }
  if (input.shouldStop?.()) throw new GitCancelled()
  const scope = running.getStore()
  if (scope) scope.interruptible = false
  try {
    await git(input.mirror, ['push', 'origin', `${to}:refs/heads/${input.branch}`, `--force-with-lease=refs/heads/${input.branch}:${expected}`], input.token)
  } finally {
    if (scope) scope.interruptible = true
  }
}
