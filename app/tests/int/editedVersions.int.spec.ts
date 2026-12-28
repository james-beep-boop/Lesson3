/**
 * The pages of versions behind a Most edited row (issue 1362) on the real database: together they hold
 * exactly the rows, in the order, that v1.28's one read of all of them returned, for each kind of reader.
 *
 * Every version of a series changed the same part. Seven at a time were saved at the same moment, so a
 * page ends inside such a group. Every eleventh is one a teacher with editing access cannot open
 * (replaced, or in a grade they do not edit), except the first of those: it is Official, which everyone
 * can open.
 */
import { vi } from 'vitest'

vi.hoisted(() => {
  process.env.QUERY_COUNT = '1'
})

import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import type { PostTag } from '../../src/lib/discussionText'
import { readEditedVersions } from '../../src/lib/editedVersions'
import {
  EDITED_PLAN_PARTS,
  EDITED_SLIDES,
  editedView,
  readMostEdited,
} from '../../src/lib/mostEdited'
import { countQueries } from '../../src/lib/queryCount'
import { sqlIdList } from '../../src/lib/txDb'
import type { DeckVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const SAVED_TOGETHER = 7
const START = Date.parse('2026-06-01T08:00:00Z')

let fx: RoleFixture
let payload: Payload
let otherGrade: number

/** A series' versions, by id, lowest first. */
interface Fixture {
  parent: number
  release: number
  ids: number[]
  official: number
  hidden: number[]
}
const fixtures = new Map<string, Fixture>()

const SLIDES = { name: 'presentations', section: EDITED_SLIDES, part: 2, count: 109 }
const PLANS = {
  name: 'lesson plans',
  section: EDITED_PLAN_PARTS,
  part: 'finalExplanation',
  count: 60,
}

async function makeFixture({ name, section, count }: typeof SLIDES | typeof PLANS) {
  const db = drizzleOf(payload)
  const deck = section === EDITED_SLIDES
  const parent = deck
    ? (
        await payload.create({
          collection: 'decks',
          data: {
            title: `${MARK}Edited versions deck`,
            lessonPlan: fx.plan.id,
            subjectGrade: fx.subjectGrade.id,
            substrandId: fx.version.meta!.substrand_id!,
            lessonNumber: 1,
            importFingerprint: `${MARK}edited-versions`,
          },
        })
      ).id
    : (
        await payload.create({
          collection: 'lesson-plans',
          data: { title: `${MARK}Edited versions plan`, subjectGrade: fx.subjectGrade.id },
        })
      ).id
  const save = async (semver: string, change: object = {}) =>
    deck
      ? (
          await payload.create({
            collection: 'deck-versions',
            data: {
              deck: parent,
              subjectGrade: fx.subjectGrade.id,
              semver,
              spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
              ...change,
            },
          })
        ).id
      : (
          await payload.create({
            collection: 'lesson-bundle-versions',
            data: {
              ...minimalBundleContent(),
              title: `${MARK}Edited versions ${semver}`,
              lessonPlan: parent,
              subjectGrade: fx.subjectGrade.id,
              semver,
              ...change,
            } as never,
          })
        ).id

  const release = await save('1.0.0')
  const reasons: { changeTags: PostTag[]; changeNote?: string }[] = [
    { changeTags: ['unclear', 'mistake'], changeNote: 'The unit was wrong.' },
    { changeTags: ['idea'] },
    { changeTags: [] },
  ]
  // The last one's account was deleted.
  const authors = [fx.users.editor.id, fx.users.subjectAdmin.id, null]
  const ids: number[] = []
  for (let index = 0; index < count; index++) {
    ids.push(
      await save(`1.0.${index + 1}`, {
        author: authors[index % 3],
        sourceVersion: release,
        releaseBase: release,
        ...(deck ? { changedSlides: [2] } : { changedParts: [{ part: 'finalExplanation' }] }),
        ...reasons[index % 3],
      }),
    )
  }

  const table = sql.identifier(section.series.versionsTable)
  // The higher ids are the older saves, so the order by id alone is not the order by time.
  for (let at = 0; at < count; at += SAVED_TOGETHER) {
    const savedAt = new Date(START - at * 60_000).toISOString()
    await db.execute(sql`UPDATE ${table} SET created_at = ${savedAt}::timestamptz
      WHERE id IN (${sqlIdList(ids.slice(at, at + SAVED_TOGETHER))})`)
  }
  const [official, ...hidden] = ids.filter((_, index) => index % 11 === 5)
  await db.execute(
    sql`UPDATE ${sql.identifier(section.series.table)} SET official_version_id = ${official} WHERE id = ${parent}`,
  )
  const replaced = hidden.filter((_, index) => index % 2 === 0)
  const elsewhere = [official!, ...hidden.filter((_, index) => index % 2 === 1)]
  await db.execute(
    sql`UPDATE ${table} SET replaced_at = now() WHERE id IN (${sqlIdList(replaced)})`,
  )
  await db.execute(
    sql`UPDATE ${table} SET subject_grade_id = ${otherGrade} WHERE id IN (${sqlIdList(elsewhere)})`,
  )
  fixtures.set(name, { parent, release, ids, official: official!, hidden })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
  otherGrade = (
    await payload.create({
      collection: 'subject-grades',
      data: { subject: fx.subject.id, grade: 11 },
    })
  ).id
  for (const series of [SLIDES, PLANS]) await makeFixture(series)
}, 240_000)

afterAll(async () => {
  // In one statement each: the fixture's own teardown deletes versions one at a time.
  for (const { name, section } of [SLIDES, PLANS]) {
    const made = fixtures.get(name)
    if (made)
      await drizzleOf(payload).execute(
        sql`DELETE FROM ${sql.identifier(section.series.versionsTable)}
             WHERE ${sql.identifier(section.series.parentColumn)} = ${made.parent}`,
      )
  }
  await fx?.teardown()
}, 60_000)

describe.each([SLIDES, PLANS])('the versions behind a row, of $name', (series) => {
  const { section, part, name } = series
  const { versions: collection } = section.series

  /** The ids the page passes on: every version counted, whoever may open it. */
  const counted = async () => {
    const { parent, release } = fixtures.get(name)!
    const list = await readMostEdited(
      payload,
      fx.users.editor,
      section,
      editedView({ period: 'all' }),
      { item: { parent, release, lesson: null, part } },
    )
    return list!.rows[0]!.versions
  }
  const read = async (role: RoleKey, page: number) =>
    readEditedVersions(payload, fx.users[role], section.series, await counted(), page)

  /** v1.28's read of the page: Payload's, as the reader, with every row at once. */
  const before = async (role: RoleKey) => {
    const { docs } = await payload.find({
      collection,
      where: { id: { in: await counted() } },
      sort: ['-createdAt', '-id'],
      select: { semver: true, author: true, createdAt: true, changeTags: true, changeNote: true },
      populate: { users: { name: true } },
      depth: 1,
      pagination: false,
      overrideAccess: false,
      user: fx.users[role],
    })
    return docs.map((version) => ({
      id: version.id,
      semver: version.semver,
      author:
        version.author && typeof version.author === 'object'
          ? { id: version.author.id, name: version.author.name }
          : null,
      savedAt: Date.parse(version.createdAt),
      tags: version.changeTags ?? [],
      note: version.changeNote ?? null,
    }))
  }

  it.each(['editor', 'subjectAdmin', 'siteAdmin', 'teacher'] as const)(
    'are the rows v1.28 showed, over the pages: %s',
    async (role) => {
      const { ids, hidden, official } = fixtures.get(name)!
      const expected = {
        editor: ids.filter((id) => !hidden.includes(id)),
        subjectAdmin: ids.filter((id) => !hidden.includes(id)),
        // Replaced versions, and those of every grade.
        siteAdmin: ids,
        teacher: [official],
      }[role]
      const old = await before(role)
      expect(old.map(({ id }) => id).sort((a, b) => a - b)).toEqual(expected)

      const first = await read(role, 1)
      const pages = [first]
      for (let page = 2; page <= first.totalPages; page++) pages.push(await read(role, page))
      expect(pages.flatMap(({ versions }) => versions)).toEqual(old)
      // Counted and cut from what this reader can open, and nothing else.
      expect(pages.map(({ total }) => total)).toEqual(pages.map(() => expected.length))
      expect(pages.map(({ versions }) => versions.length)).toEqual(
        pages.map((_, index) => Math.min(50, expected.length - index * 50)),
      )
      expect(pages).toHaveLength(Math.ceil(expected.length / 50))
    },
  )

  it('are not the same for every reader, and a page ends between two saved at the same moment', async () => {
    const { ids, hidden } = fixtures.get(name)!
    // What makes the test above mean something.
    expect((await counted()).length).toBe(ids.length)
    for (const role of ['editor', 'siteAdmin'] as const) {
      const [first, second] = [await read(role, 1), await read(role, 2)]
      expect(first.versions.at(-1)!.savedAt).toBe(second.versions[0]!.savedAt)
      expect(first.versions.at(-1)!.id).toBeGreaterThan(second.versions[0]!.id)
    }
    for (const page of [1, 2]) {
      const shown = (await read('siteAdmin', page)).versions.map(({ id }) => id)
      expect(shown.some((id) => hidden.includes(id))).toBe(true)
    }
  })

  it('show the last page for a page past the end', async () => {
    const last = await read('editor', 2)
    expect(last).toMatchObject({ page: 2, totalPages: 2 })
    expect(await read('editor', 999)).toEqual(last)
  })

  it('are read without their content, in three queries, or two for a Site Administrator', async () => {
    const ids = await counted()
    const find = vi.spyOn(payload.db, 'find')
    try {
      for (const [role, expected] of [
        // The Official versions' ids, the ids this reader can open, and one page.
        ['editor', 3],
        ['siteAdmin', 2],
      ] as const) {
        const { queries } = await countQueries(() =>
          readEditedVersions(payload, fx.users[role], section.series, ids, 1),
        )
        expect(queries, role).toBe(expected)
      }
      // Payload's own read of a version is what assembles its content.
      const collections = () => find.mock.calls.map(([args]) => args.collection)
      expect(collections()).toEqual([section.series.parent])
      await before('siteAdmin')
      expect(collections()).toContain(collection)
    } finally {
      find.mockRestore()
    }
  })
})

it('gives nothing for no versions', async () => {
  expect(
    await readEditedVersions(payload, fx.users.siteAdmin, EDITED_SLIDES.series, [], 1),
  ).toEqual({ versions: [], page: 1, totalPages: 1, total: 0 })
})
