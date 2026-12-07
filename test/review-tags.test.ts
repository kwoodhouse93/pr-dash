import { describe, expect, it } from 'vitest'
import { checkTags } from '../src/web/table/review.tsx'

describe('approval check tags', () => {
  it('uses initials for several words and the first three letters of one', () => {
    expect(Object.fromEntries(checkTags(['Engineering review', 'Probation', 'security-sign-off']))).toEqual({
      'Engineering review': 'ER',
      Probation: 'PRO',
      'security-sign-off': 'SSO',
    })
  })

  it('numbers tags that would match, and gives a name seen twice one tag', () => {
    expect([...checkTags(['Engineering review', 'Eng Review', 'Engineering review']).values()]).toEqual(['ER', 'ER2'])
  })
})
