/**
 * Issue 1326: the Classroom Navigator list read every presentation's whole contents at once, for every
 * caller, and a few calls together ran the app out of memory. Runs the real endpoint over a faked
 * `payload`. The SQL itself runs in `tests/int/classroomContent.int.spec.ts`.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { PayloadRequest } from 'payload'
import { beforeEach, expect, it, vi } from 'vitest'

import { storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import { isolateArtifactCache } from '../helpers/offlineLinkExport'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

// Called once for each list worked out, and once for each presentation in it.
const { listed, preparedDeckChecks } = vi.hoisted(() => ({
  listed: vi.fn(async () => new Map()),
  preparedDeckChecks: vi.fn(),
}))
vi.mock('../../src/lib/catalogueDeliverables', () => ({ readCatalogueDeliverables: listed }))
vi.mock('../../src/decks/renderVersion', async (load) => {
  const real = await load<typeof import('../../src/decks/renderVersion')>()
  preparedDeckChecks.mockImplementation(real.preparedDeckChecks)
  return { ...real, preparedDeckChecks }
})
isolateArtifactCache()

const LESSONS = 20
const numbers = Array.from({ length: LESSONS }, (_, index) => index + 1)
const spec = storeDeckSpec(pilotDeckSpec())
const aids = storeDeckAids({ aids: [] })

type Row = { id: number; deck: number; semver: string; mark: string }
let versions: Row[]
/** Each lesson's Official presentation version. */
let official: Map<number, number>
let pictureMark: string
let pictureId: number
/** The version IDs of each read of whole presentations. */
let contentReads: number[][]
/** Runs once, in the middle of the next read of whole presentations. */
let duringRead: (() => void) | undefined
let failNext: boolean
/** A person with this ID may read only the first presentation. */
const LIMITED = 9

beforeEach(() => {
  // Every test has its own presentation IDs: the kept tags outlive a test.
  base += 1000
  versions = numbers.map((n) => ({ id: base + n, deck: base + n, semver: '1.0.0', mark: 'a' }))
  official = new Map(numbers.map((n) => [n, base + n]))
  pictureMark = 'a'
  pictureId = 1
  contentReads = []
  duringRead = undefined
  failNext = false
  listed.mockClear()
  preparedDeckChecks.mockClear()
})
let base = 0

type Find = {
  collection: string
  where: { and: [{ id: { in: number[] } }] }
  req: { user: { id: number } }
}
const payload = {
  logger: { error: vi.fn(), warn: vi.fn() },
  db: {
    drizzle: {
      execute: async (query: SQL) => {
        const { sql, params } = new PgDialect().sqlToQuery(query)
        if (sql.includes('jsonb_build_array')) {
          return { rows: [{ mark: [versions, [...official], pictureMark] }] }
        }
        if (sql.includes('FROM deck_versions v')) {
          return {
            rows: versions.filter(({ id }) => params.includes(id)).map((row) => ({ ...row })),
          }
        }
        if (sql.includes('FROM supporting_files f'))
          return { rows: [{ plan: 1, mark: pictureMark }] }
        throw new Error(`Unexpected query: ${sql}`)
      },
    },
  },
  find: async ({ collection, where, req }: Find) => {
    switch (collection) {
      case 'lesson-plans':
        if (failNext) {
          failNext = false
          throw new Error('The database went away')
        }
        return { docs: [{ id: 1, aresUnitId: 'U1', officialVersion: 2, subjectGrade: 9 }] }
      case 'lesson-bundle-versions':
        return {
          docs: [
            {
              id: 2,
              semver: '1.0.0',
              lessonPlan: 1,
              title: 'Cells',
              meta: { substrand_id: '1.2' },
              lessons: numbers.map((n) => ({ number: n, title: `L${n}`, lessonId: `L-${n}` })),
            },
          ],
        }
      case 'decks':
        return {
          docs: [...official.keys()]
            .filter((n) => req.user.id !== LIMITED || n === 1)
            .map((n) => ({
              id: base + n,
              lessonPlan: 1,
              lessonNumber: n,
              substrandId: '1.2',
              officialVersion: official.get(n),
            })),
        }
      case 'deck-versions': {
        const ids = where.and[0].id.in
        contentReads.push(ids)
        const docs = versions
          .filter(({ id }) => ids.includes(id))
          .map((row) => ({ ...row, createdAt: '2026-12-01T00:00:00.000Z', spec, ...aids }))
        duringRead?.()
        duringRead = undefined
        return { docs }
      }
      case 'supporting-files':
        return { docs: [{ id: pictureId }] }
      case 'subject-grades':
        return { docs: [{ id: 9, grade: 10, subject: { name: 'Biology' } }] }
      default:
        throw new Error(`Unexpected read: ${collection}`)
    }
  },
}

type Lesson = {
  lessonId: string
  presentation: { version: string; tag: string; ready: boolean; checks: object[] | null }
}
async function ask(user: object | null) {
  const { classroomContentEndpoints } = await import('../../src/endpoints/classroomContent')
  const { CLASSROOM_CURRENT_PATH } = await import('../../src/lib/classroomManager')
  const { handler } = classroomContentEndpoints.find(({ path }) => path === CLASSROOM_CURRENT_PATH)!
  return handler({
    user,
    headers: new Headers(),
    url: 'http://school.test/',
    payload,
  } as unknown as PayloadRequest)
}
const teacher = { collection: 'users', id: 1, _verified: true }
async function presentations(user: object = teacher) {
  const response = await ask(user)
  expect(response.status).toBe(200)
  const { units } = (await response.json()) as { units: { lessons: Lesson[] }[] }
  return units[0]!.lessons.map(({ presentation }) => presentation)
}

it('works the list out once for five callers together, reading a few presentations at a time', async () => {
  const people = [teacher, { ...teacher, id: 2, roles: ['siteAdmin'] }, teacher, teacher, teacher]
  const answers = await Promise.all(people.map(presentations))
  expect(new Set(answers[0]!.map(({ tag }) => tag)).size).toBe(LESSONS)
  for (const answer of answers) expect(answer).toEqual(answers[0])
  expect(Math.max(...contentReads.map((ids) => ids.length))).toBeLessThanOrEqual(8)
  expect(contentReads.flat().sort()).toEqual(versions.map(({ id }) => id).sort())
  expect(await presentations()).toEqual(answers[0])

  // One list, and one look at each presentation's prepared files, for all six calls.
  expect(listed).toHaveBeenCalledTimes(1)
  expect(preparedDeckChecks).toHaveBeenCalledTimes(LESSONS)
  expect(contentReads.flat()).toHaveLength(LESSONS)
})

it('never gives a caller the list of someone who may read more', async () => {
  const limited = { ...teacher, id: LIMITED }
  const [all, few] = await Promise.all([presentations(), presentations(limited)])
  expect(all.filter(Boolean)).toHaveLength(LESSONS)
  expect(few).toEqual([all[0], ...Array(LESSONS - 1).fill(null)])
  expect(await presentations()).toEqual(all)
})

it('follows a file that is prepared or removed', async () => {
  const { deleteArtifact, putArtifact } = await import('../../src/generator/artifactCache')
  // Folder times move in steps of a few milliseconds; a real list takes longer than one.
  const step = () => new Promise((resolve) => setTimeout(resolve, 20))
  expect((await presentations())[0]).toMatchObject({ ready: false, checks: null })
  const { pptxKey, pdfKey } = preparedDeckChecks.mock.calls[0]![1]
  const checks = [{ cfuId: 'C1', slide: 13, pdfPage: 10 }]
  await step()
  await putArtifact(pptxKey, Buffer.from('slides'), Buffer.from(JSON.stringify(checks)))
  await putArtifact(pdfKey, Buffer.from('pages'))
  expect((await presentations())[0]).toMatchObject({ ready: true, checks })
  await step()
  await deleteArtifact(pdfKey)
  expect((await presentations())[0]).toMatchObject({ ready: false, checks: null })
  // The contents were read for the first list only.
  expect(contentReads.flat()).toHaveLength(LESSONS)
})

it.each([
  ['one presentation is deleted', [1]],
  ['every presentation is deleted', numbers],
])('forgets the kept tags when %s', async (_, gone) => {
  await presentations()
  const all = new Map(official)
  gone.forEach((n) => official.delete(n))
  expect((await presentations()).filter(Boolean)).toHaveLength(LESSONS - gone.length)
  contentReads = []
  // Only a forgotten presentation has to be read again when the same row is back.
  official = all
  expect((await presentations()).filter(Boolean)).toHaveLength(LESSONS)
  expect(contentReads.flat().sort()).toEqual(gone.map((n) => base + n).sort())
})

it('answers a caller who is not signed in at once, and reads nothing for them', async () => {
  expect((await ask(null)).status).toBe(401)
  expect(contentReads).toEqual([])
})

it('gives the new Official version, and reads only that presentation again', async () => {
  const before = await presentations()
  contentReads = []
  const next = base + 500
  versions.push({ id: next, deck: base + 3, semver: '1.0.1', mark: 'a' })
  official.set(3, next)
  const after = await presentations()
  expect(after[2]).toMatchObject({ version: '1.0.1' })
  expect(after[2]!.tag).not.toBe(before[2]!.tag)
  expect(after.filter((_, index) => index !== 2)).toEqual(before.filter((_, index) => index !== 2))
  expect(contentReads).toEqual([[next]])
})

it('gives new tags when a picture changes', async () => {
  const before = await presentations()
  pictureId = 2
  pictureMark = 'b'
  const after = await presentations()
  after.forEach(({ tag }, index) => expect(tag).not.toBe(before[index]!.tag))
})

it('reads a presentation again when it changes under the same version ID', async () => {
  await presentations()
  contentReads = []
  versions[4]!.mark = 'b'
  await presentations()
  expect(contentReads).toEqual([[versions[4]!.id]])
})

it('reads a presentation again when it changed while it was being read', async () => {
  duringRead = () => (versions[0]!.mark = 'b')
  await presentations()
  contentReads = []
  await presentations()
  expect(contentReads).toEqual([[versions[0]!.id]])
})

it('leaves out a presentation whose version was replaced, though its tag was kept', async () => {
  await presentations()
  versions.shift()
  expect((await presentations())[0]).toBeNull()
})

it('goes on to the next caller after a list fails', async () => {
  failNext = true
  const [failed, next] = await Promise.allSettled([ask(teacher), ask(teacher)])
  expect(failed.status).toBe('rejected')
  expect(next.status).toBe('fulfilled')
})
