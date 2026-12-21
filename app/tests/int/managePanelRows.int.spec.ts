/**
 * Issue 958: the rows Manage's heavy panels read when they are opened, against a real database.
 *
 *   - "Documents without a lesson" (`readRemovedDocuments`): every repair case is found, including
 *     documents whose stored key only matches by derivation (the `ares:` prefix, a renumbered
 *     lesson's carried key, a legacy position-and-title key, a different sub-strand), and no healthy
 *     attachment is listed. ⚑ `attachmentNeedsRepair` is the rule: a SQL filter on the stored
 *     `lessonKey` would miss the derived matches below. Each panel reads only its own collection, and
 *     a Subject Administrator only their subject-grades.
 *   - "Delete individual versions" (`listCleanupCandidates`) and the count Manage shows the panel by
 *     (`countCleanupCandidates`) agree, for a Site Administrator and a Subject Administrator.
 */
import { readFile } from 'node:fs/promises'

import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { deletableVersionsWhere } from '../../src/access/versioning.js'
import { countCleanupCandidates, listCleanupCandidates } from '../../src/lib/cleanupCandidates.js'
import { findCleanupSeriesParents, findSeriesParents } from '../../src/lib/personalVersions.js'
import { readRemovedDocuments } from '../../src/lib/readRemovedDocuments.js'
import { deckSeries, planSeries } from '../../src/lib/versionSeries.js'
import type { LessonBundleVersion, User } from '../../src/payload-types.js'
import { drizzleOf } from '../helpers/db.js'
import { recoveryHarness } from '../helpers/editRecovery.js'
import {
  MARK,
  createVersionFixture,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures.js'

let fx: RoleFixture
const { poolReq: req } = recoveryHarness(() => fx)

const SUBSTRAND = '97.3'
const LESSON_ONE = `${MARK}L-ONE`
let planId: number
/** Deck title → id. */
const decks = new Map<string, number>()
const files = new Map<string, number>()

const legacyKey = (number: number, title: string) => `legacy:${JSON.stringify([number, title])}`

async function deck(
  title: string,
  lessonNumber: number,
  lessonKey?: string,
  substrandId = SUBSTRAND,
) {
  const created = await fx.payload.create({
    collection: 'decks',
    depth: 0,
    data: {
      lessonPlan: planId,
      subjectGrade: fx.subjectGrade.id,
      substrandId,
      lessonNumber,
      title: `${MARK}${title}`,
      importFingerprint: `${MARK}${title}`,
      ...(lessonKey ? { lessonKey } : {}),
    },
    overrideAccess: true,
  })
  decks.set(title, created.id)
  return created
}

/** The state a lesson removal leaves: the number gone, the key kept. Not writable through the API. */
const removeLesson = (table: 'decks' | 'supporting_files', id: number) =>
  drizzleOf(fx.payload).execute(
    sql`UPDATE ${sql.identifier(table)} SET lesson_number = NULL WHERE id = ${id}`,
  )

beforeAll(async () => {
  fx = await setupRoleFixture()
  const content = minimalBundleContent()
  const lesson = content.lessons[0]
  planId = (
    await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Removed documents plan`, subjectGrade: fx.subjectGrade.id },
      overrideAccess: true,
    })
  ).id
  // Lesson 1 has an ARES id, lesson 2 a key carried from a renumbered release, lesson 3 neither (its
  // key is derived from its position and title).
  const official = (await fx.payload.create({
    collection: 'lesson-bundle-versions',
    depth: 0,
    data: {
      ...content,
      meta: { ...content.meta, substrand_id: SUBSTRAND },
      lessonPlan: planId,
      subjectGrade: fx.subjectGrade.id,
      title: `${MARK}Removed documents plan`,
      semver: '1.0.0',
      lessons: [
        { ...lesson, number: 1, title: 'Cells', lessonId: LESSON_ONE },
        { ...lesson, number: 2, title: 'Tissues' },
        { ...lesson, number: 3, title: 'Organs' },
      ],
      lessonKeys: ['key:cells', 'carried:tissues'],
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
  await fx.payload.update({
    collection: 'lesson-plans',
    id: planId,
    data: { officialVersion: official.id },
    overrideAccess: true,
  })

  // Healthy: each finds exactly one lesson in the Official version. The stored numbers (11+) are
  // deliberately stale: only the key decides.
  await deck('ares key, renumbered', 11, `ares:${LESSON_ONE}`)
  await deck('ares key, other sub-strand', 12, `ares:${LESSON_ONE}`, '96.1')
  await deck('carried key', 13, 'carried:tissues')
  await deck('carried key, renumbered release', 14, 'carried:tissues', '96.2')
  await deck('derived legacy key', 15, legacyKey(3, 'Organs'))
  await deck('untracked', 16) // No lesson 16 in the Official version, so no key: never listed.
  // Need repair.
  const removed = await deck('lesson removed', 17, `ares:${LESSON_ONE}`)
  await removeLesson('decks', removed.id)
  await deck('ares lesson gone', 18, `ares:${MARK}L-GONE`)
  await deck('legacy lesson renamed', 19, legacyKey(2, 'Old title'))
  await deck('other sub-strand', 20, legacyKey(1, 'Cells'), '96.3')

  const pdf = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
  const file = async (title: string, lessonNumber: number) => {
    const created = await fx.payload.create({
      collection: 'supporting-files',
      context: { importingSupportingFiles: true },
      overrideAccess: true,
      depth: 0,
      data: { lessonPlan: planId, lessonNumber, title: `${MARK}${title}`, kind: 'quick-check' },
      file: { name: `${title}.pdf`, mimetype: 'application/pdf', data: pdf, size: pdf.length },
    })
    files.set(title, created.id)
    return created
  }
  await file('attached file', 1)
  const removedFile = await file('file lesson removed', 2)
  await removeLesson('supporting_files', removedFile.id)
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('Documents without a lesson', () => {
  const ours = (rows: Awaited<ReturnType<typeof readRemovedDocuments>>) =>
    rows.filter((row) => row.planId === planId)
  const titles = (rows: Awaited<ReturnType<typeof readRemovedDocuments>>) =>
    ours(rows)
      .map((row) => row.title.replace(MARK, ''))
      .sort()

  it('finds every document that needs repair, and no healthy one', async () => {
    const rows = await readRemovedDocuments(fx.payload, fx.users.siteAdmin, 'decks')
    expect(titles(rows)).toEqual(
      ['ares lesson gone', 'legacy lesson renamed', 'lesson removed', 'other sub-strand'].sort(),
    )
    const byTitle = new Map(ours(rows).map((row) => [row.title.replace(MARK, ''), row]))
    expect(byTitle.get('lesson removed')).toMatchObject({
      collection: 'decks',
      id: decks.get('lesson removed'),
      lessonRemoved: true,
      lessons: [
        { number: 1, title: 'Cells' },
        { number: 2, title: 'Tissues' },
        { number: 3, title: 'Organs' },
      ],
    })
    expect(byTitle.get('ares lesson gone')).toMatchObject({ lessonRemoved: false })
    expect(byTitle.get('ares lesson gone')!.lessons).toHaveLength(3)
    // A document from another sub-strand cannot be reattached to these lessons, only deleted.
    expect(byTitle.get('other sub-strand')).toMatchObject({ lessonRemoved: false, lessons: [] })
  })

  it('reads one kind per panel, or both', async () => {
    const files_ = await readRemovedDocuments(fx.payload, fx.users.siteAdmin, 'supporting-files')
    expect(titles(files_)).toEqual(['file lesson removed'])
    expect(ours(files_)[0]).toMatchObject({
      collection: 'supporting-files',
      id: files.get('file lesson removed'),
      lessonRemoved: true,
    })
    const both = await readRemovedDocuments(fx.payload, fx.users.siteAdmin)
    expect(titles(both)).toEqual(
      [
        'ares lesson gone',
        'file lesson removed',
        'legacy lesson renamed',
        'lesson removed',
        'other sub-strand',
      ].sort(),
    )
  })

  it('shows a Subject Administrator their subject-grades only, and nobody else anything', async () => {
    const own = await readRemovedDocuments(fx.payload, fx.users.subjectAdmin, 'decks')
    expect(titles(own)).toHaveLength(4)
    const otherGrade = await fx.payload.create({
      collection: 'subject-grades',
      data: { subject: fx.subject.id, grade: 11 },
      overrideAccess: true,
    })
    const elsewhere = {
      ...fx.users.subjectAdmin,
      assignments: [{ subjectGrade: otherGrade.id, role: 'subjectAdmin' }],
    } as User
    expect(ours(await readRemovedDocuments(fx.payload, elsewhere, 'decks'))).toEqual([])
    expect(await readRemovedDocuments(fx.payload, fx.users.editor, 'decks')).toEqual([])
    expect(await readRemovedDocuments(fx.payload, fx.users.teacher)).toEqual([])
  })
})

describe('Delete individual versions', () => {
  it.each([planSeries, deckSeries])(
    'lists exactly as many $label versions as Manage counts, without Officials',
    async (series) => {
      // Two saves on the fixture plan: one by the teacher with editing access, one by the Subject
      // Administrator. The fixture's Official 1.0.0 must never be listed.
      if (series === planSeries) {
        for (const authorId of [fx.users.editor.id, fx.users.subjectAdmin.id]) {
          await createVersionFixture(fx.payload, {
            planId: fx.plan.id,
            subjectGradeId: fx.subjectGrade.id,
            semver: `1.0.${authorId}`,
            authorId,
          })
        }
      }
      for (const user of [fx.users.siteAdmin, fx.users.subjectAdmin]) {
        const request = req()
        const rows = await listCleanupCandidates(request, user, series)
        const parents =
          user === fx.users.siteAdmin
            ? await findSeriesParents(request, user, series, {})
            : await findCleanupSeriesParents(request, user, series)
        expect(await countCleanupCandidates(request, user, series, parents)).toBe(rows.length)
        const officials = new Set(parents.map((parent) => parent.officialVersion))
        expect(rows.filter((row) => officials.has(row.id))).toEqual([])
        expect(rows.every((row) => row.canDelete && !row.isOfficial)).toBe(true)
        if (series === planSeries) {
          const fixtureRows = rows.filter((row) => row.lessonPlanId === fx.plan.id)
          expect(fixtureRows).toHaveLength(2)
          expect(fixtureRows.map((row) => row.authorName).sort()).toEqual(
            [fx.users.editor.name, fx.users.subjectAdmin.name].sort(),
          )
          expect(fixtureRows.every((row) => row.sgLabel === fx.subjectGrade.displayName)).toBe(true)
        }
      }
      // Nobody without a cleanup queue gets rows or a count.
      expect(deletableVersionsWhere(fx.users.teacher)).toBe(false)
      expect(await listCleanupCandidates(req(), fx.users.teacher, series)).toEqual([])
      expect(await listCleanupCandidates(req(), fx.users.editor, series)).toEqual([])
    },
    60_000,
  )
})
