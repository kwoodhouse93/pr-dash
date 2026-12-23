import { afterEach, describe, expect, it, vi } from 'vitest'
import { askCost, heaviestSpends } from '../src/shared/budget.ts'
import { graphql } from '../src/server/github-client.ts'
import { keepSpending, recentSpending } from '../src/server/github-spend.ts'
import { MINUTES_KEPT_MS, openHistory } from '../src/server/history.ts'

const HOUR = 60 * 60 * 1000

function answer(cost: number | null, used: number, resetAt: number) {
  return new Response(JSON.stringify({ data: { node: null, ...(cost == null ? {} : { rateLimit: { cost } }) } }), {
    headers: {
      'x-ratelimit-resource': 'graphql',
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': String(5000 - used),
      'x-ratelimit-reset': String(resetAt / 1000),
    },
  })
}

describe('what GraphQL queries cost', () => {
  afterEach(() => {
    keepSpending(null)
    vi.unstubAllGlobals()
  })

  it('asks a query for its cost and leaves a mutation as it is', () => {
    expect(askCost('\n  query Pulls($a: ID!) { node(id: $a) { id } }\n')).toEqual({
      name: 'Pulls',
      query: '\n  query Pulls($a: ID!) { node(id: $a) { id }  rateLimit { cost } }',
    })
    const mutation = 'mutation MarkReady($id: ID!) { x(id: $id) { id } }'
    expect(askCost(mutation)).toEqual({ name: 'MarkReady', query: mutation })
  })

  it('adds costs up by query within the hour GitHub counts them in', async () => {
    const history = openHistory(':memory:')
    keepSpending(history)
    const resetAt = Math.floor((Date.now() + HOUR / 2) / 1000) * 1000
    const later = resetAt + 9 * 60_000
    const answers = [answer(5, 100, resetAt), answer(2, 140, resetAt + 1000), answer(null, 141, resetAt), answer(3, 20, later)]
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answers.shift()),
    )
    await graphql('token', 'query Pulls { node { id } }')
    await graphql('token', 'query Pulls { node { id } }')
    await graphql('token', 'mutation MarkReady { node { id } }')
    await graphql('token', 'query States { node { id } }')
    expect(recentSpending()).toEqual([
      { resetAt: new Date(resetAt).toISOString(), limit: 5000, used: 141, queries: { Pulls: 7, MarkReady: 1 } },
      { resetAt: new Date(later).toISOString(), limit: 5000, used: 20, queries: { States: 3 } },
    ])
    history.tidy(later + MINUTES_KEPT_MS + 1)
    expect(history.spending(0)).toEqual([])
    history.close()
  })

  it('answers a query whose cost cannot be kept', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    keepSpending({
      spend() {
        throw new Error('disk full')
      },
      spending: () => [],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer(1, 1, Date.now() + HOUR)),
    )
    await expect(graphql('token', 'query Pulls { node { id } }')).resolves.toMatchObject({ node: null })
  })

  it('puts the heaviest finished hours first and leaves out one still open', () => {
    const spend = (hours: number, used: number) => ({ resetAt: new Date(hours * HOUR).toISOString(), limit: 5000, used, queries: {} })
    expect(heaviestSpends([spend(1, 10), spend(2, 4000), spend(3, 300), spend(9, 4900)], 5 * HOUR, 2).map((item) => item.used)).toEqual([4000, 300])
  })
})
