import { PDFDocument } from 'pdf-lib'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { aresUploadRequest, fixtureDeck, importDeckFixture } from '../helpers/aresUpload'
/**
 * Issue 656: "Show real slide" (POST /api/deck-versions/:id/real-slide) and the fit check on saving a
 * presentation, over the wire against the running app and its PDF converter.
 */
import { storeDeckSpec } from '../../src/decks/storage'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { DeckVersion } from '../../src/payload-types'
import { MARK, setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'
import { libreOfficePdfText } from '../helpers/libreOfficePdfText'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const base = process.env.E2E_BASE_URL ?? 'http://app:3000'
const missing = 2_147_483_647
const roles: RoleKey[] = ['subjectAdmin', 'editor', 'teacher']
const tokens: Partial<Record<RoleKey, string>> = {}
const spec = pilotDeckSpec()
// A check for understanding is drawn with a fixed banner in place of its title.
const titled = spec.slides.findIndex((slide) => !slide.check_for_understanding)
const longTitle = Array.from({ length: 12 }, () => 'a very long slide title').join(' ')
const tooLong = `Slide ${titled + 1} · ${longTitle}: The title is too long for two lines.`

let fx: RoleFixture
let official: DeckVersion
let planId: number
let planVersionId: number

type Notes = { text: string; plain: boolean }[]
type RealSlide = { pdf: string | null; errors: Notes; warnings: Notes }

function wire(path: string, role?: RoleKey, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (role) headers.set('Authorization', `JWT ${tokens[role]}`)
  return fetch(`${base}/api/${path}`, { ...init, headers })
}

function post(path: string, role: RoleKey | undefined, data: unknown) {
  const body = new FormData()
  body.set('data', typeof data === 'string' ? data : JSON.stringify(data))
  return wire(path, role, { method: 'POST', body })
}

const realSlide = (id: number, role?: RoleKey, data: unknown = official, query = '') =>
  post(`deck-versions/${id}/real-slide${query}`, role, data)

async function body<T>(response: Response, status = 200): Promise<T> {
  const result = await response.json()
  expect(response.status, JSON.stringify(result)).toBe(status)
  return result as T
}

function withTitle(title: string): DeckVersion {
  const edited = structuredClone(official)
  edited.spec!.slides![titled]!.title = title
  return edited
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of roles) {
    const login = await body<{ token: string }>(
      await wire('users/login', undefined, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
      }),
    )
    tokens[role] = login.token
  }
  // The pilot lesson plan, so the slides build as Mark's pilot does, with its pictures, and with ARES
  // IDs, which the builder needs (issue 712).
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Real slide plan`, subjectGrade: fx.subjectGrade.id },
  })
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle(withAresIds(pilotBundle)),
      title: `${MARK}Real slide plan v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
  })
  planId = plan.id
  planVersionId = planVersion.id
  const receipt = await importDeckFixture(
    aresUploadRequest(base, { Authorization: `JWT ${tokens.subjectAdmin}` }),
    [await deckUploadZip({ 1: spec })],
    plan.id,
  )
  expect(receipt.imported).toContain(receipt.rows.find(({ kind }) => kind === 'lesson-deck')?.id)
  const deck = await fixtureDeck(fx.payload, plan.id, 1)
  official = await body<DeckVersion>(
    await wire(`deck-versions/${Number(deck.officialVersion)}?depth=0`, 'editor'),
  )
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

it('requires sign-in and editing access, and names a missing version', async () => {
  expect((await realSlide(official.id)).status).toBe(401)
  expect((await realSlide(official.id, 'teacher')).status).toBe(403)
  expect((await realSlide(missing, 'editor')).status).toBe(404)
  expect((await realSlide(official.id, 'editor', official, '?slide=x')).status).toBe(400)
  expect((await realSlide(official.id, 'editor', official, '?slide=99')).status).toBe(400)
})

it('gives the lesson’s length to people who may edit the presentation', async () => {
  const length = (id: number, role?: RoleKey, query = '') =>
    wire(`deck-versions/${id}/lesson-minutes${query}`, role)
  expect((await length(official.id)).status).toBe(401)
  expect((await length(official.id, 'teacher')).status).toBe(403)
  expect((await length(missing, 'editor')).status).toBe(404)
  expect((await length(official.id, 'editor', '?planVersion=x')).status).toBe(400)
  expect((await length(official.id, 'editor', `?planVersion=${missing}`)).status).toBe(404)
  for (const query of ['', `?planVersion=${planVersionId}`]) {
    expect(await body(await length(official.id, 'editor', query))).toEqual({ minutes: 40 })
  }
})

it('requires sign-in to view a saved slide and hides missing or unreadable versions', async () => {
  const working = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: official.deck,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.9',
      // Start from the source spec so Payload allocates fresh IDs for its nested rows.
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  expect((await wire(`deck-versions/${official.id}/real-slide?slide=3`)).status).toBe(401)
  for (const id of [missing, working.id]) {
    expect((await wire(`deck-versions/${id}/real-slide?slide=3`, 'teacher')).status).toBe(404)
  }
})

it('serves the saved slide inline to a Teacher, using slide 1 when the number is out of range', async () => {
  for (const [requested, shown] of [
    [3, 3],
    [999, 1],
  ] as const) {
    const response = await wire(
      `deck-versions/${official.id}/real-slide?slide=${requested}`,
      'teacher',
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('content-disposition')).toBe(
      `inline; filename="slide-${shown}.pdf"`,
    )
    const pdf = await PDFDocument.load(await response.arrayBuffer())
    expect(pdf.getPageCount()).toBe(1)
    expect(libreOfficePdfText(pdf.getPage(0))).toContain(spec.slides[shown - 1]!.title)
  }
}, 180_000)

it('refuses an oversized body before building', async () => {
  const response = await realSlide(official.id, 'editor', 'x'.repeat(4_200_000))
  expect(response.status).toBe(413)
})

it('returns the chosen slide as one PDF page, with no builder errors for the pilot', async () => {
  const slideTitle = 'Cells in view'
  const result = await body<RealSlide>(
    await realSlide(official.id, 'editor', withTitle(slideTitle), `?slide=${titled}`),
  )
  expect(result.errors).toEqual([])
  const page = await PDFDocument.load(Buffer.from(result.pdf!, 'base64'))
  expect(page.getPageCount()).toBe(1)
  const { width, height } = page.getPage(0).getSize()
  expect(width / height).toBeCloseTo(16 / 9, 1)
  expect(libreOfficePdfText(page.getPage(0))).toContain(slideTitle)
  // About this lesson shows the title slide.
  const title = await body<RealSlide>(await realSlide(official.id, 'subjectAdmin'))
  const titlePdf = await PDFDocument.load(Buffer.from(title.pdf!, 'base64'))
  expect(titlePdf.getPageCount()).toBe(1)
  expect(libreOfficePdfText(titlePdf.getPage(0))).toContain(spec.lesson_title_short)
}, 120_000)

it('shows a far too long title in plain words and refuses to save it; a normal edit saves', async () => {
  const unsaved = withTitle(longTitle)
  const shown = await body<RealSlide>(
    await realSlide(official.id, 'editor', unsaved, `?slide=${titled}`),
  )
  expect(shown.errors).toContainEqual({ text: tooLong, plain: true })
  // The builder still draws the slide, so the teacher sees what is wrong.
  expect(shown.pdf).toBeTruthy()

  const refused = await body<{
    errors: { message: string; data: { errors: { message: string }[] } }[]
  }>(await post(`deck-versions/${official.id}/save-as-new`, 'editor', unsaved), 400)
  expect(refused.errors[0]!.data.errors.map(({ message }) => message)).toEqual([
    'Not saved. Fix these first, so the presentation can be downloaded:',
    tooLong,
  ])

  const saved = await body<{ id: number }>(
    await post(`deck-versions/${official.id}/save-as-new`, 'editor', withTitle('Cells up close')),
  )
  const stored = await body<DeckVersion>(await wire(`deck-versions/${saved.id}?depth=0`, 'editor'))
  expect(stored.spec?.slides?.[titled]?.title).toBe('Cells up close')
}, 120_000)

it('checks a save with the lesson plan version the editor shows, not an Official one without the lesson', async () => {
  // A newer Official version of the plan no longer holds this lesson; the editor was opened from the
  // retained one. Dropping a lesson would not do: lessons are renumbered from their order on save, so
  // Lesson 2 would become Lesson 1. A version of another sub-strand has none of this deck's lessons.
  const dropped = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      // Other IDs too: none of its lessons is this deck's lesson.
      ...rawToBundle(
        withAresIds({
          ...pilotBundle,
          META: { ...pilotBundle.META, substrand_id: `${pilotBundle.META.substrand_id}.9` },
        }),
      ),
      title: `${MARK}Real slide plan v1.1.0`,
      lessonPlan: planId,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.1.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: planId,
    data: { officialVersion: dropped.id },
  })
  try {
    const unsaved = withTitle(longTitle)
    const shown = await body<RealSlide>(
      await realSlide(
        official.id,
        'editor',
        unsaved,
        `?slide=${titled}&planVersion=${planVersionId}`,
      ),
    )
    expect(shown.errors).toContainEqual({ text: tooLong, plain: true })
    const refused = await body<{
      errors: { message: string; data: { errors: { message: string }[] } }[]
    }>(
      await post(
        `deck-versions/${official.id}/save-as-new?planVersion=${planVersionId}`,
        'editor',
        unsaved,
      ),
      400,
    )
    expect(refused.errors[0]!.data.errors.map(({ message }) => message)).toContain(tooLong)
    // A named version that cannot build the lesson is refused, not skipped.
    const missingLesson = await post(
      `deck-versions/${official.id}/save-as-new?planVersion=${dropped.id}`,
      'editor',
      unsaved,
    )
    expect(missingLesson.status).toBe(404)
    // The editor's lookup follows the save: no length for the current Official version, whose missing
    // lesson leaves a save unchecked, and the same refusal for a named one.
    const length = (query: string) =>
      wire(`deck-versions/${official.id}/lesson-minutes${query}`, 'editor')
    expect(await body(await length(''))).toEqual({ minutes: null })
    expect((await length(`?planVersion=${dropped.id}`)).status).toBe(404)
  } finally {
    await fx.payload.update({
      collection: 'lesson-plans',
      id: planId,
      data: { officialVersion: planVersionId },
    })
  }
}, 120_000)
