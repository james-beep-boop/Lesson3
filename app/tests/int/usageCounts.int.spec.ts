/**
 * Usage counts (issue 877) against the real database: weekly rows that only ever add, parallel
 * requests that lose nothing, rows that hold no person or time, unique users per period with the
 * nightly "so far" number, closing (which deletes the seen list) and catching up after the server was
 * off, and the actions counted through their real paths (`lib/usageCounts.ts`).
 *
 * The unique-users cases use weeks in 2031 and 2032, which no other spec writes, so the school-wide
 * numbers there are this file's alone; the term cases use the three terms of 2026, already past.
 * `closeUsagePeriods` also closes whatever earlier specs left in the seen list; the assertions read
 * only this file's rows.
 */
import { randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import {
  commitTransaction,
  createLocalReq,
  handleEndpoints,
  initTransaction,
  killTransaction,
  type AuthStrategy,
} from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config.js'
import { withdrawReplyEndpoint, withdrawTopicEndpoint } from '../../src/endpoints/discussionAuthor'
import { lessonOpenedEndpoint } from '../../src/endpoints/lessonOpened'
import { reauthenticate } from '../../src/endpoints/reauthenticate'
import { stampLegacyForumPosts } from '../../src/migrations/20261225_120000_forum_post_usage_keys'
import {
  closeUsagePeriods,
  countKey,
  markCountingStarted,
  recordUsage,
  usageCountsSettled,
  usageWeek,
  type UsageAction,
} from '../../src/lib/usageCounts'
import type { LessonBundleVersion, SubjectGrade, User } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import { ADVISORY_LOCKS } from '../../src/lib/txDb'
import { createTopicAs, testSubmissionKey } from '../helpers/discussions'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  minimalBundleContent,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'

let fx: RoleFixture
let version: LessonBundleVersion
let sg2: SubjectGrade
let plan2Id: number
/** Two plans in the fixture's subject-grade with no ARES IDs, the first with a version whose two
 *  lessons have none either. */
let plainPlanIds: number[]
let plainVersion: LessonBundleVersion
const unitId = `${MARK}unit`
const lessonIds = [`${MARK}lesson-1`, `${MARK}lesson-2`]
/** The fixture plan's and lessons' keys in the counts (`planKeyOf`, `lessonKeyAt`). */
const planKey = `ares:${unitId}`
const lessonKeys = lessonIds.map((id) => `ares:${id}`)

const db = () => drizzleOf(fx.payload)

type CountRow = {
  week: string
  action: string
  period_kind: string | null
  period_start: string | null
  subject_grade: string | null
  plan_key: string | null
  lesson_key: string | null
  count: string
}

/** Every count row for `action` in `week`, scoped to this file's subject-grades or the school. */
async function countRows(action: string, week: string): Promise<CountRow[]> {
  return rowsOf<CountRow>(
    await db().execute(sql`
      SELECT "week", "action", "period_kind", "period_start", "subject_grade", "plan_key",
             "lesson_key", "count"
      FROM "usage_counts"
      WHERE "action" = ${action} AND "week" = ${week}
        AND ("subject_grade" IS NULL OR "subject_grade" IN (${fx.subjectGrade.id}, ${sg2.id}))
      ORDER BY "period_kind", "subject_grade" NULLS FIRST, "plan_key", "lesson_key"
    `),
  )
}

/** The count on one plan-scoped (or lesson-scoped) row; 0 when there is none. */
async function planCount(action: UsageAction, lessonKey: string | null = null, at = new Date()) {
  const row = (await countRows(action, usageWeek(at))).find(
    (r) =>
      r.period_kind === null &&
      Number(r.subject_grade) === fx.subjectGrade.id &&
      r.plan_key === planKey &&
      r.lesson_key === lessonKey,
  )
  return Number(row?.count ?? 0)
}

/** The school-wide count for `action` this week. */
async function schoolCount(action: UsageAction) {
  const row = (await countRows(action, usageWeek(new Date()))).find(
    (r) => r.period_kind === null && r.subject_grade === null,
  )
  return Number(row?.count ?? 0)
}

/** Unique-users numbers of one kind, as { scope: count } (scope "school" or the subject-grade). */
async function uniqueUsers(action: string, period: string, start: string, week: string) {
  const rows = (await countRows(action, week)).filter(
    (r) => r.period_kind === period && r.period_start === start,
  )
  return Object.fromEntries(
    rows.map((r) => [
      r.subject_grade === null
        ? 'school'
        : Number(r.subject_grade) === fx.subjectGrade.id
          ? 'sg1'
          : 'sg2',
      Number(r.count),
    ]),
  )
}

async function seenRows(period: string, start: string) {
  return rowsOf(
    await db().execute(sql`
      SELECT "subject_grade", "user" FROM "usage_seen"
      WHERE "period_kind" = ${period} AND "period_start" = ${start}
    `),
  )
}

const close = (now: Date) => closeUsagePeriods(fx.payload, now)

beforeAll(async () => {
  fx = await setupRoleFixture()
  await db().execute(
    sql`UPDATE "lesson_plans" SET "ares_unit_id" = ${unitId} WHERE "id" = ${fx.plan.id}`,
  )
  const content = minimalBundleContent()
  version = (await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      lessons: [1, 2].map((number) => ({
        ...content.lessons[0],
        number,
        lessonId: lessonIds[number - 1],
      })),
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.7',
      title: `${MARK}Two lessons`,
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: version.id },
    overrideAccess: true,
  })
  const subject = await fx.payload.create({
    collection: 'subjects',
    data: { name: `${MARK}Chemistry` },
    overrideAccess: true,
  })
  sg2 = (await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: subject.id, grade: 12 },
    overrideAccess: true,
  })) as SubjectGrade
  plan2Id = (
    await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Chemistry plan`, subjectGrade: sg2.id },
      overrideAccess: true,
    })
  ).id
  plainPlanIds = []
  for (const title of ['Plain plan A', 'Plain plan B']) {
    const plan = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}${title}`, subjectGrade: fx.subjectGrade.id },
      overrideAccess: true,
    })
    plainPlanIds.push(plan.id)
  }
  plainVersion = (await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      lessons: ['Cells', 'Tissues'].map((title, i) => ({
        ...content.lessons[0],
        number: i + 1,
        title,
      })),
      lessonPlan: plainPlanIds[0],
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      title: `${MARK}No ARES IDs`,
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plainPlanIds[0],
    data: { officialVersion: plainVersion.id },
    overrideAccess: true,
  })
}, 120_000)

afterAll(async () => {
  await usageCountsSettled()
  await fx?.teardown()
})

describe('weekly counts', () => {
  it('adds one to the weekly row, and a second action in the same week to the same row', async () => {
    const at = new Date('2031-03-05T10:00:00Z')
    const target = { planId: fx.plan.id, lessonKey: lessonKeys[0] }
    const args = { action: 'download-pdf' as const, targets: [target], userId: fx.users.teacher.id }
    await recordUsage(fx.payload, { ...args, at })
    expect(await planCount('download-pdf', lessonKeys[0], at)).toBe(1)
    // Later the same week (Sunday evening in Nairobi) is the same row.
    await recordUsage(fx.payload, { ...args, at: new Date('2031-03-09T18:00:00Z') })
    expect(await planCount('download-pdf', lessonKeys[0], at)).toBe(2)
    const week = await countRows('download-pdf', usageWeek(at))
    expect(week.filter((r) => r.lesson_key === lessonKeys[0])).toHaveLength(1)
    // Monday 00:30 in Nairobi is Sunday 21:30 UTC: already the next week.
    const nextWeek = new Date('2031-03-09T21:30:00Z')
    expect(usageWeek(nextWeek)).not.toBe(usageWeek(at))
    await recordUsage(fx.payload, { ...args, at: nextWeek })
    expect(await planCount('download-pdf', lessonKeys[0], at)).toBe(2)
    expect(await planCount('download-pdf', lessonKeys[0], nextWeek)).toBe(1)
  })

  it('loses no count when many requests arrive at once', async () => {
    const at = new Date('2031-04-02T08:00:00Z')
    await Promise.all(
      Array.from({ length: 25 }, () =>
        recordUsage(fx.payload, {
          action: 'plan-opened',
          targets: [{ planId: fx.plan.id }],
          userId: fx.users.teacher.id,
          at,
        }),
      ),
    )
    expect(await planCount('plan-opened', null, at)).toBe(25)
  })

  it('keeps plans and lessons without ARES IDs on rows of their own', async () => {
    const at = new Date('2031-05-07T08:00:00Z')
    const plainRows = async (action: string) =>
      (await countRows(action, usageWeek(at))).filter(
        (r) =>
          r.period_kind === null &&
          Number(r.subject_grade) === fx.subjectGrade.id &&
          r.plan_key !== planKey,
      )
    for (const planId of plainPlanIds) {
      await recordUsage(fx.payload, {
        action: 'plan-opened',
        targets: [{ planId }],
        userId: fx.users.teacher.id,
        at,
      })
    }
    expect((await plainRows('plan-opened')).map((r) => [r.plan_key, r.count])).toEqual(
      plainPlanIds.map((id) => [`plan:${id}`, '1']),
    )
  })

  it('stores no user, day or time with a count', async () => {
    const columns = rowsOf<{ column_name: string; data_type: string }>(
      await db().execute(sql`
        SELECT "column_name", "data_type" FROM "information_schema"."columns"
        WHERE "table_schema" = 'public' AND "table_name" = 'usage_counts'
      `),
    )
    expect(columns.map((c) => c.column_name).sort()).toEqual(
      [
        'action',
        'count',
        'id',
        'key',
        'lesson_key',
        'period_kind',
        'period_start',
        'plan_key',
        'subject_grade',
        'week',
      ].sort(),
    )
    expect(columns.filter((c) => /time|date/.test(c.data_type))).toEqual([])
    // Every stored week is a Monday, so no row can carry the day it was counted on.
    const weeks = rowsOf<{ week: string }>(
      await db().execute(sql`SELECT DISTINCT "week" FROM "usage_counts"`),
    )
    for (const { week } of weeks) expect(new Date(`${week}T00:00:00Z`).getUTCDay(), week).toBe(1)
  })

  it('records once when counting started, and keeps the first week', async () => {
    await markCountingStarted(fx.payload, new Date('2040-01-01T00:00:00Z'))
    const rows = rowsOf<{ week: string; count: string }>(
      await db().execute(
        sql`SELECT "week", "count" FROM "usage_counts" WHERE "action" = 'counting-started'`,
      ),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]!.week < '2040-01-01').toBe(true)
  })

  it('writes "counting started" with the first action after it was cleared (Start fresh)', async () => {
    const marker = sql`"action" = 'counting-started'`
    const [kept] = rowsOf<{ week: string }>(
      await db().execute(sql`SELECT "week" FROM "usage_counts" WHERE ${marker}`),
    )
    // As `clearCopiedSchool` does, once no count is still being written.
    await usageCountsSettled()
    await db().execute(sql`DELETE FROM "usage_counts" WHERE ${marker}`)
    try {
      const at = new Date('2031-06-04T08:00:00Z')
      await recordUsage(fx.payload, {
        action: 'plan-opened',
        targets: [{ planId: fx.plan.id }],
        userId: fx.users.teacher.id,
        at,
      })
      const rows = rowsOf<{ week: string; count: string }>(
        await db().execute(sql`SELECT "week", "count" FROM "usage_counts" WHERE ${marker}`),
      )
      expect(rows).toEqual([{ week: usageWeek(at), count: '0' }])
      // A later action never moves it.
      await recordUsage(fx.payload, {
        action: 'plan-opened',
        targets: [{ planId: fx.plan.id }],
        userId: fx.users.teacher.id,
        at: new Date('2031-07-02T08:00:00Z'),
      })
      expect(
        rowsOf<{ week: string }>(
          await db().execute(sql`SELECT "week" FROM "usage_counts" WHERE ${marker}`),
        ).map((r) => r.week),
      ).toEqual([usageWeek(at)])
    } finally {
      if (kept) {
        await db().execute(sql`UPDATE "usage_counts" SET "week" = ${kept.week} WHERE ${marker}`)
      }
    }
  })
})

describe('unique users', () => {
  const week1 = new Date('2032-02-11T09:00:00Z') // a Wednesday
  const w1 = usageWeek(week1)
  const plan1 = () => ({ planId: fx.plan.id })
  const plan2 = () => ({ planId: plan2Id })

  it('counts two users across two subject-grades, with the nightly "so far" number', async () => {
    const [a, b, c] = [fx.users.editor.id, fx.users.teacher.id, fx.users.subjectAdmin.id]
    const act = (userId: number, action: UsageAction, targets: never[]) =>
      recordUsage(fx.payload, { action, targets, userId, at: week1 })
    await act(a, 'plan-opened', [plan1(), plan2()] as never[])
    await act(a, 'download-word', [plan1()] as never[])
    await act(b, 'lesson-opened', [{ ...plan1(), lessonKey: lessonKeys[1] }] as never[])
    // Signing in alone makes a person active in the school only.
    await act(c, 'sign-in', ['school'] as never[])

    await close(week1)
    expect(await uniqueUsers('unique-users-so-far', 'week', w1, w1)).toEqual({
      school: 3,
      sg1: 2,
      sg2: 1,
    })
    expect(await uniqueUsers('unique-users-so-far', 'year', '2032-01-01', w1)).toEqual({
      school: 3,
      sg1: 2,
      sg2: 1,
    })
    // A second run the same week replaces the number rather than adding to it.
    await close(week1)
    expect((await uniqueUsers('unique-users-so-far', 'week', w1, w1)).school).toBe(3)
    expect(await seenRows('week', w1)).toHaveLength(6)
  })

  it('closes an ended week: the final number stays and the seen list is deleted', async () => {
    const week2 = new Date('2032-02-17T09:00:00Z')
    const w2 = usageWeek(week2)
    await recordUsage(fx.payload, {
      action: 'plan-opened',
      targets: [plan2()],
      userId: fx.users.teacher.id,
      at: week2,
    })
    await close(week2)
    expect(await uniqueUsers('unique-users', 'week', w1, w1)).toEqual({ school: 3, sg1: 2, sg2: 1 })
    expect(await seenRows('week', w1)).toEqual([])
    // The year is still running: its "so far" number is tagged with the week it was taken.
    expect(await uniqueUsers('unique-users-so-far', 'year', '2032-01-01', w2)).toEqual({
      school: 3,
      sg1: 2,
      sg2: 2,
    })
    // The closed week's earlier "so far" numbers are kept, so the first weeks can be compared later.
    expect((await uniqueUsers('unique-users-so-far', 'week', w1, w1)).school).toBe(3)
    // The year's week-one number counts each person from the week they were first seen.
    expect(await uniqueUsers('unique-users-so-far', 'year', '2032-01-01', w1)).toEqual({
      school: 3,
      sg1: 2,
      sg2: 1,
    })
  })

  it('never puts a late action into a closed period, nor counts it twice', async () => {
    // A request that started in week one (its `at`) reaches the seen list after week one closed.
    await recordUsage(fx.payload, {
      action: 'plan-opened',
      targets: [plan1()],
      userId: fx.users.siteAdmin.id,
      at: week1,
    })
    expect(await seenRows('week', w1)).toEqual([])
    await close(new Date('2032-02-18T09:00:00Z'))
    expect(await uniqueUsers('unique-users', 'week', w1, w1)).toEqual({ school: 3, sg1: 2, sg2: 1 })
    // The year is still running, so the person counts there, from week one.
    expect((await uniqueUsers('unique-users-so-far', 'year', '2032-01-01', w1)).school).toBe(4)
  })

  it('makes an action racing the close wait, then stay out of the closed period', async () => {
    const at = new Date('2032-03-03T09:00:00Z')
    const w = usageWeek(at)
    const final = countKey({
      action: 'unique-users',
      week: w,
      periodKind: 'week',
      periodStart: w,
      subjectGrade: null,
    })
    const { classifier, key } = ADVISORY_LOCKS.usagePeriods
    const pool = fx.payload.db.drizzle as unknown as {
      transaction: (work: (tx: typeof pool) => Promise<void>) => Promise<void>
      execute: (query: unknown) => Promise<unknown>
    }
    let late: Promise<void> | undefined
    let lateDone = false
    // The close, by hand: hold the lock alone, delete the seen list and write the final number.
    await pool.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${classifier}, ${key})`)
      late = recordUsage(fx.payload, {
        action: 'plan-opened',
        targets: [plan1()],
        userId: fx.users.teacher.id,
        at,
      }).then(() => {
        lateDone = true
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(lateDone).toBe(false) // waiting for the lock
      await tx.execute(
        sql`DELETE FROM "usage_seen" WHERE "period_kind" = 'week' AND "period_start" = ${w}`,
      )
      await tx.execute(sql`
        INSERT INTO "usage_counts" ("key", "week", "action", "period_kind", "period_start", "count")
        VALUES (${final}, ${w}, 'unique-users', 'week', ${w}, 0)
      `)
    })
    await late
    expect(await seenRows('week', w)).toEqual([])
  })

  it('keeps the earliest first week when a later action reaches the seen list first', async () => {
    // A first action of 2034 started late on Sunday of week five, a Monday one finished first.
    const sunday = new Date('2034-02-05T20:55:00Z')
    const monday = new Date('2034-02-06T06:00:00Z')
    expect(usageWeek(monday)).not.toBe(usageWeek(sunday))
    for (const at of [monday, sunday]) {
      await recordUsage(fx.payload, {
        action: 'plan-opened',
        targets: [plan1()],
        userId: fx.users.editor.id,
        at,
      })
    }
    const weeks = rowsOf<{ first_week: string }>(
      await db().execute(sql`
        SELECT DISTINCT "first_week" FROM "usage_seen"
        WHERE "period_kind" = 'year' AND "period_start" = '2034-01-01' AND "user" = ${fx.users.editor.id}
      `),
    )
    expect(weeks).toEqual([{ first_week: usageWeek(sunday) }])
  })

  it('closes every period missed while the server was off, once', async () => {
    const weekA = new Date('2032-11-02T09:00:00Z')
    const weekB = new Date('2032-11-09T09:00:00Z')
    for (const at of [weekA, weekB]) {
      await recordUsage(fx.payload, {
        action: 'favourite-added',
        targets: [plan1()],
        userId: fx.users.editor.id,
        at,
      })
    }
    // Next run: three weeks later, in the next year. Both weeks and the year 2032 close.
    const report = await close(new Date('2033-01-04T09:00:00Z'))
    for (const at of [weekA, weekB]) {
      const w = usageWeek(at)
      expect(report.closed).toContain(`week ${w}`)
      expect(await uniqueUsers('unique-users', 'week', w, w)).toEqual({ school: 1, sg1: 1 })
      expect(await seenRows('week', w)).toEqual([])
    }
    const lastWeek2032 = usageWeek(new Date('2032-12-31T09:00:00Z'))
    // Three from February, and the Site Administrator whose late action counted in the year only.
    expect(await uniqueUsers('unique-users', 'year', '2032-01-01', lastWeek2032)).toEqual({
      school: 4,
      sg1: 3,
      sg2: 2,
    })
    expect(await seenRows('year', '2032-01-01')).toEqual([])
    // The weekly "so far" numbers of the weeks missed while the server was off are written too.
    expect(
      (await uniqueUsers('unique-users-so-far', 'year', '2032-01-01', usageWeek(weekB))).school,
    ).toBe(4)
    expect(
      (await uniqueUsers('unique-users-so-far', 'year', '2032-01-01', lastWeek2032)).school,
    ).toBe(4)
    // Running again changes nothing: a closed period keeps only its numbers.
    await close(new Date('2033-01-05T09:00:00Z'))
    expect((await uniqueUsers('unique-users', 'year', '2032-01-01', lastWeek2032)).school).toBe(4)
  })
})

/**
 * Unique users per term (issue 878), across the boundary from Term 1 to Term 2 of 2026 with the
 * shipped dates (Term 1: Mon 5 Jan to Thu 2 Apr; Term 2: Mon 27 Apr to Fri 31 Jul). Both are in the
 * past whenever this runs, so no other action lands in them and the school-wide numbers are this
 * file's alone.
 */
describe('unique users per term', () => {
  const plan1 = () => ({ planId: fx.plan.id })
  const plan2 = () => ({ planId: plan2Id })
  const act = (userId: number, targets: never[], day: string) =>
    recordUsage(fx.payload, {
      action: 'plan-opened',
      targets,
      userId,
      at: new Date(`${day}T09:00:00Z`),
    })

  beforeAll(() =>
    fx.payload.updateGlobal({
      slug: 'system-settings',
      data: { termCorrections: [] },
      overrideAccess: true,
    }),
  )

  it('keeps each term apart, closes Term 1 at its end, and leaves the holiday out', async () => {
    const [a, b, c, d] = [
      fx.users.editor.id,
      fx.users.teacher.id,
      fx.users.subjectAdmin.id,
      fx.users.siteAdmin.id,
    ]
    await act(a, [plan1()] as never[], '2026-01-14')
    await act(b, [plan2()] as never[], '2026-03-04')
    // The Easter holiday belongs to no term.
    await act(c, [plan1()] as never[], '2026-04-15')

    // During Term 1: a running number for each week so far, each person from their first week.
    await close(new Date('2026-03-05T09:00:00Z'))
    expect(await uniqueUsers('unique-users-so-far', 'term', '2026-T1', '2026-01-12')).toEqual({
      school: 1,
      sg1: 1,
    })
    expect(await uniqueUsers('unique-users-so-far', 'term', '2026-T1', '2026-03-02')).toEqual({
      school: 2,
      sg1: 1,
      sg2: 1,
    })
    expect(await seenRows('term', '2026-T1')).toHaveLength(4)

    // Term 2: one person from Term 1 again, and one new.
    await act(a, [plan1()] as never[], '2026-05-06')
    await act(d, [plan1()] as never[], '2026-05-06')

    // The first night in Term 2 closes Term 1: its final number in its last week, seen list gone.
    const report = await close(new Date('2026-05-07T09:00:00Z'))
    expect(report.closed).toContain('term 2026-T1')
    expect(report.soFar).toContain('term 2026-T2')
    expect(await uniqueUsers('unique-users', 'term', '2026-T1', '2026-03-30')).toEqual({
      school: 2,
      sg1: 1,
      sg2: 1,
    })
    expect(await seenRows('term', '2026-T1')).toEqual([])
    expect(await uniqueUsers('unique-users-so-far', 'term', '2026-T2', '2026-05-04')).toEqual({
      school: 2,
      sg1: 2,
    })
    // The holiday user is in neither term.
    expect((await seenRows('term', '2026-T2')).map((row) => Number(row.user))).not.toContain(c)

    // A late Term 1 action after the close stays out of the closed term.
    await act(c, [plan1()] as never[], '2026-03-20')
    expect(await seenRows('term', '2026-T1')).toEqual([])

    // After Term 2 ends, it closes too; Term 1's final number is unchanged.
    await close(new Date('2026-08-03T09:00:00Z'))
    expect(await uniqueUsers('unique-users', 'term', '2026-T2', '2026-07-27')).toEqual({
      school: 2,
      sg1: 2,
    })
    expect(await uniqueUsers('unique-users', 'term', '2026-T1', '2026-03-30')).toEqual({
      school: 2,
      sg1: 1,
      sg2: 1,
    })
    expect(await seenRows('term', '2026-T2')).toEqual([])
  })

  // Term 3, 2026 (Mon 24 Aug to Fri 23 Oct), closed early by this school. A late action that read the
  // term dates before the correction (here: after it is removed again) still finds the term closed,
  // whichever last week each read gave, so it can never recreate the seen list and overwrite the
  // final number.
  it('keeps a closed term closed whichever dates a late action read', async () => {
    const setTerm3End = (end: string | null) =>
      fx.payload.updateGlobal({
        slug: 'system-settings',
        data: {
          termCorrections: end ? [{ year: 2026, term: 3, start: '2026-08-24', end }] : [],
        },
        overrideAccess: true,
      })
    const [a, b] = [fx.users.editor.id, fx.users.teacher.id]
    try {
      await setTerm3End('2026-10-09')
      await act(a, [plan1()] as never[], '2026-09-02')
      await act(b, [plan2()] as never[], '2026-10-07')
      await close(new Date('2026-10-13T09:00:00Z'))
      const final = { school: 2, sg1: 1, sg2: 1 }
      // Closed in the corrected last week (Monday 5 October).
      expect(await uniqueUsers('unique-users', 'term', '2026-T3', '2026-10-05')).toEqual(final)
      expect(await seenRows('term', '2026-T3')).toEqual([])

      for (const end of [null, '2026-10-16']) {
        await setTerm3End(end)
        // A running day of Term 3 by these dates, after the close.
        await act(a, [plan1()] as never[], '2026-10-14')
        expect(await seenRows('term', '2026-T3'), String(end)).toEqual([])
      }
      await close(new Date('2026-12-01T09:00:00Z'))
      expect(await uniqueUsers('unique-users', 'term', '2026-T3', '2026-10-05')).toEqual(final)
      expect(await uniqueUsers('unique-users', 'term', '2026-T3', '2026-10-19')).toEqual({})
    } finally {
      await setTerm3End(null)
    }
  })
})

describe('the actions, counted where they happen', () => {
  it('counts an opened lesson by its lesson key, and refuses unknown lessons', async () => {
    const call = async (user: unknown, lesson: string, id = version.id) => {
      const req = await createLocalReq({ user: user as User }, fx.payload)
      req.routeParams = { id: String(id) }
      req.query = { lesson }
      try {
        const res = await lessonOpenedEndpoint.handler(req)
        return { status: res.status, body: await res.text() }
      } catch (error) {
        return { status: (error as { status?: number }).status }
      }
    }
    const before = await planCount('lesson-opened', lessonKeys[1])
    expect(await call(fx.users.teacher, '2')).toEqual({ status: 204, body: '' })
    expect(await planCount('lesson-opened', lessonKeys[1])).toBe(before + 1)

    for (const lesson of ['3', '0', 'x', '']) {
      expect((await call(fx.users.teacher, lesson)).status, lesson).toBe(404)
    }
    expect((await call(fx.users.teacher, '1', 999_999_999)).status).toBe(404)
    expect((await call(null, '1')).status).toBe(401)
    expect(await planCount('lesson-opened', lessonKeys[1])).toBe(before + 1)

    // Two lessons without ARES IDs, in a plan without one: two rows, each under the plan's own key.
    for (const lesson of ['1', '2', '2']) {
      expect((await call(fx.users.teacher, lesson, plainVersion.id)).status).toBe(204)
    }
    const rows = (await countRows('lesson-opened', usageWeek(new Date()))).filter(
      (r) => r.plan_key === `plan:${plainPlanIds[0]}`,
    )
    expect(rows.map((r) => r.count).sort()).toEqual(['1', '2'])
    expect(new Set(rows.map((r) => r.lesson_key)).size).toBe(2)
  })

  it('refuses a non-staff login at the lesson beacon (403, nothing counted)', async () => {
    const secret = randomUUID()
    const student = { ...fx.users.teacher, collection: 'students' } as unknown as User
    const strategy: AuthStrategy = {
      name: 'test-only-student-usage',
      authenticate: async ({ headers }) =>
        headers.get('authorization') === `TestStudent ${secret}`
          ? { user: { ...student, _strategy: 'test-only-student-usage' } as never }
          : { user: null },
    }
    fx.payload.authStrategies.unshift(strategy)
    try {
      const before = await planCount('lesson-opened', lessonKeys[0])
      const res = await handleEndpoints({
        config,
        request: new Request(
          `http://localhost/api/lesson-bundle-versions/${version.id}/lesson-opened?lesson=1`,
          { method: 'POST', headers: { Authorization: `TestStudent ${secret}` } },
        ),
      })
      expect(res.status).toBe(403)
      expect(await planCount('lesson-opened', lessonKeys[0])).toBe(before)
    } finally {
      fx.payload.authStrategies.splice(fx.payload.authStrategies.indexOf(strategy), 1)
    }
  })

  it('counts a starred plan, and not the system writing one', async () => {
    const before = await planCount('favourite-added')
    await fx.payload.create({
      collection: 'favorites',
      data: { version: version.id } as never,
      user: fx.users.teacher,
      overrideAccess: false,
    })
    await fx.payload.create({
      collection: 'favorites',
      data: { version: version.id, user: fx.users.editor.id },
      overrideAccess: true,
    })
    await usageCountsSettled()
    expect(await planCount('favourite-added')).toBe(before + 1)
  })

  it('counts a starred plan only once its transaction commits, never after a rollback', async () => {
    const plainCount = async () =>
      Number(
        (await countRows('favourite-added', usageWeek(new Date()))).find(
          (r) => r.period_kind === null && r.plan_key === `plan:${plainPlanIds[0]}`,
        )?.count ?? 0,
      )
    const star = async (end: 'commit' | 'rollback') => {
      const req = await createLocalReq({ user: fx.users.siteAdmin }, fx.payload)
      expect(await initTransaction(req)).toBe(true)
      try {
        await fx.payload.create({
          collection: 'favorites',
          data: { version: plainVersion.id } as never,
          user: fx.users.siteAdmin,
          overrideAccess: false,
          req,
        })
        // Inside the transaction nothing is counted yet.
        await usageCountsSettled()
        expect(await plainCount()).toBe(before)
      } finally {
        if (end === 'commit') await commitTransaction(req)
        else await killTransaction(req)
      }
      await usageCountsSettled()
    }
    const before = await plainCount()
    await star('rollback')
    expect(await plainCount()).toBe(before)
    await star('commit')
    expect(await plainCount()).toBe(before + 1)
  })

  it('counts a forum post against its plan, else the school', async () => {
    await setForumEnabled(fx.payload, true)
    const planBefore = await planCount('forum-post')
    const schoolBefore = await schoolCount('forum-post')
    await createTopicAs(fx.payload, fx.users.teacher, { refVersion: version.id })
    await createTopicAs(fx.payload, fx.users.teacher)
    await usageCountsSettled()
    expect(await planCount('forum-post')).toBe(planBefore + 1)
    expect(await schoolCount('forum-post')).toBe(schoolBefore + 1)
  })

  it("counts a reply against its topic's plan, not a plan the reply attaches", async () => {
    await setForumEnabled(fx.payload, true)
    const plainCount = async () =>
      (await countRows('forum-post', usageWeek(new Date()))).filter(
        (r) => r.period_kind === null && r.plan_key === `plan:${plainPlanIds[0]}`,
      ).length
    const topic = await createTopicAs(fx.payload, fx.users.siteAdmin, { refVersion: version.id })
    await usageCountsSettled()
    const planBefore = await planCount('forum-post')
    const plainBefore = await plainCount()
    await fx.payload.create({
      collection: 'discussion-replies',
      data: {
        topic: topic.id,
        body: 'Compare with this one',
        submissionKey: testSubmissionKey(),
        joinedAtSeq: 0,
        refVersion: plainVersion.id,
      } as never,
      overrideAccess: false,
      user: fx.users.siteAdmin,
    })
    await usageCountsSettled()
    expect(await planCount('forum-post')).toBe(planBefore + 1)
    expect(await plainCount()).toBe(plainBefore)
  })

  const withdraw = async (endpoint: typeof withdrawTopicEndpoint, id: number) => {
    const req = await createLocalReq({ user: fx.users.teacher }, fx.payload)
    const headers = new Headers({ 'Content-Type': 'application/json' })
    Object.assign(req, { routeParams: { id: String(id) }, headers })
    expect((await endpoint.handler(req)).status).toBe(200)
  }

  it('takes a withdrawn post back out of the count, a reply from its topic’s plan', async () => {
    await setForumEnabled(fx.payload, true)
    const planBefore = await planCount('forum-post')
    const schoolBefore = await schoolCount('forum-post')
    const { teacher } = fx.users
    const about = await createTopicAs(fx.payload, teacher, { refVersion: version.id })
    const general = await createTopicAs(fx.payload, teacher)
    const reply = await fx.payload.create({
      collection: 'discussion-replies',
      data: {
        topic: about.id,
        body: 'A reply',
        submissionKey: testSubmissionKey(),
        joinedAtSeq: 0,
      } as never,
      overrideAccess: false,
      user: teacher,
    })
    await usageCountsSettled()
    expect(await planCount('forum-post')).toBe(planBefore + 2)
    expect(await schoolCount('forum-post')).toBe(schoolBefore + 1)

    await withdraw(withdrawReplyEndpoint, reply.id)
    expect(await planCount('forum-post')).toBe(planBefore + 1)
    await withdraw(withdrawTopicEndpoint, about.id)
    await withdraw(withdrawTopicEndpoint, general.id)
    expect(await planCount('forum-post')).toBe(planBefore)
    expect(await schoolCount('forum-post')).toBe(schoolBefore)
  })

  it('takes a post back from the row it was counted on, after its plan is gone or in another week', async () => {
    await setForumEnabled(fx.payload, true)
    const planBefore = await planCount('forum-post')
    const about = await createTopicAs(fx.payload, fx.users.teacher, { refVersion: version.id })
    await createTopicAs(fx.payload, fx.users.teacher)
    await usageCountsSettled()
    const schoolBefore = await schoolCount('forum-post')
    // What deleting the plan leaves (`SET NULL`), on a post written the week before it was counted.
    await db().execute(sql`
      UPDATE "discussion_topics"
         SET "ref_plan_id" = NULL, "created_at" = "created_at" - interval '7 days'
       WHERE "id" = ${about.id}`)
    await withdraw(withdrawTopicEndpoint, about.id)
    expect(await planCount('forum-post')).toBe(planBefore)
    expect(await schoolCount('forum-post')).toBe(schoolBefore)
  })

  it('never counts a post withdrawn before its count was written, and keeps the key private', async () => {
    await setForumEnabled(fx.payload, true)
    const { teacher } = fx.users
    const topic = await createTopicAs(fx.payload, teacher, { refVersion: version.id })
    await usageCountsSettled()
    const read = await fx.payload.findByID({ collection: 'discussion-topics', id: topic.id })
    expect(read).not.toHaveProperty('usageKey')
    await withdraw(withdrawTopicEndpoint, topic.id)
    const before = await planCount('forum-post')
    // The count that was still waiting for its plan lookup.
    await recordUsage(fx.payload, {
      action: 'forum-post',
      targets: [{ planId: fx.plan.id }],
      userId: teacher.id,
      post: { table: 'discussion_topics', id: topic.id },
    })
    expect(await planCount('forum-post')).toBe(before)
  })

  it('takes back posts written before their key was stored, from the rows they were counted on', async () => {
    await setForumEnabled(fx.payload, true)
    const { teacher } = fx.users
    // A school topic takes the school row only when no plan deleted since has a row in its week (see
    // the migration). Other spec files share this database and delete plans they posted on, so clear
    // those rows of this week first; otherwise the result depends on which files ran before this one.
    await db().execute(sql`
      DELETE FROM "usage_counts" AS u
       WHERE u."action" = 'forum-post' AND u."week" = ${usageWeek(new Date())}
         AND u."plan_key" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM "lesson_plans" AS p
                          WHERE u."plan_key" IN ('plan:' || p."id", 'ares:' || p."ares_unit_id"))`)
    const planBefore = await planCount('forum-post')
    const schoolBefore = await schoolCount('forum-post')
    const onPlan = await createTopicAs(fx.payload, teacher, { refVersion: version.id })
    const onSchool = await createTopicAs(fx.payload, teacher)
    const reply = await fx.payload.create({
      collection: 'discussion-replies',
      data: {
        topic: onPlan.id,
        body: 'A reply from before the key',
        submissionKey: testSubmissionKey(),
        joinedAtSeq: 0,
      } as never,
      overrideAccess: false,
      user: teacher,
    })
    await usageCountsSettled()
    expect(await planCount('forum-post')).toBe(planBefore + 2)
    expect(await schoolCount('forum-post')).toBe(schoolBefore + 1)
    // Written before issue 1249's migration: no key, as the release before it left them.
    await db().execute(
      sql`UPDATE "discussion_topics" SET "usage_key" = NULL WHERE "id" IN (${onPlan.id}, ${onSchool.id})`,
    )
    await db().execute(
      sql`UPDATE "discussion_replies" SET "usage_key" = NULL WHERE "id" = ${reply.id}`,
    )
    await stampLegacyForumPosts(db())
    await withdraw(withdrawTopicEndpoint, onPlan.id)
    await withdraw(withdrawTopicEndpoint, onSchool.id)
    await withdraw(withdrawReplyEndpoint, reply.id)
    expect(await planCount('forum-post')).toBe(planBefore)
    expect(await schoolCount('forum-post')).toBe(schoolBefore)
  })

  /** The count on one forum-post row this week: a plan's (by its key) or, with no key, the school's. */
  const forumRowCount = async (planKey: string | null, subjectGrade: number | null) =>
    Number(
      (await countRows('forum-post', usageWeek(new Date()))).find(
        (r) =>
          r.period_kind === null &&
          r.plan_key === planKey &&
          (planKey === null ? r.subject_grade === null : Number(r.subject_grade) === subjectGrade),
      )?.count ?? 0,
    )

  it('takes back a pre-upgrade post whose plan gained an ARES ID after it was counted', async () => {
    await setForumEnabled(fx.payload, true)
    const { teacher } = fx.users
    const planId = plainPlanIds[0]
    const topic = await createTopicAs(fx.payload, teacher, { refVersion: plainVersion.id })
    await usageCountsSettled()
    const before = await forumRowCount(`plan:${planId}`, fx.subjectGrade.id)
    try {
      // An ARES ingest binds the plan after its post was counted under `plan:<id>`.
      await db().execute(
        sql`UPDATE "lesson_plans" SET "ares_unit_id" = ${`${MARK}bound`} WHERE "id" = ${planId}`,
      )
      await db().execute(
        sql`UPDATE "discussion_topics" SET "usage_key" = NULL WHERE "id" = ${topic.id}`,
      )
      await stampLegacyForumPosts(db())
      await withdraw(withdrawTopicEndpoint, topic.id)
      expect(await forumRowCount(`plan:${planId}`, fx.subjectGrade.id)).toBe(before - 1)
    } finally {
      await db().execute(
        sql`UPDATE "lesson_plans" SET "ares_unit_id" = NULL WHERE "id" = ${planId}`,
      )
    }
  })

  it('leaves a pre-upgrade post unkeyed when its plan was deleted, so the school row is not taken back', async () => {
    await setForumEnabled(fx.payload, true)
    const { teacher } = fx.users
    const gone = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Deleted plan`, subjectGrade: fx.subjectGrade.id },
      overrideAccess: true,
    })
    const goneVersion = (await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...minimalBundleContent(),
        lessonPlan: gone.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
        title: `${MARK}Deleted plan version`,
      } as never,
      overrideAccess: true,
    })) as LessonBundleVersion
    await fx.payload.update({
      collection: 'lesson-plans',
      id: gone.id,
      data: { officialVersion: goneVersion.id },
      overrideAccess: true,
    })
    const onGone = await createTopicAs(fx.payload, teacher, { refVersion: goneVersion.id })
    const onSchool = await createTopicAs(fx.payload, teacher)
    await usageCountsSettled()
    const goneKey = `plan:${gone.id}`
    const goneBefore = await forumRowCount(goneKey, fx.subjectGrade.id)
    const schoolBefore = await forumRowCount(null, null)
    // Deleting the plan clears its topics' reference, as the foreign key does.
    await fx.payload.delete({ collection: 'lesson-plans', id: gone.id, overrideAccess: true })
    await db().execute(
      sql`UPDATE "discussion_topics" SET "usage_key" = NULL WHERE "id" IN (${onGone.id}, ${onSchool.id})`,
    )
    await stampLegacyForumPosts(db())
    await withdraw(withdrawTopicEndpoint, onGone.id)
    // The count may be on the deleted plan's row, so the school row is left alone.
    expect(await forumRowCount(goneKey, fx.subjectGrade.id)).toBe(goneBefore)
    expect(await forumRowCount(null, null)).toBe(schoolBefore)
  })

  // Payload's own login runs the users collection's `afterLogin` hook, where sign-ins are counted.
  // The REST sign-in endpoint needs the running server's client-address tracker, so it is counted
  // over the wire in `tests/http/usageCounts.http.spec.ts`.
  it('counts a sign-in for the school only', async () => {
    await usageCountsSettled()
    const before = await schoolCount('sign-in')
    const { token } = await fx.payload.login({
      collection: 'users',
      data: { email: fx.users.subjectAdmin.email, password: fx.password },
    })
    expect(token).toBeTruthy()
    await usageCountsSettled()
    expect(await schoolCount('sign-in')).toBe(before + 1)
    expect(
      (await countRows('sign-in', usageWeek(new Date()))).filter((r) => r.subject_grade !== null),
    ).toEqual([])
  })

  it('counts the session a password reset opens, and not a password re-check', async () => {
    const email = `${MARK.toLowerCase()}reset@example.com`
    const person = await createUserVerified(fx.payload, {
      email,
      name: `${MARK}Reset`,
      password: fx.password,
    })
    try {
      const token = await fx.payload.forgotPassword({
        collection: 'users',
        data: { email },
        disableEmail: true,
      })
      await usageCountsSettled()
      const before = await schoolCount('sign-in')
      const res = await handleEndpoints({
        config,
        request: new Request('http://localhost/api/users/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, password: 'a-brand-new-Password1!' }),
        }),
      })
      expect(res.status, await res.clone().text()).toBe(200)
      await usageCountsSettled()
      expect(await schoolCount('sign-in')).toBe(before + 1)

      // Confirming a password before a Save uses Payload's login too, but signs nobody in.
      const req = await createLocalReq({ user: { ...person, collection: 'users' } }, fx.payload)
      await reauthenticate(req, 'a-brand-new-Password1!')
      await usageCountsSettled()
      expect(await schoolCount('sign-in')).toBe(before + 1)
    } finally {
      await deleteUserFixture(fx.payload, person.id)
    }
  })

  it('does not count an email that is only queued (the job counts it once sent)', async () => {
    const { token } = await fx.payload.login({
      collection: 'users',
      data: { email: fx.users.teacher.email, password: fx.password },
    })
    const to = `${MARK.toLowerCase()}usage@example.com`
    const before = await planCount('emailed')
    const smtp = process.env.SMTP_HOST
    process.env.SMTP_HOST = 'smtp.invalid'
    try {
      const res = await handleEndpoints({
        config,
        request: new Request(
          `http://localhost/api/lesson-bundle-versions/${version.id}/email?as=pdf`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `JWT ${token}` },
            body: JSON.stringify({ to }),
          },
        ),
      })
      expect(res.status).toBe(202)
    } finally {
      if (smtp === undefined) delete process.env.SMTP_HOST
      else process.env.SMTP_HOST = smtp
      await fx.payload.delete({
        collection: 'payload-jobs',
        where: { taskSlug: { equals: 'emailVersionArtifact' } },
        overrideAccess: true,
      })
    }
    expect(await planCount('emailed')).toBe(before)
  })

  it('does not count system work with no user', async () => {
    const before = await planCount('favourite-added')
    const req = await createLocalReq({}, fx.payload)
    await fx.payload.create({
      collection: 'favorites',
      data: { version: version.id, user: fx.users.siteAdmin.id },
      overrideAccess: true,
      req,
    })
    await usageCountsSettled()
    expect(await planCount('favourite-added')).toBe(before)
  })
})

describe('a failed count', () => {
  it('never breaks the action: the beacon and the email still succeed', async () => {
    const { token } = await fx.payload.login({
      collection: 'users',
      data: { email: fx.users.editor.email, password: fx.password },
    })
    await usageCountsSettled()
    await db().execute(sql`ALTER TABLE "usage_counts" RENAME TO "usage_counts_off"`)
    const smtp = process.env.SMTP_HOST
    process.env.SMTP_HOST = 'smtp.invalid'
    try {
      const beacon = await handleEndpoints({
        config,
        request: new Request(
          `http://localhost/api/lesson-bundle-versions/${version.id}/lesson-opened?lesson=1`,
          { method: 'POST', headers: { Authorization: `JWT ${token}` } },
        ),
      })
      expect(beacon.status).toBe(204)
      const email = await handleEndpoints({
        config,
        request: new Request(
          `http://localhost/api/lesson-bundle-versions/${version.id}/email?as=docx`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `JWT ${token}` },
            body: JSON.stringify({ to: `${MARK.toLowerCase()}failing@example.com` }),
          },
        ),
      })
      expect(email.status).toBe(202)
      await usageCountsSettled()
    } finally {
      if (smtp === undefined) delete process.env.SMTP_HOST
      else process.env.SMTP_HOST = smtp
      await db().execute(sql`ALTER TABLE "usage_counts_off" RENAME TO "usage_counts"`)
      await fx.payload.delete({
        collection: 'payload-jobs',
        where: { taskSlug: { equals: 'emailVersionArtifact' } },
        overrideAccess: true,
      })
    }
  })
})
