import { type DiffFile, type DiffFileStatus, FILE_LIMIT, type PullDiff, type ReviewRequest, reviewPayload, reviewProblem } from '../shared/diff.ts'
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
  const pull = await json<{ head: { sha: string } }>(await rest(token, `/repos/${repo}/pulls/${number}`))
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
  return { headSha: pull.head.sha, files, filesTruncated: files.length >= FILE_LIMIT }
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
