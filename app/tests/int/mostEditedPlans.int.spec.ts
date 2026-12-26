/**
 * Most edited for lesson plans (issue 1296) on the real database: what a save records, the backfill of
 * the versions saved before that, and the counts. Slides: `mostEdited.int.spec.ts`. Comparing two
 * versions: `tests/unit/planChange.spec.ts`. Endpoint refusals: `tests/http/mostEdited.http.spec.ts`.
 */
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { LessonBundleVersions } from '../../src/collections/LessonBundleVersions'
import { recentlyDeletedEndpoints } from '../../src/endpoints/recentlyDeleted'
import type { SearchParams } from '../../src/lib/countedLists'
import { listDeletedItems } from '../../src/lib/deletedItems'
import { EDITED_PLAN_PARTS, editedView, readMostEdited } from '../../src/lib/mostEdited'
import { mostEditedCsv } from '../../src/lib/mostEditedCsv'
import { relId } from '../../src/lib/relId'
import { rowsOf } from '../../src/lib/txDb'
import { backfillPlanChanges } from '../../src/migrations/20261226_213021_plan_saved_changes'
import type { LessonBundleVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'

let fx: RoleFixture
let payload: Payload

const TITLE = `${MARK}Lesson One`
/** The key of the fixture's lesson, which has no ARES ID, and the ID one release gives it. */
const LOCAL_KEY = `legacy:${JSON.stringify([1, TITLE])}`
const LESSON_ID = `${MARK}lesson-1`
const fingerprint = (name: string) => `ares-content-v1:sha256:${MARK}${name}`

type Lesson = NonNullable<LessonBundleVersion['lessons']>[number]
type Data = Partial<LessonBundleVersion>

const newPlan = async (name: string) =>
  (
    await payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}${name}`, subjectGrade: fx.subjectGrade.id },
    })
  ).id

/** The fixture's content, with `lesson` over its one lesson and `more` over the rest. */
const content = (lesson: Partial<Lesson> = {}, more: Data = {}): Data => {
  const { lessons, ...rest } = minimalBundleContent()
  return { ...rest, lessons: [{ ...lessons[0], ...lesson }], ...more } as Data
}
const withMoves = (teacherMoves: string): Partial<Lesson> => ({
  framework: [{ ...minimalBundleContent().lessons[0]!.framework[0]!, teacherMoves }] as never,
})

/** A stored version, as the system writes one. */
const newVersion = async (lessonPlan: number, semver: string, data: Data = {}) =>
  (
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        lessonPlan,
        subjectGrade: fx.subjectGrade.id,
        semver,
        title: `${MARK}Version ${semver}`,
        ...content(),
        ...data,
      } as never,
    })
  ).id
/** A version an ARES upload made. */
async function newImport(lessonPlan: number, semver: string, name: string, data: Data = {}) {
  const id = await newVersion(lessonPlan, semver, data)
  await drizzleOf(payload).execute(
    sql`UPDATE lesson_bundle_versions SET release_fingerprint = ${fingerprint(name)} WHERE id = ${id}`,
  )
  return id
}

const stored = (id: number) =>
  payload.findByID({
    collection: 'lesson-bundle-versions',
    id,
    depth: 0,
    showHiddenFields: true,
  }) as Promise<LessonBundleVersion>

/** Save as new version through the real endpoint: `edit` changes the document, `form` adds parts. */
async function save(
  role: RoleKey,
  sourceId: number,
  edit: (source: LessonBundleVersion) => object,
  form: [string, string][] = [],
) {
  const source = await stored(sourceId)
  const body = new FormData()
  body.set('data', JSON.stringify({ ...source, ...edit(source) }))
  for (const [name, value] of form) body.append(name, value)
  const endpoint = (LessonBundleVersions.endpoints || []).find(
    ({ path }) => path === '/:id/save-as-new',
  )!
  const req = await createLocalReq({ user: { ...fx.users[role], collection: 'users' } }, payload)
  Object.assign(req, {
    headers: new Headers(),
    routeParams: { id: String(sourceId) },
    query: {},
    formData: async () => body,
  })
  const response = await endpoint.handler(req)
  const result = await response.json()
  expect(response.status, JSON.stringify(result)).toBe(200)
  return stored(result.id)
}
const movesTo = (teacherMoves: string) => (source: LessonBundleVersion) => ({
  lessons: source.lessons!.map((lesson) => ({
    ...lesson,
    framework: lesson.framework!.map((row) => ({ ...row, teacherMoves })),
  })),
})

/** The change fields of a version, as this suite compares them. */
const change = (version: LessonBundleVersion) => ({
  parts: (version.changedParts ?? []).map(({ lessonKey, lessonNumber, part }) => [
    lessonKey ?? null,
    lessonNumber ?? null,
    part,
  ]),
  release: version.releaseBase ?? null,
  tags: version.changeTags ?? [],
  note: version.changeNote ?? null,
})

/** The lesson plan rows of the fixture's subject, all time. */
const read = async (params: SearchParams = {}, role: RoleKey = 'teacher') =>
  (await readMostEdited(
    payload,
    fx.users[role],
    EDITED_PLAN_PARTS,
    editedView({ period: 'all', subject: String(fx.subject.id), ...params }),
  ))!
/** The rows of `plan`, each as its part and release, different teachers, edits. */
const counts = async (plan: number, params: SearchParams = {}) =>
  (await read(params)).rows
    .filter(({ item }) => item.parent === plan)
    .map(({ label, teachers, edits }) => [label.split(' · ').slice(3).join(' · '), teachers, edits])

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
}, 60_000)

describe('what a save records', () => {
  it('the changed parts, the release and the reason, never what the request says they are', async () => {
    const plan = await newPlan('Save plan')
    const imported = await newImport(plan, '1.0.0', 'save')
    const first = await save(
      'editor',
      imported,
      (source) => ({
        ...movesTo('Ask why.')(source),
        // Forged in the document and as form fields: none of it is taken.
        changedParts: [{ lessonKey: 'forged', lessonNumber: 9, part: 'summaryTable' }],
        changeLessonKeys: ['forged'],
        releaseBase: 999,
        changeTags: ['idea'],
        changeNote: 'Forged',
      }),
      [
        ['changedParts', JSON.stringify([{ part: 'unit' }])],
        ['releaseBase', '999'],
        ['changeTags', 'unclear'],
        ['changeNote', ' The step was missing. '],
      ],
    )
    expect(change(first)).toEqual({
      parts: [[LOCAL_KEY, 1, 'Predict Phase']],
      release: imported,
      tags: ['unclear'],
      note: 'The step was missing.',
    })
    expect(first.changeLessonKeys).toEqual([LOCAL_KEY])

    // Saved from that one, without a reason. Its reason and its parts are not copied.
    const second = await save('subjectAdmin', first.id, (source) => ({
      lessons: source.lessons!.map((lesson) => ({
        ...lesson,
        slo: { ...lesson.slo, skills: 'Draws the fixture.' },
      })),
      finalExplanation: { ...source.finalExplanation, instructions: 'Write one page.' },
    }))
    expect(change(second)).toEqual({
      parts: [
        [LOCAL_KEY, 1, 'slo'],
        [null, null, 'finalExplanation'],
      ],
      release: imported,
      tags: [],
      note: null,
    })
    // The import itself is not an edit.
    expect(change(await stored(imported))).toEqual({
      parts: [],
      release: null,
      tags: [],
      note: null,
    })
  }, 180_000)

  it('counts one lesson in one row after a new title, in a version from before lesson keys', async () => {
    const plan = await newPlan('Renamed plan')
    const imported = await newImport(plan, '1.0.0', 'renamed')
    // As the backfill leaves it: no lesson keys of its own, and its title would give another key.
    const renamed = await newVersion(plan, '1.0.1', {
      author: fx.users.editor.id,
      sourceVersion: imported,
      releaseBase: imported,
      changedParts: [{ lessonKey: LOCAL_KEY, lessonNumber: 1, part: 'Predict Phase' }],
      changeLessonKeys: [LOCAL_KEY],
      ...content({ title: `${MARK}Renamed lesson`, ...withMoves('Ask why.') }),
    })
    const again = await save('subjectAdmin', renamed, movesTo('Ask how.'))
    expect(change(again).parts).toEqual([[LOCAL_KEY, 1, 'Predict Phase']])
    expect(again.changeLessonKeys).toEqual([LOCAL_KEY])
    expect(await counts(plan)).toEqual([['Lesson 1 · Predict Phase · v1.0.0', 2, 2]])
  }, 120_000)

  it('counts a combination of two versions once, for the teacher who saved it', async () => {
    const plan = await newPlan('Combine plan')
    const imported = await newImport(plan, '1.0.0', 'combine')
    const other = await newVersion(plan, '1.0.1', { sourceVersion: imported })
    const combined = await save('editor', imported, movesTo('Take turns.'), [
      ['mergeParent', String(other)],
    ])
    expect(relId(combined.mergedFrom)).toBe(other)
    expect(change(combined).parts).toEqual([[LOCAL_KEY, 1, 'Predict Phase']])
    expect(await counts(plan)).toEqual([['Lesson 1 · Predict Phase · v1.0.0', 1, 1]])
  }, 120_000)
})

describe('the backfill', () => {
  it('fills the versions people saved before, and no import', async () => {
    const plan = await newPlan('Backfill plan')
    const author = fx.users.editor.id
    const imported = await newImport(plan, '1.0.0', 'backfill')
    const edited = content(withMoves('Ask why.'))
    const first = await newVersion(plan, '1.0.1', { author, sourceVersion: imported, ...edited })
    const second = await newVersion(plan, '1.0.2', {
      author,
      sourceVersion: first,
      ...content(withMoves('Ask why.'), { finalExplanation: { instructions: 'Write.' } }),
    })
    // Compared with the version it was saved from only, as a save does.
    const combined = await newVersion(plan, '1.0.3', {
      author,
      sourceVersion: second,
      mergedFrom: imported,
      ...content({ ...withMoves('Ask why.'), overview: 'Clearer.' }),
    })
    const release = await newImport(plan, '2.0.0', 'backfill-2', { sourceVersion: first })
    const ids = [imported, first, second, combined, release]
    const before = await Promise.all(ids.map(async (id) => (await stored(id)).updatedAt))

    // The backfill fills every version there is, so it runs in a transaction that is rolled back, on
    // tables emptied as the migration finds them.
    type Db = ReturnType<typeof drizzleOf>
    const rolledBack = new Error('rolled back')
    const db = drizzleOf(payload) as Db & {
      transaction: (run: (tx: Db) => Promise<void>) => Promise<void>
    }
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`DELETE FROM lesson_bundle_versions_changed_parts`)
        await tx.execute(sql`UPDATE lesson_bundle_versions SET release_base = NULL`)
        await backfillPlanChanges({ db: tx, payload, req: {} } as never)
        const rows = rowsOf(
          await tx.execute(sql`
            SELECT v.id, v.release_base,
                   (SELECT json_agg(json_build_array(c.lesson_key, c.lesson_number, c.part)
                                    ORDER BY c._order)
                      FROM lesson_bundle_versions_changed_parts c WHERE c._parent_id = v.id) AS parts
              FROM lesson_bundle_versions v WHERE v.lesson_plan_id = ${plan} ORDER BY v.id`),
        )
        expect(
          rows.map((row) => [
            Number(row.id),
            row.release_base == null ? null : Number(row.release_base),
            row.parts,
          ]),
        ).toEqual([
          [imported, null, null],
          [first, imported, [[LOCAL_KEY, 1, 'Predict Phase']]],
          [second, imported, [[null, null, 'finalExplanation']]],
          [
            combined,
            imported,
            [
              [LOCAL_KEY, 1, 'overview'],
              [null, null, 'finalExplanation'],
            ],
          ],
          [release, null, null],
        ])
        throw rolledBack
      }),
    ).rejects.toBe(rolledBack)
    expect(await Promise.all(ids.map(async (id) => (await stored(id)).updatedAt))).toEqual(before)
  }, 60_000)

  it('follows a version in Recently deleted, and fills it there, as a restore brings it back', async () => {
    const plan = await newPlan('Held plan')
    const author = fx.users.editor.id
    const imported = await newImport(plan, '1.0.0', 'held')
    const middle = await newVersion(plan, '1.0.1', {
      author,
      sourceVersion: imported,
      ...content({ title: `${MARK}Renamed lesson` }),
    })
    const kept = await newVersion(plan, '1.0.2', {
      author,
      sourceVersion: middle,
      ...content({ title: `${MARK}Renamed lesson`, ...withMoves('Ask why.') }),
    })
    const caller = () =>
      createLocalReq({ user: { ...fx.users.siteAdmin, collection: 'users' } }, payload)
    await payload.delete({
      collection: 'lesson-bundle-versions',
      id: middle,
      req: await caller(),
    })
    expect((await stored(kept)).sourceVersion ?? null).toBeNull()

    type Db = ReturnType<typeof drizzleOf>
    const db = drizzleOf(payload) as Db & {
      transaction: (run: (tx: Db) => Promise<void>) => Promise<void>
    }
    const rolledBack = new Error('rolled back')
    const middleHold = sql`kind = 'lesson-bundle-versions'
      AND snapshot -> 'lesson-bundle-versions' -> 0 ->> 'id' = ${String(middle)}`
    let filled: unknown
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`DELETE FROM lesson_bundle_versions_changed_parts`)
        await tx.execute(
          sql`DELETE FROM lesson_bundle_versions_texts WHERE path = 'changeLessonKeys'`,
        )
        await tx.execute(sql`UPDATE lesson_bundle_versions SET release_base = NULL`)
        await backfillPlanChanges({ db: tx, payload, req: {} } as never)
        const [live] = rowsOf(
          await tx.execute(sql`
            SELECT v.release_base, c.lesson_key, c.part, t.text AS kept_key
              FROM lesson_bundle_versions v
              JOIN lesson_bundle_versions_changed_parts c ON c._parent_id = v.id
              JOIN lesson_bundle_versions_texts t ON t.parent_id = v.id AND t.path = 'changeLessonKeys'
             WHERE v.id = ${kept}`),
        )
        expect({ ...live, release_base: Number(live!.release_base) }).toEqual({
          release_base: imported,
          lesson_key: LOCAL_KEY,
          part: 'Predict Phase',
          kept_key: LOCAL_KEY,
        })
        const [hold] = rowsOf(
          await tx.execute(sql`SELECT snapshot FROM recently_deleted WHERE ${middleHold}`),
        )
        filled = hold!.snapshot
        throw rolledBack
      }),
    ).rejects.toBe(rolledBack)

    // Restore the hold as the backfill filled it.
    await drizzleOf(payload).execute(
      sql`UPDATE recently_deleted SET snapshot = ${JSON.stringify(filled)}::jsonb WHERE ${middleHold}`,
    )
    const held = (await listDeletedItems(await caller())).find(
      ({ title, version }) => title === `${MARK}Version 1.0.1` && version === '1.0.1',
    )
    const req = await caller()
    req.routeParams = { id: held!.id }
    expect((await recentlyDeletedEndpoints[1]!.handler(req)).status).toBe(200)
    const restored = await stored(middle)
    expect(change(restored)).toMatchObject({
      parts: [[LOCAL_KEY, 1, 'title']],
      release: imported,
    })
    expect(restored.changeLessonKeys).toEqual([LOCAL_KEY])
    expect(relId((await stored(kept)).sourceVersion)).toBe(middle)
  }, 120_000)

  it('writes what Payload reads back', async () => {
    const edited = await newVersion(await newPlan('Read plan'), '1.0.1')
    await drizzleOf(payload).execute(sql`
      INSERT INTO lesson_bundle_versions_changed_parts
        (_order, _parent_id, id, lesson_key, lesson_number, part)
      VALUES (1, ${edited}, gen_random_uuid()::text, 'a', 2, 'slo'),
             (2, ${edited}, gen_random_uuid()::text, NULL, NULL, 'unit')`)
    expect(change(await stored(edited)).parts).toEqual([
      ['a', 2, 'slo'],
      [null, null, 'unit'],
    ])
  })
})

describe('the counts', () => {
  /**
   * The counted plan's saved versions, in this order:
   *   editor        1.0.1  Predict Phase                         Unclear
   *   editor        1.0.2  Predict Phase, final explanation      Mistake, Unclear
   *   subjectAdmin  1.0.3  Predict Phase, by the lesson's new ID  Idea
   *   editor        1.0.4  Specific learning outcomes            no reason
   *   editor        2.0.1  Predict Phase                         no reason, based on the import 2.0.0
   */
  let plan: number
  const ARES_KEY = `ares:${LESSON_ID}`

  beforeAll(async () => {
    plan = await newPlan('Counted plan')
    const one = await newImport(plan, '1.0.0', 'one')
    // The second release gives the lesson its ARES ID, and keeps the key its edits were stored under.
    const two = await newImport(plan, '2.0.0', 'two', {
      sourceVersion: one,
      lessonKeys: [LOCAL_KEY],
      ...content({ lessonId: LESSON_ID }),
    })
    await payload.update({ collection: 'lesson-plans', id: plan, data: { officialVersion: two } })
    const edit = (
      semver: string,
      role: RoleKey,
      parts: [lessonKey: string | null, part: string][],
      changeTags: LessonBundleVersion['changeTags'] = [],
      releaseBase = one,
    ) =>
      newVersion(plan, semver, {
        author: fx.users[role].id,
        sourceVersion: releaseBase,
        changedParts: parts.map(([lessonKey, part]) => ({
          lessonKey,
          lessonNumber: lessonKey ? 1 : null,
          part,
        })),
        changeTags,
        changeNote: 'Only for readers of this version.',
        releaseBase,
      })
    await edit('1.0.1', 'editor', [[LOCAL_KEY, 'Predict Phase']], ['unclear'])
    await edit(
      '1.0.2',
      'editor',
      [
        [LOCAL_KEY, 'Predict Phase'],
        [null, 'finalExplanation'],
      ],
      ['mistake', 'unclear'],
    )
    await edit('1.0.3', 'subjectAdmin', [[ARES_KEY, 'Predict Phase']], ['idea'])
    await edit('1.0.4', 'editor', [[ARES_KEY, 'slo']])
    await edit('2.0.1', 'editor', [[ARES_KEY, 'Predict Phase']], [], two)
  }, 60_000)

  it('count one row for a part of a lesson, whichever of its keys an edit has, in one release', async () => {
    expect(await counts(plan)).toEqual([
      ['Lesson 1 · Predict Phase · v1.0.0', 2, 3],
      ['Lesson 1 · Predict Phase · v2.0.0', 1, 1],
      ['Lesson 1 · Specific learning outcomes · v1.0.0', 1, 1],
      ['Final explanation · v1.0.0', 1, 1],
    ])
  })

  it('count only the edits with the chosen reason, and each reason in its own column', async () => {
    expect(await counts(plan, { tag: 'mistake' })).toEqual([
      ['Lesson 1 · Predict Phase · v1.0.0', 1, 1],
      ['Final explanation · v1.0.0', 1, 1],
    ])
    expect(await counts(plan, { tag: 'too-long' })).toEqual([])
    const [row] = (await read()).rows.filter(({ item }) => item.parent === plan)
    expect(row!.tags).toEqual({ mistake: 1, unclear: 2, 'too-long': 0, idea: 1 })
  })

  it('link only a reader of the versions to them, by exactly the versions counted', async () => {
    const first = async (role: RoleKey) =>
      (await read({}, role)).rows.find(({ item }) => item.parent === plan)!
    expect((await first('teacher')).href).toBeNull()
    const { href, item, versions } = await first('editor')
    expect(href).toMatch(/^\/discuss\/most-edited\/versions\?plan=/)
    // The query of `discuss/most-edited/versions/page.tsx`, which reads as the reader.
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { id: { in: versions } },
      select: { semver: true },
      depth: 0,
      pagination: false,
      overrideAccess: false,
      user: fx.users.editor,
    })
    expect(docs.map(({ semver }) => semver).sort()).toEqual(['1.0.1', '1.0.2', '1.0.3'])
    // That page finds its row again by the row's own address.
    const again = await readMostEdited(
      payload,
      fx.users.editor,
      EDITED_PLAN_PARTS,
      editedView({ period: 'all' }),
      { item },
    )
    expect(again!.rows.map((row) => [row.item, row.edits])).toEqual([[item, versions.length]])
  })

  it('are in the CSV file, with the lesson named and no note', async () => {
    const csv = await mostEditedCsv(
      payload,
      fx.users.siteAdmin,
      editedView({ period: 'all', subject: String(fx.subject.id) }),
      { name: null, code: null },
    )
    const line = (end: string) => csv.split('\r\n').find((row) => row.includes(end))
    expect(line(`,${fingerprint('one')},,Predict Phase,2,3,1,2,0,1,`)).toMatch(
      new RegExp(`^,,phase,.*,1,${TITLE},${LESSON_ID},,ares-content-v1:`),
    )
    expect(line(`,${fingerprint('one')},,Final explanation,1,1,1,1,0,0,`)).toMatch(
      /^,,plan part,.*,,,,,ares-content-v1:/,
    )
    expect(csv).not.toContain('Only for readers of this version.')
  })
})
