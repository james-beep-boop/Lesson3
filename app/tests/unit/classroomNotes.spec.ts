/**
 * A teacher's own notes beside the Official presentation (issue 1093, contract §6): the text is the
 * built PowerPoint's, the positions are the Official deck's, and nobody else's notes are returned.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'

import type { PayloadRequest } from 'payload'
import JSZip from 'jszip'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { deckVersionRenderer, getArtifact, deleteArtifact, consumeRateLimit } = vi.hoisted(() => ({
  deckVersionRenderer: vi.fn(),
  getArtifact: vi.fn(),
  deleteArtifact: vi.fn(),
  consumeRateLimit: vi.fn(),
}))
vi.mock('../../src/lib/rateLimit', () => ({ consumeRateLimit }))
vi.mock('next/server', () => ({ after: vi.fn() }))
vi.mock('../../src/lib/classroomContent', () => ({
  readClassroomUnits: async () => [unit],
  readClassroomDecks: async () => [
    { unit, deck: { id: 4, lessonNumber: 9 }, version: { id: 3, semver: '1.0.4' } },
  ],
}))
vi.mock('../../src/decks/renderVersion', async (load) => ({
  ...(await load<typeof import('../../src/decks/renderVersion')>()),
  deckVersionRenderer,
}))
vi.mock('../../src/generator/artifactCache', async (load) => ({
  ...(await load<typeof import('../../src/generator/artifactCache')>()),
  getArtifact,
  deleteArtifact,
}))

import { buildDeckWithChecks } from '../../src/decks'
import { classroomContentEndpoints } from '../../src/endpoints/classroomContent'
import { CLASSROOM_MY_NOTES_PATH } from '../../src/lib/classroomManager'
import { notesBesideOfficial, readBuiltSlides } from '../../src/lib/classroomNotes'
import { pilotV2, pilotV2Plan, stubArt } from '../helpers/pilotV2Fixture'

const unit = { plan: { id: 1, subjectGrade: 7 }, version: { id: 2 } }

/** Characters the builder escapes, and text that already looks escaped. */
const TRICKY = 'Is 5 < 6 & 7 > 2? Write "&lt;" and 😀 on the board.'
const build = (say: string) => {
  const spec = structuredClone(pilotV2[9].spec)
  spec.goals_notes.say = [say]
  return stubArt(spec).then(async (art) => ({
    spec,
    ...(await buildDeckWithChecks(spec, pilotV2Plan(), 9, art)),
  }))
}

describe('readBuiltSlides', () => {
  it('returns the notes the builder composed, line for line, and the PDF page of each slide', async () => {
    const { spec, pptx, checks } = await build(TRICKY)
    // Loaded after a build: `decks/index.ts` must patch the builder's modules before they load.
    const { composeNotes } = createRequire(import.meta.url)(
      join(process.cwd(), 'src/decks/vendor/generators/presentations/build_deck.js'),
    ) as { composeNotes: (notes: object, options: object) => string }
    const slides = await readBuiltSlides(pptx)
    const notes = slides.map((slide) => slide.notes)

    expect(notes).toContain(composeNotes(spec.goals_notes, { time: spec.goals_minutes }))
    expect(notes).toContain(composeNotes(spec.unit_map_notes, { time: spec.unit_map_minutes }))
    expect(notes.join('\n')).toContain(`\nSAY\n• ${TRICKY}\n`)
    expect(notes[0]).toMatch(/^PURPOSE OF THIS LESSON\n• /)
    expect(notes.every((text) => text.length > 0)).toBe(true)

    // Hidden teacher slides have no page, and the pages agree with the check positions.
    expect(slides[0]!.pdfPage).toBe(1)
    expect(slides.filter(({ pdfPage }) => pdfPage === null).map(({ notes }) => notes)).toEqual(
      notes.filter((text) => text.startsWith('TEACHER ONLY')),
    )
    expect(checks).not.toEqual([])
    for (const { slide, pdfPage } of checks) expect(slides[slide - 1]!.pdfPage).toBe(pdfPage)
  }, 60_000)
})

describe('notesBesideOfficial', () => {
  const deck = (semver: string, pages: (number | null)[], round = 1) => ({
    version: { semver, round },
    slides: pages.map((pdfPage, index) => ({ pdfPage, notes: `${semver} note ${index + 1}` })),
  })

  it.each([
    ['Official moved on', deck('1.0.4', [1, null]), deck('1.0.2', [1, null]), true],
    ['a new round moved on', deck('1.0.0', [1, null], 2), deck('1.0.2', [1, null]), true],
    ['the favorite is Official', deck('1.0.2', [1, null]), deck('1.0.2', [1, null]), false],
    ['the favorite is newer', deck('1.0.0', [1, null]), deck('1.0.2', [1, null]), false],
  ])('sets writtenForOlderVersion when %s', (_label, official, favorite, older) => {
    expect(notesBesideOfficial(official, favorite)).toEqual({
      officialVersion: official.version.semver,
      favoriteVersion: '1.0.2',
      writtenForOlderVersion: older,
      slides: [
        { slide: 1, pdfPage: 1, notes: '1.0.2 note 1' },
        { slide: 2, pdfPage: null, notes: '1.0.2 note 2' },
      ],
    })
  })

  it('keeps every favorite note, marked older, when the slide counts differ', () => {
    const longer = notesBesideOfficial(deck('1.0.0', [1, null]), deck('1.0.1', [1, 2, 3]))
    expect(longer.writtenForOlderVersion).toBe(true)
    expect(longer.slides.map(({ slide, pdfPage }) => [slide, pdfPage])).toEqual([
      [1, 1],
      [2, null],
      [3, null],
    ])
    const shorter = notesBesideOfficial(deck('1.0.0', [1, null, 2]), deck('1.0.1', [1, 2]))
    expect(shorter.writtenForOlderVersion).toBe(true)
    expect(shorter.slides).toHaveLength(2)
  })
})

describe('GET my-notes', () => {
  const find = vi.fn()
  /** The Official versions now, which a test can move while the notes are prepared. */
  let now: { plan: number; deck: number }
  beforeEach(() => {
    vi.clearAllMocks()
    now = { plan: 2, deck: 3 }
    consumeRateLimit.mockResolvedValue({ ok: true })
  })
  const ask = (role?: 'editor') => {
    const { handler } = classroomContentEndpoints.find(
      ({ path }) => path === CLASSROOM_MY_NOTES_PATH,
    )!
    return handler({
      user: {
        collection: 'users',
        id: 5,
        _verified: true,
        assignments: role ? [{ subjectGrade: 7, role }] : [],
      },
      headers: new Headers(),
      routeParams: { lessonId: 'lesson' },
      payload: {
        logger: { error: vi.fn(), warn: vi.fn() },
        find,
        findByID: async ({ collection, id }: { collection: string; id: number }) => {
          if (collection === 'lesson-plans') return { id, officialVersion: now.plan }
          if (collection === 'decks') return { id, officialVersion: now.deck }
          return { id, semver: '1.0.2' }
        },
      },
    } as unknown as PayloadRequest)
  }

  it('answers null without editing access, even with a star, and without a star', async () => {
    find.mockResolvedValue({ docs: [{ id: 1, deck: 4, deckVersion: 8 }] })
    const none = { lessonId: 'lesson', favoriteVersion: null }
    expect(await (await ask()).json()).toEqual(none)
    find.mockResolvedValue({ docs: [] })
    expect(await (await ask('editor')).json()).toEqual(none)
    expect(deckVersionRenderer).not.toHaveBeenCalled()
  })

  it('returns the caller’s favorite from the cached files, asking only for their own star', async () => {
    const [official, favorite] = await Promise.all([build('Official words.'), build('My words.')])
    find.mockResolvedValue({ docs: [{ id: 1, deck: 4, deckVersion: 8 }] })
    deckVersionRenderer.mockImplementation(async (_req, { version }) => ({
      pptxKey: String(version.id),
    }))
    getArtifact.mockImplementation(async (key) => (key === '3' ? official.pptx : favorite.pptx))

    const response = await ask('editor')
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(200)
    expect(body).toMatchObject({
      lessonId: 'lesson',
      officialVersion: '1.0.4',
      favoriteVersion: '1.0.2',
      writtenForOlderVersion: true,
    })
    expect(JSON.stringify(body.slides)).toContain('My words.')
    expect(JSON.stringify(body.slides)).not.toContain('Official words.')
    expect(find).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { user: { equals: 5 }, deck: { in: [4] } } }),
    )
  }, 60_000)

  it.each(['truncated ZIP', 'not a ZIP', 'a slide without notes', 'unreadable notes'])(
    'answers preparation_failed for a damaged cached file (%s), then builds it again',
    async (damage) => {
      const { pptx } = await build('My words.')
      const damaged = async () => {
        if (damage === 'truncated ZIP') return pptx.subarray(0, pptx.length / 2)
        if (damage === 'not a ZIP') return Buffer.from('damaged')
        const zip = await JSZip.loadAsync(pptx)
        const part = 'ppt/notesSlides/notesSlide1.xml'
        if (damage === 'unreadable notes') zip.file(part, '<p:notes/>')
        else zip.remove(part)
        return zip.generateAsync({ type: 'nodebuffer' })
      }
      const cache = new Map([
        ['3', pptx],
        ['8', await damaged()],
      ])
      find.mockResolvedValue({ docs: [{ id: 1, deck: 4, deckVersion: 8 }] })
      getArtifact.mockImplementation(async (key) => cache.get(key) ?? null)
      deleteArtifact.mockImplementation(async (key) => void cache.delete(key))
      deckVersionRenderer.mockImplementation(async (_req, { version }) => ({
        pptxKey: String(version.id),
        file: async () => cache.get(String(version.id)) ?? pptx,
      }))

      const failed = await ask('editor')
      expect(failed.status).toBe(503)
      expect(failed.headers.get('retry-after')).toBe('60')
      expect(await failed.json()).toEqual({ error: 'preparation_failed' })
      expect([...cache.keys()]).toEqual(['3'])

      expect((await ask('editor')).status).toBe(200)
    },
    60_000,
  )

  it.each(['deck', 'plan'] as const)(
    'asks for another try when the Official %s moved while the notes were prepared',
    async (moved) => {
      const { pptx } = await build('My words.')
      find.mockResolvedValue({ docs: [{ id: 1, deck: 4, deckVersion: 8 }] })
      getArtifact.mockResolvedValue(null)
      deckVersionRenderer.mockImplementation(async (_req, { version }) => ({
        pptxKey: String(version.id),
        file: async () => {
          now[moved] = 99
          return pptx
        },
      }))

      const response = await ask('editor')
      expect(response.status).toBe(503)
      expect(response.headers.get('retry-after')).toBe('20')
      expect(await response.json()).toEqual({ error: 'busy' })
    },
    60_000,
  )
})
