/**
 * "Your saved versions" (Proposal B, 2026-10-22) against a real database, through the PRODUCTION read
 * and row mapping (`listPersonalVersions`) with its exact `select` — Codex's condition on the plan.
 * Testing `canDeleteVersionDoc` with hand-built full documents would have missed the plan's P2: a
 * projection without `author` hides Delete on a teacher's own versions while administrators, who
 * pass on subject-grade alone, mask it.
 *
 *   P1  own versions only — another user's version in the same subject-grade is never listed
 *   P2  one Subject Administrator who administers B, edits A and has lost C: scope controls reads and actions
 *   P3  an own Official is listed, marked, not deletable, and still editable
 *   P4  a teacher with editing access may delete their own (the `author` projection, P2 of the review)
 *   P5  a Site Administrator sees their own saves, never the uploaded (authorless) versions
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { deletableVersionsWhere } from '../../src/access/versioning.js'
import { storeDeckSpec } from '../../src/decks/storage.js'
import { PREWARM_AFTER_COMMIT } from '../../src/jobs/prewarmDeckArtifacts.js'
import {
  findCleanupSeriesParents,
  findSeriesParents,
  findSeriesVersions,
  listPersonalVersions,
  seriesVersionRow,
} from '../../src/lib/personalVersions.js'
import { deckSeries, planSeries } from '../../src/lib/versionSeries.js'
import type { DeckVersion, SubjectGrade, User } from '../../src/payload-types.js'
import { recoveryHarness } from '../helpers/editRecovery.js'
import {
  MARK,
  createUserVerified,
  createVersionFixture,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures.js'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec.js'

let fx: RoleFixture
let sgB: SubjectGrade
let sgC: SubjectGrade
let planB: number
let planC: number
let admin: User

const { poolReq: req } = recoveryHarness(() => fx)

let semverSeq = 0
/** A saved version authored by `authorId`, as save-as-new stamps it. */
const saveAs = (authorId: number, planId: number, subjectGradeId: number) =>
  createVersionFixture(fx.payload, {
    planId,
    subjectGradeId,
    semver: `1.0.${++semverSeq}`,
    authorId,
  })

const rowFor = async (user: User, id: number) =>
  (await listPersonalVersions(req(), user)).find((r) => r.id === id)

beforeAll(async () => {
  fx = await setupRoleFixture()
  const sg = (grade: number) =>
    fx.payload.create({
      collection: 'subject-grades',
      data: { subject: fx.subject.id, grade },
      overrideAccess: true,
    }) as Promise<SubjectGrade>
  sgB = await sg(10)
  sgC = await sg(11)
  const plan = async (subjectGradeId: number, name: string) =>
    (
      await fx.payload.create({
        collection: 'lesson-plans',
        data: { title: `${MARK}${name}`, subjectGrade: subjectGradeId },
        overrideAccess: true,
      })
    ).id
  planB = await plan(sgB.id, 'Plan B')
  planC = await plan(sgC.id, 'Plan C')
  // Administers B, edits A (the fixture's subject-grade). Holds nothing in C: their versions there
  // were saved while they could, and the grant has since gone — keeping B and A so Manage stays theirs.
  admin = await createUserVerified(fx.payload, {
    name: `${MARK}scopedAdmin`,
    email: `${MARK.toLowerCase()}scoped_admin@example.com`,
    password: fx.password,
    assignments: [
      { subjectGrade: sgB.id, role: 'subjectAdmin' },
      { subjectGrade: fx.subjectGrade.id, role: 'editor' },
    ],
  })
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('listPersonalVersions', () => {
  it('P1: lists only the caller’s own versions, newest first', async () => {
    const mine = await saveAs(admin.id, fx.plan.id, fx.subjectGrade.id)
    const theirs = await saveAs(fx.users.editor.id, fx.plan.id, fx.subjectGrade.id)
    const newer = await saveAs(admin.id, fx.plan.id, fx.subjectGrade.id)
    const ids = (await listPersonalVersions(req(), admin)).map((r) => r.id)
    expect(ids).toContain(mine.id)
    expect(ids).not.toContain(theirs.id)
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(mine.id))
    expect((await listPersonalVersions(req(), fx.users.editor)).map((r) => r.id)).not.toContain(
      mine.id,
    )
  })

  it('P2: a Subject Administrator can edit in A and B and only read the Official in C', async () => {
    const inA = await saveAs(admin.id, fx.plan.id, fx.subjectGrade.id)
    const inB = await saveAs(admin.id, planB, sgB.id)
    const inC = await saveAs(admin.id, planC, sgC.id)
    const officialInC = await saveAs(admin.id, planC, sgC.id)
    await fx.payload.update({
      collection: 'lesson-plans',
      id: planC,
      data: { officialVersion: officialInC.id },
      overrideAccess: true,
    })

    expect(await rowFor(admin, inA.id)).toMatchObject({
      subjectGradeId: fx.subjectGrade.id,
      official: 'no',
      officialVersionId: fx.version.id,
      canDelete: true,
      canEdit: true,
    })
    // B has no Official yet: not Official, deletable, editable, nothing to compare against.
    expect(await rowFor(admin, inB.id)).toMatchObject({
      official: 'no',
      officialVersionId: null,
      canDelete: true,
      canEdit: true,
    })
    expect(await rowFor(admin, inC.id)).toBeUndefined()
    expect(await rowFor(admin, officialInC.id)).toMatchObject({
      subjectGradeId: sgC.id,
      official: 'yes',
      officialVersionId: null,
      canDelete: false,
      canEdit: false,
    })
  })

  it('P3: an own Official is listed and marked, never deletable, still editable', async () => {
    const official = await saveAs(admin.id, planB, sgB.id)
    await fx.payload.update({
      collection: 'lesson-plans',
      id: planB,
      data: { officialVersion: official.id },
      overrideAccess: true,
    })
    try {
      expect(await rowFor(admin, official.id)).toMatchObject({
        official: 'yes',
        canDelete: false,
        canEdit: true,
      })
    } finally {
      await fx.payload.update({
        collection: 'lesson-plans',
        id: planB,
        data: { officialVersion: null },
        overrideAccess: true,
      })
    }
  })

  it('P4: a teacher with editing access may delete their own version (author is projected)', async () => {
    const own = await saveAs(fx.users.editor.id, fx.plan.id, fx.subjectGrade.id)
    expect(await rowFor(fx.users.editor, own.id)).toMatchObject({
      official: 'no',
      canDelete: true,
      canEdit: true,
    })
  })

  it('P5: a Site Administrator sees their own saves and never the uploaded versions', async () => {
    const own = await saveAs(fx.users.siteAdmin.id, fx.plan.id, fx.subjectGrade.id)
    const ids = (await listPersonalVersions(req(), fx.users.siteAdmin)).map((r) => r.id)
    expect(ids).toContain(own.id)
    // The fixture's uploaded 1.0.0 has no author.
    expect(ids).not.toContain(fx.version.id)
  })

  it('a plain Teacher with no saves has an empty list', async () => {
    expect(await listPersonalVersions(req(), fx.users.teacher)).toEqual([])
  })
})

describe('Manage cleanup versions', () => {
  it.each([planSeries, deckSeries])(
    'filters Official $label versions before loading them and preserves the cleanup rows',
    async (series) => {
      const { payload } = fx
      const otherAuthor = fx.users.editor.id
      const makeVersions = async (lessonPlan: number, subjectGrade: number) => {
        const parent =
          series === planSeries
            ? lessonPlan
            : (
                await payload.create({
                  collection: 'decks',
                  data: {
                    lessonPlan,
                    subjectGrade,
                    lessonNumber: 1,
                    substrandId: '99.1',
                    title: `${MARK}Cleanup presentation`,
                    importFingerprint: 'cleanup-test',
                  },
                  overrideAccess: true,
                })
              ).id
        const save = (author: number) =>
          series === planSeries
            ? saveAs(author, lessonPlan, subjectGrade)
            : payload.create({
                collection: 'deck-versions',
                data: {
                  deck: parent,
                  subjectGrade,
                  author,
                  semver: `1.0.${++semverSeq}`,
                  spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
                },
                overrideAccess: true,
              })
        const official = await save(admin.id)
        await payload.update({
          collection: series.parent,
          id: parent,
          data: { officialVersion: official.id },
          context: { [PREWARM_AFTER_COMMIT]: true },
          overrideAccess: true,
        })
        const mine = await save(admin.id)
        const theirs = await save(otherAuthor)
        return { parent, official: official.id, mine: mine.id, theirs: theirs.id }
      }
      const a = await makeVersions(fx.plan.id, fx.subjectGrade.id) // Editing access only
      const b = await makeVersions(planB, sgB.id) // Subject administration
      const c = await makeVersions(planC, sgC.id) // Outside the subject administrator's scope
      const parentIds = [a.parent, b.parent, c.parent]
      const fixtureIds = [a, b, c].flatMap(({ official, mine, theirs }) => [official, mine, theirs])

      for (const [user, expected] of [
        [fx.users.siteAdmin, [a.mine, a.theirs, b.mine, b.theirs, c.mine, c.theirs]],
        [admin, [a.mine, b.mine, b.theirs]],
      ] as const) {
        const deletable = deletableVersionsWhere(user)
        if (deletable === false) throw new Error('Expected administrator cleanup access')
        const request = req()
        const where = { and: [deletable, { id: { in: fixtureIds } }] }
        const allParents = await findSeriesParents(request, user, series, { id: { in: parentIds } })
        const before = await findSeriesVersions(request, user, series, where)
        const parents =
          user === admin ? await findCleanupSeriesParents(request, user, series) : allParents
        const after = await findSeriesVersions(request, user, series, where, parents)

        // The unfiltered read contains these Officials, so the row projection alone would hide
        // a regression in the database filter.
        expect(before.map((version) => version.id)).toEqual(
          expect.arrayContaining([a.official, b.official]),
        )
        expect(after.map((version) => version.id).sort()).toEqual([...expected].sort())

        const cleanupRows = (versions: typeof before, parentDocs: typeof parents) =>
          versions
            .map((version) =>
              seriesVersionRow(
                user,
                version,
                parentDocs.find((parent) => parent.id === version.parentId),
              ),
            )
            .filter((row) => row.canDelete)
        expect(cleanupRows(after, parents)).toEqual(cleanupRows(before, allParents))
      }
    },
    60_000,
  )
})
