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

vi.mock('../../src/lib/catalogueDeliverables', () => ({
  readCatalogueDeliverables: async () => new Map(),
}))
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
let running: number
let mostRunning: number
/** Runs once, in the middle of the next read of whole presentations. */
let duringRead: (() => void) | undefined
let failNext: boolean

beforeEach(() => {
  // Every test has its own presentation IDs: the kept tags outlive a test.
  base += 1000
  versions = numbers.map((n) => ({ id: base + n, deck: base + n, semver: '1.0.0', mark: 'a' }))
  official = new Map(numbers.map((n) => [n, base + n]))
  pictureMark = 'a'
  pictureId = 1
  contentReads = []
  running = mostRunning = 0
  duringRead = undefined
  failNext = false
})
let base = 0

type Find = { collection: string; where: { and: [{ id: { in: number[] } }] } }
const payload = {
  logger: { error: vi.fn(), warn: vi.fn() },
  db: {
    drizzle: {
      execute: async (query: SQL) => {
        const { sql, params } = new PgDialect().sqlToQuery(query)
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
  find: async ({ collection, where }: Find) => {
    switch (collection) {
      case 'lesson-plans':
        // The list's first read: a second list must not start before the first has ended.
        mostRunning = Math.max(mostRunning, ++running)
        if (failNext) {
          failNext = false
          running--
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
          docs: numbers.map((n) => ({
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
        // The list's last read of the database.
        running--
        return { docs: [{ id: 9, grade: 10, subject: { name: 'Biology' } }] }
      default:
        throw new Error(`Unexpected read: ${collection}`)
    }
  },
}

type Lesson = { lessonId: string; presentation: { version: string; tag: string } }
async function ask(user: object | null = { collection: 'users', id: 1, _verified: true }) {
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
async function presentations() {
  const response = await ask()
  expect(response.status).toBe(200)
  const { units } = (await response.json()) as { units: { lessons: Lesson[] }[] }
  return units[0]!.lessons.map(({ presentation }) => presentation)
}

it('reads whole presentations a few at a time, once for five callers together', async () => {
  const answers = await Promise.all(Array.from({ length: 5 }, presentations))
  expect(new Set(answers[0]!.map(({ tag }) => tag)).size).toBe(LESSONS)
  for (const answer of answers) expect(answer).toEqual(answers[0])
  expect(Math.max(...contentReads.map((ids) => ids.length))).toBeLessThanOrEqual(8)
  expect(contentReads.flat().sort()).toEqual(versions.map(({ id }) => id).sort())
  expect(mostRunning).toBe(1)

  expect(await presentations()).toEqual(answers[0])
  expect(contentReads.flat()).toHaveLength(LESSONS)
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
  const [failed, next] = await Promise.allSettled([ask(), ask()])
  expect(failed.status).toBe('rejected')
  expect(next.status).toBe('fulfilled')
})
