import type { StepKind, Transcript, TranscriptItem } from '../shared/transcript.ts'

// What was said in the demo's T3 Code threads, as `/api/agents/session` gives it.

type Said = ['user' | 'agent', string] | [StepKind, string]

const TALKS: Record<string, Said[]> = {
  'demo-ledger': [
    ['user', 'Let people import ledger entries from a CSV. Start with the parser and tests for it, then the upload page.'],
    ['agent', 'I’ll read how entries are made by hand first, so that the import goes through the same checks.'],
    ['read', 'Reading `entries.ts`'],
    ['read', 'Reading `entries.test.ts`'],
    ['search', 'Searching for `createEntry`'],
    [
      'agent',
      'Entries are checked in one place, `createEntry`, so the import can use it as it is. The plan:\n\n1. `parseLedger` turns a file into rows, and says which line is wrong when one is.\n2. Every row is checked before any is saved.\n3. The page shows the rows for a last look, then saves them.',
    ],
    ['edit', 'Editing `parse-ledger.ts`'],
    ['edit', 'Editing `parse-ledger.test.ts`'],
    ['run', 'Running `npm test -- parse-ledger`'],
    ['edit', 'Editing `parse-ledger.ts`'],
    ['run', 'Running `npm test -- parse-ledger`'],
    ['agent', 'The parser reads the sample file, and its 14 tests pass. One thing in the sample needs a decision before I go on.'],
  ],
  'demo-confirmation': [
    ['user', 'Answer the review on the confirmation page.'],
    ['read', 'Reading `confirmation.tsx`'],
    ['run', 'Running `gh pr view --comments`'],
    ['agent', 'There are two comments: the order number is missing from the page, and the total wraps on a narrow screen.'],
    ['edit', 'Editing `confirmation.tsx`'],
    ['edit', 'Editing `confirmation.css`'],
    ['run', 'Running `npm run typecheck`'],
    ['agent', 'The order number is there now. Checking it on a narrow screen.'],
  ],
  'demo-watch': [
    ['user', 'See this through review. Fix what comes up, and leave the merge to me.'],
    ['run', 'Running `gh pr checks`'],
    ['agent', 'The checks are green. Waiting for a review.'],
  ],
  'agent-conflict-1290': [
    ['user', 'Resolve the merge conflict on this pull request’s branch.'],
    ['run', 'Running `git merge origin/main`'],
    ['read', 'Reading `usage.ts`'],
    ['agent', 'The only conflict is in `usage.ts`, where both sides renamed the same function.'],
  ],
  'agent-ci-806': [
    ['user', 'Find why CI fails on this pull request, and fix it.'],
    ['run', 'Running `gh run view --log-failed`'],
    ['read', 'Reading `card-form.tsx`'],
    ['agent', 'The lint job fails on an unused import in the card form. Removing it, then running lint again.'],
  ],
}

export function demoTranscript(threadId: string): Transcript | null {
  const talk = TALKS[threadId]
  if (!talk) return null
  const items = talk.map(([who, text], at): TranscriptItem => {
    const place = { id: `${threadId}-${at}`, at, text }
    return who === 'user' || who === 'agent' ? { ...place, type: who, cut: false } : { ...place, type: 'step', kind: who }
  })
  return { items, earlier: null, ended: null }
}
