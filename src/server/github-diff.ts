import {
  type DiffFile,
  type DiffFileStatus,
  FILE_LIMIT,
  type PullDiff,
  type ReviewRequest,
  reviewPayload,
  reviewProblem,
  STACK_LOOKUP_LIMIT,
  type StackNeighbour,
} from '../shared/diff.ts'
import { Refused } from './errors.ts'
import { messageFrom, rest } from './github-client.ts'

const PAGE = 100

type RawFile = {
  filename: string
  previous_filename?: string
  status: DiffFileStatus
  additions: number
  deletions: number
  patch?: string
}

async function json<T>(response: Response): Promise<T> {
  const text = await response.text()
  if (!response.ok) {
    const message = messageFrom(text, response.status)
    if (response.status === 422) throw new Refused(message)
    throw new Error(`GitHub ${response.status}: ${message}`)
  }
  return JSON.parse(text) as T
}

export async function fetchPullDiff(token: string, repo: string, number: number): Promise<PullDiff> {
  const pull = await json<{ head: { sha: string }; body: string | null }>(await rest(token, `/repos/${repo}/pulls/${number}`))
  const files: DiffFile[] = []
  for (let page = 1; files.length < FILE_LIMIT; page += 1) {
    const batch = await json<RawFile[]>(await rest(token, `/repos/${repo}/pulls/${number}/files?per_page=${PAGE}&page=${page}`))
    for (const file of batch) {
      files.push({
        path: file.filename,
        previousPath: file.previous_filename ?? null,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        patch: file.patch ?? null,
      })
    }
    if (batch.length < PAGE) break
  }
  return { headSha: pull.head.sha, description: pull.body ?? '', files, filesTruncated: files.length >= FILE_LIMIT }
}

export async function submitReview(token: string, repo: string, number: number, request: Omit<ReviewRequest, 'key'>): Promise<void> {
  const problem = reviewProblem(request.event, request.body, request.comments.length)
  if (problem) throw new Refused(problem)
  if (request.comments.some((comment) => !comment.body.trim())) throw new Refused('A draft comment is empty. Write it or discard it.')
  await json(await rest(token, `/repos/${repo}/pulls/${number}/reviews`, 'POST', reviewPayload(request)))
}

/** A file's text at a commit, for showing the unchanged lines a diff leaves out. */
export async function fetchFileText(token: string, repo: string, path: string, ref: string): Promise<string> {
  const where = path.split('/').map(encodeURIComponent).join('/')
  const response = await rest(token, `/repos/${repo}/contents/${where}?ref=${encodeURIComponent(ref)}`, 'GET', undefined, 'application/vnd.github.raw+json')
  const text = await response.text()
  if (response.status === 404) throw new Refused('That file is not in the pull request at that commit.', 404)
  if (!response.ok) throw new Error(`GitHub ${response.status}: ${messageFrom(text, response.status)}`)
  return text
}

/**
 * Where a file dropped into a comment can be read for the next few minutes. GitHub only hands a private repository's
 * attachments to a signed-in reader, and answers that reader with a short-lived signed link.
 */
export async function fetchAttachmentLink(token: string, url: string): Promise<string> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual' })
  const location = response.headers.get('location')
  await response.body?.cancel()
  if (response.status >= 300 && response.status < 400 && location) return location
  if (response.status === 404) throw new Refused('GitHub has no such attachment, or this token cannot see it.', 404)
  throw new Error(`GitHub ${response.status} for an attachment.`)
}

type RawPull = { number: number; title: string; html_url: string; draft: boolean; user: { login: string } | null; base: { ref: string }; head: { ref: string } }

/**
 * The open pull requests under a branch, closest to the trunk first: the one whose head is `base`, the one under that,
 * and so on until a branch has no open pull request or the default branch is reached.
 */
export async function fetchPullsBelow(token: string, repo: string, base: string, defaultBranch: string): Promise<StackNeighbour[]> {
  const owner = repo.split('/')[0]
  const found: StackNeighbour[] = []
  let branch = base
  while (branch !== defaultBranch && found.length < STACK_LOOKUP_LIMIT) {
    const query = new URLSearchParams({ state: 'open', head: `${owner}:${branch}`, per_page: '1' })
    const [pull] = await json<RawPull[]>(await rest(token, `/repos/${repo}/pulls?${query}`))
    if (!pull) break
    found.push({
      key: `${repo}#${pull.number}`,
      number: pull.number,
      title: pull.title,
      url: pull.html_url,
      author: pull.user?.login ?? '',
      isDraft: pull.draft,
      baseRef: pull.base.ref,
      headRef: pull.head.ref,
    })
    branch = pull.base.ref
  }
  return found.reverse()
}
