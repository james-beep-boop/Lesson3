import { APIError } from 'payload'
import { describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import { checkOfficialDeckLinks } from '../../src/hooks/deckOfficialLinks'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

type Hook = Parameters<typeof checkOfficialDeckLinks>[0]
type Version = {
  id: number
  spec: unknown
  sourceVersion: number | null
  releaseFingerprint?: string | null
}

/** A stored pilot spec whose first slide links to `quiz`, with a title that can be edited. */
function spec(quiz: string, title = 'Cells') {
  const stored = storeDeckSpec(pilotDeckSpec()) as {
    lesson_title_short: string
    slides: { id: string; quiz_links?: { value: string }[] }[]
  }
  stored.slides.forEach((slide, index) => (slide.id = `slide-${index}`))
  stored.slides[0]!.quiz_links = [{ value: quiz }]
  stored.lesson_title_short = title
  return stored
}

/** Runs the hook for a PATCH that moves the deck's Official pointer from `current` to `next`. */
function move(versions: Version[], next: number, current: number | null) {
  const byId = new Map(versions.map((version) => [version.id, version]))
  const req = {
    user: { id: 1 },
    payload: { findByID: async ({ id }: { id: number }) => byId.get(id) ?? null },
  }
  return checkOfficialDeckLinks({
    data: { officialVersion: next },
    operation: 'update',
    originalDoc: { officialVersion: current },
    req,
  } as unknown as Hook)
}

const IMPORT = {
  id: 1,
  spec: spec('https://quiz.example/q1'),
  sourceVersion: null,
  releaseFingerprint: 'fp',
}

async function refusedWith(promise: ReturnType<typeof move>): Promise<string> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(APIError)
    return (error as APIError).message
  }
  throw new Error('The move was allowed')
}

describe('making a presentation version Official is checked against the current Official', () => {
  it('refuses a text-only edit of an older version whose quiz link differs from the current Official', async () => {
    // Version 2 changed the quiz link and was refused when promoted. Version 3 only edits its title.
    const versions = [
      IMPORT,
      { id: 2, spec: spec('https://quiz.example/q2'), sourceVersion: 1 },
      { id: 3, spec: spec('https://quiz.example/q2', 'Edited title'), sourceVersion: 2 },
    ]
    expect(await refusedWith(move(versions, 3, 1))).toContain("slide 1's quiz links")
  })

  it('refuses a text-only edit whose links match an older import but not the current Official', async () => {
    // The import links Q2. The current Official was changed to Q1 by an edit made before this rule.
    // Version 3 is a text-only edit of the import, so it matches the import, yet it would put Q2
    // back over the live Q1.
    const versions = [
      {
        id: 1,
        spec: spec('https://quiz.example/q2'),
        sourceVersion: null,
        releaseFingerprint: 'fp',
      },
      { id: 2, spec: spec('https://quiz.example/q1'), sourceVersion: 1 },
      { id: 3, spec: spec('https://quiz.example/q2', 'Edited title'), sourceVersion: 1 },
    ]
    expect(await refusedWith(move(versions, 3, 2))).toContain("slide 1's quiz links")
  })

  it('refuses a version whose links differ from the current Official even when they match the import', async () => {
    const versions = [
      IMPORT,
      { id: 2, spec: spec('https://quiz.example/q2'), sourceVersion: 1 },
      { id: 3, spec: spec('https://quiz.example/q1'), sourceVersion: 2 },
    ]
    expect(await refusedWith(move(versions, 3, 2))).toContain("slide 1's quiz links")
  })

  it('allows a words-only edit of the current Official, even when an older edit changed its link', async () => {
    const versions = [
      IMPORT,
      { id: 2, spec: spec('https://quiz.example/q2'), sourceVersion: 1 },
      { id: 3, spec: spec('https://quiz.example/q2', 'Edited title'), sourceVersion: 2 },
    ]
    await expect(move(versions, 3, 2)).resolves.toEqual({ officialVersion: 3 })
  })

  it('allows the first Official, since there is no current one to compare with', async () => {
    const versions = [IMPORT, { id: 2, spec: spec('https://quiz.example/q2'), sourceVersion: 1 }]
    await expect(move(versions, 2, null)).resolves.toEqual({ officialVersion: 2 })
  })

  it('allows an ARES import, whose structure is ARES own', async () => {
    const reimport = {
      id: 4,
      spec: spec('https://quiz.example/q2'),
      sourceVersion: null,
      releaseFingerprint: 'fp2',
    }
    await expect(move([IMPORT, reimport], 4, 1)).resolves.toEqual({ officialVersion: 4 })
  })

  it('does not look at versions when the pointer does not move', async () => {
    await expect(move([IMPORT], 1, 1)).resolves.toEqual({ officialVersion: 1 })
  })
})
