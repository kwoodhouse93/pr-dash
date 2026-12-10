import { failingChecks, threadPlace, type AgentRequest, type StackThreads, type ThreadFix } from '../shared/agents.ts'
import { TOUR_FENCE } from '../shared/tour.ts'
import type { LinearIssue, PullRequest } from '../shared/types.ts'

export type AgentTask = { name: string; prompt: string }

/**
 * Asked of every agent, so PR Dash can show how a run is getting on. Some providers show PR Dash only what the
 * agent says, not what it runs, so these notes are all there is to go on there.
 */
export const PROGRESS_NOTES =
  'As you work, before each new step write one short sentence saying what you are about to look at or do, such as "Reading the diff" or "Checking how sessions are saved". PR Dash shows the newest one as your progress.'

/** `upstack` is every pull request stacked above this one, each after the one it is based on. Only a conflict uses it. */
export function agentTask(pr: PullRequest, request: AgentRequest, upstack: PullRequest[] = []): AgentTask {
  const task = taskFor(pr, request, upstack)
  return { ...task, prompt: `${task.prompt}\n\n${PROGRESS_NOTES}` }
}

function taskFor(pr: PullRequest, request: AgentRequest, upstack: PullRequest[]): AgentTask {
  switch (request.kind) {
    case 'conflict':
      return {
        name: `Resolve #${pr.number} merge conflict`,
        prompt: [
          `Resolve the merge conflict on pull request #${pr.number}.`,
          'Bring in its base branch, preserve the intended changes from both sides, run relevant checks, and push the resolution.',
          ...restack(pr, upstack),
          '',
          ...context(pr, upstack),
        ].join('\n'),
      }
    case 'ci':
      return {
        name: `Investigate #${pr.number} CI failure`,
        prompt: [
          `Investigate the failing CI checks on pull request #${pr.number}.`,
          '',
          'Failing checks on the latest commit:',
          ...failingChecks(pr).map((check) => {
            const detail = [check.workflowName ? `workflow ${check.workflowName}` : null, check.required ? 'required' : 'optional'].filter(Boolean).join(', ')
            const run = check.workflowRunId ? `, run ${check.workflowRunId}` : ''
            return `- ${check.name} (${detail}${run})${check.url ? `: ${check.url}` : ''}`
          }),
          '',
          `Read the logs for each failure. For a GitHub Actions run, \`gh run view <run> --repo ${pr.repo} --log-failed\` prints the failed steps.`,
          'Work out what failed and why.',
          'If the cause is clear and the fix belongs in this pull request, make the fix, run the relevant checks, and push it.',
          'If the failure looks flaky, comes from infrastructure or code outside this pull request, or the fix is not obvious, do not push. Report what you found instead.',
          'End with a short summary: what failed, why, and whether you pushed a fix.',
          '',
          ...context(pr),
        ].join('\n'),
      }
    case 'prompt':
      return {
        name: `#${pr.number}: ${headline(request.prompt)}`,
        prompt: [request.prompt.trim(), '', ...context(pr)].join('\n'),
      }
    case 'thread': {
      const extra = request.prompt?.trim() ?? ''
      const place = threadPlace(request.thread)
      return {
        name: named(extra ? `#${pr.number}: ${headline(extra)}` : `Fix #${pr.number} ${place}`),
        prompt: threadPrompt(pr, request.thread, extra),
      }
    }
    case 'threads': {
      const threads = request.threads ?? []
      return {
        name: `Fix #${pr.number} review threads (${threads.length})`,
        prompt: threadsPrompt(pr, threads),
      }
    }
    case 'stack-threads': {
      const stack = request.stack ?? []
      const count = stack.reduce((sum, item) => sum + item.threads.length, 0)
      return {
        name: `Fix review threads across #${pr.number}'s stack (${count})`,
        prompt: stackThreadsPrompt(pr, stack),
      }
    }
    case 'tour':
      return { name: `Code tour of #${pr.number}`, prompt: tourPrompt(pr) }
  }
}

function tourPrompt(pr: PullRequest): string {
  return [
    `Write a code tour of pull request #${pr.number}, so a reviewer can read the change in the order that makes sense of it.`,
    'Only read. Do not change files, commit, push, comment on the pull request or open one.',
    '',
    `Read the description and the whole diff first: \`gh pr view ${pr.number} --repo ${pr.repo}\` and \`gh pr diff ${pr.number} --repo ${pr.repo}\`.`,
    `Note the head commit you read, from \`gh pr view ${pr.number} --repo ${pr.repo} --json headRefOid\`. Line numbers belong to it.`,
    'Open the surrounding code wherever a change does not explain itself.',
    '',
    `Then end your final message with the tour: one fenced code block tagged \`${TOUR_FENCE}\`, holding only compact JSON (no indentation) of this shape.`,
    '',
    `\`\`\`${TOUR_FENCE}`,
    '{',
    '  "headSha": "<the head commit you read>",',
    '  "summary": "<two or three sentences: what the change does and what a reviewer should take away, including anything they must not miss>",',
    '  "files": [{ "path": "<changed file>", "what": "<one sentence: what this file does in the change>", "skim": false }],',
    '  "steps": [{ "path": "<changed file>", "side": "RIGHT", "startLine": 12, "line": 16, "title": "<a few words>", "body": "<one to three sentences>" }]',
    '}',
    '```',
    '',
    'Files: list every changed file once, in reading order. Put the contract first (schema, types, interfaces), then the core logic, then the tests that pin it, then callers and wiring, then tooling, and generated files last. Set `skim` for a file a reviewer can skim: a lockfile, generated code, a rename, or a call site carried through with no logic change.',
    'Steps: three to ten stops, in reading order, on the lines a reviewer must not skip: where behaviour changes, a new or changed contract, and the test that pins it.',
    'Each step points at lines the diff shows. Use side RIGHT with new-file line numbers for added or unchanged lines, and side LEFT with old-file line numbers for removed lines. `line` is the last line, `startLine` the first or null for a single line, and both sit in the same hunk.',
    'A step body gives the reason, a constraint, or a trap for the next reader. Never restate what the lines already say. Markdown is fine. Write plain English throughout.',
    '',
    ...about(pr),
  ].join('\n')
}

const JUDGE_FINDING = [
  'Verify the finding before changing anything. Read the comments, the diff and the surrounding code, and check whether the problem is real and still present.',
  'Then decide whether it is worth addressing in this pull request. A finding can be wrong, already handled, out of scope, or not worth the added complexity.',
  'Pushing back is a valid outcome. Do not make a change just because a reviewer asked for it.',
]

const REPLY_AND_RESOLVE = [
  'Say what you found when you checked the finding and what you did about it: the change you made and the commit you pushed, or why you made no change.',
  'Then resolve the thread. That covers a pushed fix and a reasoned pushback alike.',
  'Leave it unresolved only when the reviewer needs to weigh in: you fixed part of it, the right call is a judgement only they can make, or something is unclear.',
]

function ghThreadCommands(id: string): string[] {
  return [
    `- Reply: gh api graphql -f query='mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $id, body: $body}) { comment { url } } }' -f id=${id} -f body='<reply>'`,
    `- Resolve: gh api graphql -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }' -f id=${id}`,
  ]
}

function threadPrompt(pr: PullRequest, thread: ThreadFix, extra: string): string {
  return fitted((detail) => threadLines(pr, thread, extra, detail))
}

function threadLines(pr: PullRequest, thread: ThreadFix, extra: string, detail: Detail): string[] {
  const lines = [
    `Address this review thread on pull request #${pr.number}.`,
    '',
    ...JUDGE_FINDING,
    'If the finding holds up and is worth fixing, make the change, run the relevant checks, and push it to the existing branch.',
    'If the request is ambiguous, or a correct fix is not clear, do not push. Explain what is unclear instead.',
    '',
    'Always reply on the review thread itself, not as a general pull request comment.',
    ...REPLY_AND_RESOLVE,
  ]
  if (thread.id) lines.push('', `The thread's GitHub node ID is ${thread.id}. With the GitHub CLI:`, ...ghThreadCommands(thread.id))
  if (extra) lines.push('', 'Additional instructions:', extra)
  lines.push(...readThreads(detail), '', 'Review thread:', ...threadDetail(thread, detail, THREAD_HUNK_ALONE))
  lines.push('', ...context(pr))
  return lines
}

function threadsPrompt(pr: PullRequest, threads: ThreadFix[]): string {
  return fitted((detail) => threadsLines(pr, threads, detail))
}

function threadsLines(pr: PullRequest, threads: ThreadFix[], detail: Detail): string[] {
  const lines = [
    `Address every unresolved review thread on pull request #${pr.number}. There ${threads.length === 1 ? 'is 1' : `are ${threads.length}`}, listed below.`,
    '',
    'Take each thread on its own merits.',
    ...JUDGE_FINDING,
    'Fix the findings that hold up and are worth fixing. Related threads can share a commit. Run the relevant checks, and push to the existing branch once you are done.',
    'If a request is ambiguous, or a correct fix is not clear, leave that one alone and explain what is unclear on its thread.',
    '',
    'Reply on each review thread itself, not as a general pull request comment.',
    ...REPLY_AND_RESOLVE,
    '',
    'With the GitHub CLI, using the node ID given for each thread:',
    ...ghThreadCommands('<thread id>'),
    '',
    'End with a short summary: for each thread, whether you fixed it, pushed back, or left it for the reviewer.',
    ...readThreads(detail),
  ]
  threads.forEach((thread, index) => {
    lines.push('', `Thread ${index + 1}${thread.id ? ` (node ID ${thread.id})` : ''}:`, ...threadDetail(thread, detail, THREAD_HUNK_EACH))
  })
  lines.push('', ...context(pr))
  return lines
}

function stackThreadsPrompt(bottom: PullRequest, stack: StackThreads[]): string {
  return fitted((detail) => stackThreadsLines(bottom, stack, detail))
}

function stackThreadsLines(bottom: PullRequest, stack: StackThreads[], detail: Detail): string[] {
  const count = stack.reduce((sum, item) => sum + item.threads.length, 0)
  const lines = [
    `Address every unresolved review thread across a stack of ${stack.length} pull requests. There ${count === 1 ? 'is 1' : `are ${count}`}, listed below under the pull request each is on.`,
    '',
    'Understand the stack before you touch a thread. Read the description and diff of each pull request, from the bottom up, and work out what the stack as a whole is for and where it is heading.',
    `\`gh pr view <number> --repo ${bottom.repo}\` and \`gh pr diff <number> --repo ${bottom.repo}\` print them.`,
    '',
    'Then take each thread on its own merits, judged against the whole stack, not only the pull request it sits on.',
    ...JUDGE_FINDING,
    'Two outcomes only the stack shows:',
    '- Already handled higher up: a pull request above it fixes the problem, or removes or replaces the code. Do not fix it again. Reply naming the pull request that handles it, and resolve the thread.',
    '- Against the intent: the change would undo or fight what a later pull request does. Push back and say why, naming that pull request.',
    'Where a finding is the same problem in more than one pull request, fix it once, in the lowest one it belongs to.',
    '',
    'Fix the findings that hold up on the branch of the pull request they belong to. Related threads on one branch can share a commit. Run the relevant checks.',
    'Work from the bottom of the stack up. After changing a branch, rebase each branch stacked above it onto its updated tip, in the order listed, so each carries only its own commits, and resolve any conflict on the way.',
    'Push each branch you changed or rebased with `--force-with-lease`. Do not change the base branch of any pull request, and do not merge or close one.',
    'If a branch cannot be restacked cleanly, stop there, leave it and the branches above it as they are, and say which ones are left.',
    'If a request is ambiguous, or a correct fix is not clear, leave that one alone and explain what is unclear on its thread.',
    '',
    'Reply on each review thread itself, not as a general pull request comment.',
    ...REPLY_AND_RESOLVE,
    '',
    'With the GitHub CLI, using the node ID given for each thread:',
    ...ghThreadCommands('<thread id>'),
    '',
    'End with a short summary: for each thread, whether you fixed it, found it handled elsewhere in the stack, pushed back, or left it for the reviewer, and which branches you pushed.',
    '',
    'The stack, from the bottom up:',
    ...stack.map(({ pr }) => `- #${pr.number}: ${pr.title} (head branch ${pr.headRef}, based on ${pr.baseRef}) ${pr.url}`),
    ...readThreads(detail),
  ]
  let index = 0
  for (const { pr, threads } of stack) {
    if (!threads.length) continue
    lines.push('', `## #${pr.number}: ${pr.title}`)
    for (const thread of threads) {
      index += 1
      lines.push('', `Thread ${index} on #${pr.number}${thread.id ? ` (node ID ${thread.id})` : ''}:`, ...threadDetail(thread, detail, THREAD_HUNK_EACH))
    }
  }
  const issues = [...new Map(stack.flatMap(({ pr }) => pr.linearIssues).map((issue) => [issue.identifier, issue])).values()]
  if (issues.length) lines.push('', 'Linked issues:', ...issues.map(issueLine))
  lines.push(
    '',
    `You start on the bottom branch, ${bottom.headRef}. Check out each other branch from origin as you reach it, and push it to its own head branch.`,
    'Work on the existing head branches named above and push only to them. Do not create a separate pull request.',
  )
  return lines
}

/** A diff hunk can be long. With many threads, each keeps less of it: the agent can read the code itself. */
const THREAD_HUNK_ALONE = Number.POSITIVE_INFINITY
const THREAD_HUNK_EACH = 3000

/**
 * The longest prompt sent. T3 Code refuses a message over 120,000 characters, and the notes added after the
 * prompt need room. Past this, threads are described more briefly and the agent reads them from GitHub.
 */
export const PROMPT_BUDGET = 100_000

/** How much of each thread the prompt carries: all of it, its comments shortened without the diff, or a line to find it by. */
type Detail = 'full' | 'brief' | 'list'
const BRIEF_COMMENT = 800
const LIST_COMMENT = 200

function fitted(build: (detail: Detail) => string[]): string {
  let prompt = ''
  for (const detail of ['full', 'brief', 'list'] as const) {
    prompt = build(detail).join('\n')
    if (prompt.length <= PROMPT_BUDGET) break
  }
  return prompt
}

/** When threads are cut short, how the agent reads each one in full. */
function readThreads(detail: Detail): string[] {
  if (detail === 'full') return []
  return [
    '',
    detail === 'brief'
      ? 'There is too much to include every thread in full, so the diffs are left out and long comments are cut short.'
      : 'There is too much to include every thread, so each is listed with only the start of its first comment.',
    'Read each thread in full before you judge it. With the GitHub CLI:',
    `- Read: gh api graphql -f query='query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread { path line isOutdated first: comments(first: 1) { nodes { diffHunk } } comments(first: 100) { nodes { author { login } body } } } } }' -f id=<thread id>`,
  ]
}

function threadDetail(thread: ThreadFix, detail: Detail, hunkLimit: number): string[] {
  const lines = [`- ${threadPlace(thread)}${thread.outdated ? ' (outdated)' : ''}`]
  if (thread.url) lines.push(`- ${thread.url}`)
  const comments = thread.comments.filter((comment) => comment.body.trim())
  if (detail === 'list') {
    const first = comments[0]
    if (first) {
      const more = comments.length > 1 ? ` (and ${comments.length - 1} more comment${comments.length === 2 ? '' : 's'})` : ''
      lines.push(`- ${first.author ?? 'Someone'}${more}: ${clip(first.body.trim().replace(/\s+/g, ' '), LIST_COMMENT)}`)
    }
    return lines
  }
  let truncated = thread.truncated
  const hunk = detail === 'full' ? thread.diffHunk?.trimEnd() : undefined
  if (hunk) {
    const kept = hunk.length > hunkLimit ? hunk.slice(-hunkLimit) : hunk
    if (kept !== hunk) truncated = true
    lines.push('', 'Diff:', '```diff', kept, '```')
  }
  if (comments.length) {
    lines.push('', 'Comments:')
    for (const comment of comments) {
      const body = comment.body.trim()
      const kept = detail === 'brief' ? clip(body, BRIEF_COMMENT) : body
      if (kept !== body) truncated = true
      lines.push('', `${comment.author ?? 'Someone'}:`, kept)
    }
  }
  if (truncated) lines.push('', 'Part of this thread was left out.')
  return lines
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function named(text: string): string {
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

function restack(pr: PullRequest, upstack: PullRequest[]): string[] {
  if (upstack.length === 0) return []
  const one = upstack.length === 1
  return [
    '',
    `This pull request is part of a stack, and ${one ? 'one pull request is' : `${upstack.length} pull requests are`} stacked above it. Restack ${one ? 'it' : 'them'} once #${pr.number} is resolved, so the whole stack is left up to date:`,
    ...upstack.map((item) => `- #${item.number}: head branch ${item.headRef}, based on ${item.baseRef}`),
    '',
    `${one ? 'Rebase its head branch' : 'In that order, rebase each head branch'} onto the updated tip of the branch it is based on, so it carries only its own commits.`,
    'Resolve any conflict that comes up on the way, run the relevant checks, and push with `--force-with-lease`.',
    'Do not change the base branch of any pull request, and do not merge or close one.',
    'If a branch cannot be restacked cleanly, stop there, leave it and the branches above it as they are, and say which ones are left.',
  ]
}

/** The pull request and the issues it is linked to. */
function about(pr: PullRequest): string[] {
  const issues = pr.linearIssues.map(issueLine)
  return [
    'Pull request:',
    `- #${pr.number} in ${pr.repo}: ${pr.title}`,
    `- ${pr.url}`,
    `- Head branch ${pr.headRef}, base branch ${pr.baseRef}`,
    ...(issues.length ? ['', 'Linked issues:', ...issues] : []),
  ]
}

/** The pull request, and where the agent pushes its work. */
function context(pr: PullRequest, upstack: PullRequest[] = []): string[] {
  return [
    ...about(pr),
    '',
    upstack.length
      ? `Work on the existing head branches named above (${pr.headRef} first) and push only to them.`
      : `Work on the pull request's existing head branch (${pr.headRef}) and push any commits there.`,
    'Do not create a separate pull request.',
  ]
}

function issueLine(issue: LinearIssue): string {
  return `- ${issue.identifier}${issue.title ? `: ${issue.title}` : ''}${issue.url ? ` (${issue.url})` : ''}`
}

function headline(prompt: string): string {
  const line = prompt.trim().split('\n')[0]!.trim()
  return line.length > 60 ? `${line.slice(0, 59)}…` : line
}
