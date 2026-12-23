import type { GraphqlSpend } from '../shared/budget.ts'
import type { History } from './history.ts'

const SHOWN_MS = 24 * 60 * 60 * 1000

let store: Pick<History, 'spend' | 'spending'> | null = null

/** Says where spending is kept. Until then, and without a history, it is not counted. */
export function keepSpending(history: Pick<History, 'spend' | 'spending'> | null) {
  store = history
}

/** Counts what one query cost. Failing to must not fail the query. */
export function noteSpend(...spend: Parameters<History['spend']>) {
  try {
    store?.spend(...spend)
  } catch (error) {
    console.error('github: what a query cost could not be kept', error)
  }
}

/** The last day's spending, by the hour GitHub counts it in. */
export function recentSpending(now = Date.now()): GraphqlSpend[] {
  try {
    return store?.spending(now - SHOWN_MS) ?? []
  } catch (error) {
    console.error('github: spending could not be read', error)
    return []
  }
}
