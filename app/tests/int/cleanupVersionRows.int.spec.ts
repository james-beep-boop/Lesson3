/**
 * Issue 1046: "Delete individual versions" reads its versions with one SQL statement
 * (`readCleanupVersions`) instead of Payload's slow read. Against a real database, it must return
 * exactly what the Payload read it replaced returns (`findSeriesVersions` with the caller's access,
 * `deletableVersionsWhere` and the parent filter), in the same order and with the same row fields.
 *
 * Fixture, for plans and for presentations: in two subject-grades (A, which the fixture's Subject
 * Administrator administers and its teacher with editing access edits, and B, where they hold nothing)
 * one parent each with an Official version, a replaced version, the teacher's own save, the Subject
 * Administrator's save and an uploaded (authorless) version. A's parent is on round 2, so the
 * "Based on an older …" note is compared too.
 *
 * ⚑ COMPARED BEFORE THE `canDelete` FILTER. `listCleanupCandidates` drops rows that
 * `canDeleteVersionDoc` refuses, which would hide an Official or another subject-grade's row that the
 * SQL let through. So this compares the version rows themselves, and checks that the fixture really
 * holds the rows each filter must drop (so dropping the Official exclusion or the subject-grade limit
 * fails here).
 */
import { sql } from '@payloadcms/db-postgres'
import type { Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { isSiteAdmin } from '../../src/access/index.js'
import { deletableVersionsWhere } from '../../src/access/versioning.js'
import { storeDeckSpec } from '../../src/decks/storage.js'
import { PREWARM_AFTER_COMMIT } from '../../src/jobs/prewarmDeckArtifacts.js'
import { listCleanupCandidates } from '../../src/lib/cleanupCandidates.js'
import { readCleanupVersions } from '../../src/lib/cleanupVersionRows.js'
import {
  findCleanupSeriesParents,
  findSeriesParents,
  findSeriesVersions,
  seriesVersionRow,
  type SeriesVersion,
} from '../../src/lib/personalVersions.js'
import { deckSeries, planSeries, type VersionSeries } from '../../src/lib/versionSeries.js'
import type { DeckVersion, SubjectGrade, User } from '../../src/payload-types.js'
import { drizzleOf } from '../helpers/db.js'
import { recoveryHarness } from '../helpers/editRecovery.js'
import {
  MARK,
  createVersionFixture,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures.js'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec.js'

let fx: RoleFixture
let sgB: SubjectGrade
let planB: number
const { poolReq: req } = recoveryHarness(() => fx)

type Kind = 'official' | 'replaced' | 'editorOwn' | 'adminOwn' | 'uploaded'
type Fixture = { parent: number; ids: Record<Kind, number> }
const fixtures = new Map<VersionSeries, { a: Fixture; b: Fixture }>()
const approvedAt = '2026-12-27T10:00:00.000Z'

let semverSeq = 0

async function makeFixture(series: VersionSeries, planId: number, subjectGrade: number) {
  const { payload } = fx
  const parent =
    series === planSeries
      ? planId
      : (
          await payload.create({
            collection: 'decks',
            depth: 0,
            data: {
              lessonPlan: planId,
              subjectGrade,
              lessonNumber: 1,
              substrandId: '99.1',
              title: `${MARK}Cleanup presentation ${subjectGrade}`,
              importFingerprint: `${MARK}cleanup-${subjectGrade}`,
            },
            overrideAccess: true,
          })
        ).id
  const save = async (author?: number) => {
    const semver = `1.0.${++semverSeq}`
    const created =
      series === planSeries
        ? await createVersionFixture(payload, {
            planId,
            subjectGradeId: subjectGrade,
            semver,
            authorId: author,
          })
        : await payload.create({
            collection: 'deck-versions',
            depth: 0,
            data: {
              deck: parent,
              subjectGrade,
              ...(author != null ? { author } : {}),
              semver,
              spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
            },
            overrideAccess: true,
          })
    return created.id
  }
  const ids: Record<Kind, number> = {
    official: await save(fx.users.editor.id),
    replaced: await save(fx.users.editor.id),
    editorOwn: await save(fx.users.editor.id),
    adminOwn: await save(fx.users.subjectAdmin.id),
    uploaded: await save(),
  }
  await payload.update({
    collection: series.parent,
    id: parent,
    data: { officialVersion: ids.official },
    context: { [PREWARM_AFTER_COMMIT]: true },
    overrideAccess: true,
  })
  const db = drizzleOf(payload)
  const table = sql.identifier(series.versionsTable)
  await db.execute(sql`UPDATE ${table} SET replaced_at = NOW() WHERE id = ${ids.replaced}`)
  // Distinct save times, so the order is defined (Payload sorts by `createdAt` alone).
  for (const [index, id] of Object.values(ids).entries()) {
    await db.execute(
      sql`UPDATE ${table} SET created_at = TIMESTAMPTZ '2026-01-01T00:00:00Z' + ${`${id * 10 + index} seconds`}::interval WHERE id = ${id}`,
    )
  }
  return { parent, ids }
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  sgB = (await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 9 },
    overrideAccess: true,
  })) as SubjectGrade
  planB = (
    await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Cleanup plan B`, subjectGrade: sgB.id },
      overrideAccess: true,
    })
  ).id
  for (const series of [planSeries, deckSeries]) {
    const a = await makeFixture(series, fx.plan.id, fx.subjectGrade.id)
    const b = await makeFixture(series, planB, sgB.id)
    // A's parent moves to round 2: its round-1 saves get the "Based on an older …" note.
    await drizzleOf(fx.payload).execute(
      sql`UPDATE ${sql.identifier(series.table)} SET round = 2 WHERE id = ${a.parent}`,
    )
    await drizzleOf(fx.payload).execute(
      sql`UPDATE ${sql.identifier(series.versionsTable)}
        SET round = 2, curation_approved_at = ${approvedAt},
          curation_approved_by_id = ${fx.users.siteAdmin.id}
        WHERE id = ${a.ids.adminOwn}`,
    )
    fixtures.set(series, { a, b })
  }
}, 180_000)

afterAll(async () => {
  await fx?.teardown()
})

/**
 * The Payload read `listCleanupCandidates` used before issue 1046, and its parents. `given` replaces
 * the caller's own parents, to reach the version-level rules with parents outside their grades.
 */
async function before(
  user: User,
  series: VersionSeries,
  given?: Awaited<ReturnType<typeof findSeriesParents>>,
) {
  const request = req()
  const parents =
    given ??
    (isSiteAdmin(user)
      ? await findSeriesParents(request, user, series, {})
      : await findCleanupSeriesParents(request, user, series))
  const deletable = deletableVersionsWhere(user)
  if (deletable === false) throw new Error('expected someone who may delete versions')
  const where: Where = {
    and: [deletable, { [series.parentKey]: { in: parents.map((parent) => parent.id) } }],
  }
  return { parents, versions: await findSeriesVersions(request, user, series, where, parents) }
}

const users = () =>
  [
    ['Site administrator', fx.users.siteAdmin],
    ['Subject administrator', fx.users.subjectAdmin],
    ['Teacher with editing access', fx.users.editor],
  ] as const

describe.each([planSeries, deckSeries])('$label cleanup versions', (series) => {
  const ours = () => {
    const { a, b } = fixtures.get(series)!
    return new Set([...Object.values(a.ids), ...Object.values(b.ids)])
  }
  const rows = (
    user: User,
    versions: readonly SeriesVersion[],
    parents: Awaited<ReturnType<typeof before>>['parents'],
  ) =>
    versions
      .filter((version) => ours().has(version.id))
      .map((version) =>
        seriesVersionRow(
          user,
          version,
          parents.find((parent) => parent.id === version.parentId),
        ),
      )

  it('reads exactly the rows, order and fields of the Payload read, for each user type', async () => {
    for (const [name, user] of users()) {
      const old = await before(user, series)
      const now = await readCleanupVersions(req(), user, series, old.parents)
      expect(rows(user, now, old.parents), name).toEqual(rows(user, old.versions, old.parents))
      expect(
        now.filter((version) => ours().has(version.id)).map((version) => version.author ?? null),
        name,
      ).toEqual(
        old.versions
          .filter((version) => ours().has(version.id))
          .map((version) => version.author ?? null),
      )
    }
  })

  it('drops Officials, replaced versions and other subject-grades, keeps the rest', async () => {
    const { a, b } = fixtures.get(series)!
    const ids = async (user: User) => {
      const { parents } = await before(user, series)
      return (await readCleanupVersions(req(), user, series, parents))
        .map((version) => version.id)
        .filter((id) => ours().has(id))
    }
    // Newest first: each fixture's saves get later times in the order they were made, B after A.
    expect(await ids(fx.users.siteAdmin)).toEqual([
      b.ids.uploaded,
      b.ids.adminOwn,
      b.ids.editorOwn,
      a.ids.uploaded,
      a.ids.adminOwn,
      a.ids.editorOwn,
    ])
    expect(await ids(fx.users.subjectAdmin)).toEqual([
      a.ids.uploaded,
      a.ids.adminOwn,
      a.ids.editorOwn,
    ])
    expect(await ids(fx.users.editor)).toEqual([a.ids.editorOwn])
  })

  // ⚑ The caller's own parents already leave out grade B, so on its own the test above would not
  // notice the SQL losing its subject-grade rule. Here both grades' parents go to both reads.
  it('keeps the subject-grade rule itself, given parents in both grades', async () => {
    const { a, b } = fixtures.get(series)!
    const both = await findSeriesParents(req(), fx.users.siteAdmin, series, {
      id: { in: [a.parent, b.parent] },
    })
    expect(both.map((parent) => parent.id).sort()).toEqual([a.parent, b.parent].sort())
    for (const [user, expected] of [
      // Administers A only: never B's versions, whoever wrote them.
      [fx.users.subjectAdmin, [a.ids.uploaded, a.ids.adminOwn, a.ids.editorOwn]],
      // Edits A only: their own save in B (written while they could edit there) is not theirs to delete.
      [fx.users.editor, [a.ids.editorOwn]],
    ] as const) {
      const old = await before(user, series, both)
      const now = await readCleanupVersions(req(), user, series, both)
      expect(now.map((version) => version.id).filter((id) => ours().has(id))).toEqual(expected)
      expect(rows(user, now, both)).toEqual(rows(user, old.versions, both))
    }
  })

  it('keeps the Delete list the same, labels included', async () => {
    const { a } = fixtures.get(series)!
    const list = await listCleanupCandidates(req(), fx.users.subjectAdmin, series)
    const row = list.find((candidate) => candidate.id === a.ids.adminOwn)
    expect(row).toMatchObject({
      semver: expect.stringMatching(/^1\.0\.\d+$/),
      roundNote: null,
      sgLabel: fx.subjectGrade.displayName,
      authorName: fx.users.subjectAdmin.name,
      savedAt: expect.any(String),
      canDelete: true,
      isOfficial: false,
      curationApprovedAt: approvedAt,
      curationApprover: null,
    })
    const siteList = await listCleanupCandidates(req(), fx.users.siteAdmin, series)
    expect(siteList.find((candidate) => candidate.id === a.ids.adminOwn)).toMatchObject({
      curationApprovedAt: approvedAt,
      curationApprover: fx.users.siteAdmin.name,
    })
    expect(list.find((candidate) => candidate.id === a.ids.editorOwn)).toMatchObject({
      roundNote: series.olderLabel,
      officialVersionId: a.ids.official,
    })
    expect(await listCleanupCandidates(req(), fx.users.editor, series)).toEqual([])
    expect(await listCleanupCandidates(req(), fx.users.teacher, series)).toEqual([])
  })
})
