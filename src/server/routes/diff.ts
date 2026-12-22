import type { DraftComment, ReviewEvent, ReviewRequest } from '../../shared/diff.ts'
import { Refused } from '../errors.ts'
import { loadGithubToken } from '../github-client.ts'
import { GITHUB_ATTACHMENT } from '../../shared/markdown.ts'
import { fetchAttachmentLink, fetchFileText, fetchPullDiff, fetchPullsBelow, submitReview } from '../github-diff.ts'
import { readAnyPull } from '../sync.ts'
import { pullRef, read, type Routes } from './http.ts'

const EVENTS: ReviewEvent[] = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES']

function draftComments(raw: unknown): DraftComment[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Refused('Comments must be a list.')
  return raw.map((item: Partial<DraftComment>) => {
    const sideOk = item.side === 'LEFT' || item.side === 'RIGHT'
    const lineOk = Number.isInteger(item.line) && (item.line ?? 0) > 0
    const startOk = item.startLine == null || (Number.isInteger(item.startLine) && item.startLine > 0 && item.startLine < (item.line ?? 0))
    if (typeof item.path !== 'string' || !item.path || !sideOk || !lineOk || !startOk || typeof item.body !== 'string') {
      throw new Refused('A comment needs a file, a side, a line and some text.')
    }
    return { id: String(item.id ?? ''), path: item.path, side: item.side!, line: item.line!, startLine: item.startLine ?? null, body: item.body }
  })
}

export const diffRoutes: Routes = (app, db) => {
  app.get('/api/pull', async (c) => {
    const pr = pullRef(c.req.query('key'))
    return c.json(await readAnyPull(db, pr.repo, pr.number))
  })

  app.get('/api/diff', async (c) => {
    const pr = pullRef(c.req.query('key'))
    return c.json(await fetchPullDiff(loadGithubToken(), pr.repo, pr.number))
  })

  app.get('/api/diff/file', async (c) => {
    const pr = pullRef(c.req.query('key'))
    const path = c.req.query('path')
    const ref = c.req.query('ref')
    if (!path) throw new Refused('A file is required.')
    if (!ref || !/^[0-9a-f]{40}$/.test(ref)) throw new Refused('The commit to read the file at is missing.')
    return c.json({ text: await fetchFileText(loadGithubToken(), pr.repo, path, ref) })
  })

  // A video in a description plays from here: the page can't sign in to GitHub, so this sends it on to a signed link.
  app.get('/api/attachment', async (c) => {
    const url = c.req.query('url') ?? ''
    if (!GITHUB_ATTACHMENT.test(url)) throw new Refused('Only a file attached on GitHub can be shown.')
    c.header('Cache-Control', 'no-store')
    return c.redirect(await fetchAttachmentLink(loadGithubToken(), url), 302)
  })

  app.get('/api/tour', (c) => {
    const pr = pullRef(c.req.query('key'))
    const tour = db.tour(pr.key)
    if (!tour) throw new Refused('This pull request has no tour.', 404)
    return c.json({ tour })
  })

  app.get('/api/stack/below', async (c) => {
    const ref = pullRef(c.req.query('key'))
    const { pull: pr } = await readAnyPull(db, ref.repo, ref.number)
    return c.json({ below: await fetchPullsBelow(loadGithubToken(), pr.repo, pr.baseRef, pr.defaultBranch) })
  })

  app.post('/api/review', async (c) => {
    const body = await read<ReviewRequest>(c)
    const pr = pullRef(body.key)
    if (!body.event || !EVENTS.includes(body.event)) throw new Refused('Choose Comment, Approve or Request changes.')
    if (typeof body.commitId !== 'string' || !/^[0-9a-f]{40}$/.test(body.commitId)) throw new Refused('The commit the review is for is missing.')
    await submitReview(loadGithubToken(), pr.repo, pr.number, {
      commitId: body.commitId,
      event: body.event,
      body: typeof body.body === 'string' ? body.body : '',
      comments: draftComments(body.comments),
    })
    return c.json({ ok: true })
  })
}
