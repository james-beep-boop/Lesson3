/**
 * Usage counts (issue 877) against the real database: weekly rows that only ever add, parallel
 * requests that lose nothing, rows that hold no person or time, unique users per period with the
 * nightly "so far" number, closing (which deletes the seen list) and catching up after the server was
 * off, and the actions counted through their real paths (`lib/usageCounts.ts`).
 *
 * The unique-users cases use weeks in 2031 and 2032, which no other spec writes, so the school-wide
 * numbers there are this file's alone. `closeUsagePeriods` also closes whatever earlier specs left in
 * the seen list; the assertions read only this file's rows.
 */
import { randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, handleEndpoints, type AuthStrategy } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config.js'
import { lessonOpenedEndpoint } from '../../src/endpoints/lessonOpened'
import { inOwnTransaction } from '../../src/jobs/usageCounts'
import {
  closeUsagePeriods,
  markCountingStarted,
  recordUsage,
  usageCountsSettled,
  usageWeek,
  type UsageAction,
} from '../../src/lib/usageCounts'
import type { LessonBundleVersion, SubjectGrade, User } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import { createTopicAs } from '../helpers/discussions'
import {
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
const unitId = `${MARK}unit`
const lessonIds = [`${MARK}lesson-1`, `${MARK}lesson-2`]

const db = () => drizzleOf(fx.payload)

type CountRow = {
  week: string
  action: string
  period_kind: string | null
  period_start: string | null
  subject_grade: string | null
  unit_id: string | null
  lesson_id: string | null
  count: string
}

/** Every count row for `action` in `week`, scoped to this file's subject-grades or the school. */
async function countRows(action: string, week: string): Promise<CountRow[]> {
  return rowsOf<CountRow>(
    await db().execute(sql`
      SELECT "week", "action", "period_kind", "period_start", "subject_grade", "unit_id",
             "lesson_id", "count"
      FROM "usage_counts"
      WHERE "action" = ${action} AND "week" = ${week}
        AND ("subject_grade" IS NULL OR "subject_grade" IN (${fx.subjectGrade.id}, ${sg2.id}))
      ORDER BY "period_kind", "subject_grade" NULLS FIRST, "unit_id", "lesson_id"
    `),
  )
}

/** The count on one plan-scoped (or lesson-scoped) row; 0 when there is none. */
async function planCount(action: UsageAction, lessonId: string | null = null, at = new Date()) {
  const row = (await countRows(action, usageWeek(at))).find(
    (r) =>
      r.period_kind === null &&
      Number(r.subject_grade) === fx.subjectGrade.id &&
      r.unit_id === unitId &&
      r.lesson_id === lessonId,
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

const close = (now: Date) => closeUsagePeriods(fx.payload, inOwnTransaction(fx.payload), now)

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
}, 120_000)

afterAll(async () => {
  await usageCountsSettled()
  await fx?.teardown()
})

describe('weekly counts', () => {
  it('adds one to the weekly row, and a second action in the same week to the same row', async () => {
    const at = new Date('2031-03-05T10:00:00Z')
    const target = { planId: fx.plan.id, lessonId: lessonIds[0] }
    const args = { action: 'download-pdf' as const, targets: [target], userId: fx.users.teacher.id }
    await recordUsage(fx.payload, { ...args, at })
    expect(await planCount('download-pdf', lessonIds[0], at)).toBe(1)
    // Later the same week (Sunday evening in Nairobi) is the same row.
    await recordUsage(fx.payload, { ...args, at: new Date('2031-03-09T18:00:00Z') })
    expect(await planCount('download-pdf', lessonIds[0], at)).toBe(2)
    const week = await countRows('download-pdf', usageWeek(at))
    expect(week.filter((r) => r.lesson_id === lessonIds[0])).toHaveLength(1)
    // Monday 00:30 in Nairobi is Sunday 21:30 UTC: already the next week.
    const nextWeek = new Date('2031-03-09T21:30:00Z')
    expect(usageWeek(nextWeek)).not.toBe(usageWeek(at))
    await recordUsage(fx.payload, { ...args, at: nextWeek })
    expect(await planCount('download-pdf', lessonIds[0], at)).toBe(2)
    expect(await planCount('download-pdf', lessonIds[0], nextWeek)).toBe(1)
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
        'lesson_id',
        'period_kind',
        'period_start',
        'subject_grade',
        'unit_id',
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
    await act(b, 'lesson-opened', [{ ...plan1(), lessonId: lessonIds[1] }] as never[])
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
    expect(await uniqueUsers('unique-users', 'year', '2032-01-01', lastWeek2032)).toEqual({
      school: 3,
      sg1: 2,
      sg2: 2,
    })
    expect(await seenRows('year', '2032-01-01')).toEqual([])
    // Running again changes nothing: a closed period keeps only its numbers.
    await close(new Date('2033-01-05T09:00:00Z'))
    expect((await uniqueUsers('unique-users', 'year', '2032-01-01', lastWeek2032)).school).toBe(3)
  })
})

describe('the actions, counted where they happen', () => {
  it('counts an opened lesson, by its ARES lesson ID, and refuses unknown lessons', async () => {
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
    const before = await planCount('lesson-opened', lessonIds[1])
    expect(await call(fx.users.teacher, '2')).toEqual({ status: 204, body: '' })
    expect(await planCount('lesson-opened', lessonIds[1])).toBe(before + 1)

    for (const lesson of ['3', '0', 'x', '']) {
      expect((await call(fx.users.teacher, lesson)).status, lesson).toBe(404)
    }
    expect((await call(fx.users.teacher, '1', 999_999_999)).status).toBe(404)
    expect((await call(null, '1')).status).toBe(401)
    expect(await planCount('lesson-opened', lessonIds[1])).toBe(before + 1)
  })

  it('treats a non-staff login as signed out at the lesson beacon (401, nothing counted)', async () => {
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
      const before = await planCount('lesson-opened', lessonIds[0])
      const res = await handleEndpoints({
        config,
        request: new Request(
          `http://localhost/api/lesson-bundle-versions/${version.id}/lesson-opened?lesson=1`,
          { method: 'POST', headers: { Authorization: `TestStudent ${secret}` } },
        ),
      })
      expect(res.status).toBe(401)
      expect(await planCount('lesson-opened', lessonIds[0])).toBe(before)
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

  it('counts a sign-in for the school only', async () => {
    await usageCountsSettled()
    const before = await schoolCount('sign-in')
    const res = await handleEndpoints({
      config,
      request: new Request('http://localhost/api/users/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: fx.users.subjectAdmin.email, password: fx.password }),
      }),
    })
    expect(res.status).toBe(200)
    await usageCountsSettled()
    expect(await schoolCount('sign-in')).toBe(before + 1)
    expect(
      (await countRows('sign-in', usageWeek(new Date()))).filter((r) => r.subject_grade !== null),
    ).toEqual([])
  })

  it('counts an emailed plan once it is queued', async () => {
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
    expect(await planCount('emailed')).toBe(before + 1)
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
