import type { Answers, Asked, StepKind, Transcript, TranscriptItem } from '../shared/transcript.ts'

// What was said in the demo's sessions, as `/api/agents/session` gives it.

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
    [
      'agent',
      'The checks are green. This is the last page as a guest sees it, for whoever reviews it:\n\n![The confirmation page after a guest checkout](/demo/confirmation.png)\n\nWaiting for a review.',
    ],
  ],
  'demo-rounding': [
    ['user', 'Two invoices for the same order differ by a penny. Why?'],
    ['search', 'Searching for `round(`'],
    ['read', 'Reading `invoice-total.ts`'],
    ['agent', 'One rounds each line and the other rounds the total. `invoiceTotal` should do the rounding for both.'],
  ],
  'demo-fonts': [
    ['user', 'Load the fonts from our own server, not from the font service.'],
    ['edit', 'Editing `fonts.css`'],
    ['agent', 'The fonts are copied over. Two pages still ask for the old address.'],
  ],
  'demo-seeds': [
    ['user', 'Seeding the test database is slow. Make it faster.'],
    ['read', 'Reading `seed.ts`'],
    ['edit', 'Editing `seed.ts`'],
    ['run', 'Running `npm run seed`'],
    ['agent', 'Seeding takes 4 seconds, down from 31. The rows go in together now.'],
  ],
  'demo-flaky': [
    ['user', 'The refund tests fail about one run in ten. Find out why, and say what you would change.'],
    ['search', 'Searching for `refund`'],
    ['read', 'Reading `refund.test.ts`'],
    ['run', 'Running `npm test -- refund --repeat 30`'],
    ['agent', 'They failed in 3 of 30 runs, each time in the last second of a minute. I’ll look at how the tests set the clock.'],
    ['read', 'Reading `clock.ts`'],
    [
      'agent',
      'Two tests make a refund and then read the time again to check it. When the minute turns over between the two, they differ.\n\nI would freeze the clock in `refund.test.ts`, as `invoice.test.ts` already does. Nothing in the refunds themselves is wrong.',
    ],
  ],
  'demo-search': [
    ['user', 'Searching for “recieved” finds nothing. Make search forgive a typo or two.'],
    ['search', 'Searching for `searchOrders`'],
    ['read', 'Reading `search.ts`'],
    ['read', 'Reading `search.test.ts`'],
    ['agent', 'Search matches whole words only. Postgres can rank by how alike two words are, so I’ll try that before adding anything new.'],
    ['edit', 'Editing `search.ts`'],
    ['edit', 'Editing `search.test.ts`'],
    ['run', 'Running `npm test -- search`'],
    ['agent', '“recieved” now finds “received”, and exact matches still come first. Checking how long it takes on a full table.'],
  ],
  demo77ci: [
    ['user', 'Find why CI fails on this pull request, and fix it.'],
    ['run', 'Running `gh run view --log-failed`'],
    ['edit', 'Editing `package-lock.json`'],
    ['agent', 'The image build failed on a stale lockfile. Regenerated it on Node 22 and pushed one commit.'],
  ],
  'agent-prompt-77': [
    ['user', 'Update the Dockerfiles that still pin Node 20.'],
    ['agent', 'Three images still pin Node 20: the worker, the scheduler and the one the tests run in.'],
    ['agent', 'Moved the three remaining images to Node 22 and pushed one commit.'],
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

const ended = new Map<string, 'finished' | 'cancelled'>([
  ['demo-rounding', 'finished'],
  ['demo-fonts', 'cancelled'],
  ['demo-seeds', 'finished'],
  ['demo-flaky', 'finished'],
  ['demo77ci', 'finished'],
  ['agent-prompt-77', 'finished'],
])

/** The one picture in the demo's conversations: a page an agent has just changed. */
export const DEMO_IMAGE = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" font-family="system-ui, sans-serif">
<rect width="400" height="300" fill="#f7f5f0"/><rect width="400" height="48" fill="#2f4a3c"/><text x="24" y="31" fill="#fff" font-size="17">Acme</text>
<text x="24" y="96" fill="#222" font-size="24" font-weight="600">Thank you for your order</text>
<text x="24" y="124" fill="#666" font-size="15">Order number A-20417</text>
<rect x="24" y="146" width="352" height="112" rx="10" fill="#fff" stroke="#ddd8cc"/>
<g fill="#444" font-size="15"><text x="42" y="177">Two mugs</text><text x="358" y="177" text-anchor="end">£24.00</text><text x="42" y="203">Delivery</text><text x="358" y="203" text-anchor="end">£3.50</text></g>
<g fill="#222" font-size="17" font-weight="600"><text x="42" y="238">Total</text><text x="358" y="238" text-anchor="end">£27.50</text></g></svg>`

export function demoStop(threadId: string): void {
  delete ASKS[threadId]
  ended.set(threadId, 'cancelled')
}

const ASKS: Record<string, Asked> = {
  'demo-ledger': {
    requestId: 'demo-dates',
    questions: [
      {
        id: 'dates',
        header: 'Dates',
        question: 'Two of the columns hold dates in different formats. Should I reject the file, or read both?',
        options: [
          { label: 'Read both', description: 'Works out the format of each column from its first rows.' },
          { label: 'Reject the file', description: 'Says which column is wrong, and saves nothing.' },
        ],
      },
    ],
  },
  'agent-conflict-1290': {
    requestId: 'demo-name',
    questions: [
      {
        id: 'name',
        header: 'Name',
        question: 'Both sides renamed `recordCall`. Which name should the counter keep?',
        options: [
          { label: 'trackCall', description: 'The name on main.' },
          { label: 'countCall', description: 'The name on your branch.' },
        ],
      },
    ],
  },
}

/** Whether a thread still waits for an answer. */
export const demoAsks = (threadId: string): boolean => threadId in ASKS

export function demoTranscript(threadId: string): Transcript | null {
  const talk = TALKS[threadId]
  if (!talk) return null
  const items = talk.map(([who, text], at): TranscriptItem => {
    const place = { id: `${threadId}-${at}`, at, text }
    return who === 'user' || who === 'agent' ? { ...place, type: who, cut: false } : { ...place, type: 'step', kind: who }
  })
  const asks = ASKS[threadId] ?? null
  return { items, earlier: null, ended: ended.get(threadId) ?? null, waiting: asks !== null, asks }
}

/** Puts what was sent in the thread, where it is kept until the demo stops. */
export function demoSay(threadId: string, text: string): void {
  ended.delete(threadId)
  TALKS[threadId]?.push(['user', text])
}

export function demoAnswer(threadId: string, answers: Answers): void {
  delete ASKS[threadId]
  demoSay(threadId, Object.values(answers).flat().join(', '))
}
