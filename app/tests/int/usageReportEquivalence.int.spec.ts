/**
 * Issue 1020: the Usage report adds its counts up in Postgres (`lib/usageReportRows.ts`). On a
 * fixture with weeks in six terms and two years, rows from before counting began, counts of 0, two
 * subject-grades plus a deleted one, and unique-users numbers (so-far and final in one week, gaps,
 * one older than its column's first week), the report must equal the one that read every row
 * through Payload and added them up in JavaScript (`tests/helpers/usageReportBefore.ts`): for each
 * period, on several days, for a Site and a Subject Administrator. Issue 1047 also compares the
 * SQL projection of Official lessons with the original caller-scoped Payload reads.
 *
 * The fixture's weeks are in 2026 and 2027, the years the shipped term dates cover. Counting is
 * moved to start on 2 February 2026 for this file and put back afterwards, so last year's comparison
 * columns have counts too.
 *
 * The new report also counts the people seen so far in a running period (`usage_seen`), which the
 * old reads never did. Other specs sign people in at the real time, so from 1 January 2027 (Nairobi)
 * their rows fall in the periods this file reads, and the two reports differ. This file moves
 * those rows out of the way while it runs and puts them back afterwards, as it does the marker.
 */
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { countKey, lessonKeyAt, markCountingStarted, planKeyOf } from '../../src/lib/usageCounts'
import { readUsageReport } from '../../src/lib/usageReport'
import { readUsageRows } from '../../src/lib/usageReportRows'
import { REPORT_PERIODS } from '../../src/lib/usageReportPeriods'
import type { LessonBundleVersion, LessonPlan, UsageCount, User } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import {
  createVersionFixture,
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { readUsageReportBefore } from '../helpers/usageReportBefore'

let fx: RoleFixture
let keptStart: string | undefined
let chemistryGrade: number
let biologyPlan: number
let chemistryPlan: number
let unusedChemistryPlan: number
const countIds: number[] = []

const STARTED = '2026-02-02'
const DELETED_GRADE = 987_654_321
const marker = sql`"action" = 'counting-started'`
/** The periods the compared reports read live counts for: every one that starts in 2027. */
const FIXTURE_YEAR = '2027'
const SET_ASIDE = 'set-aside-by-usageReportEquivalence:'
const db = () => drizzleOf(fx.payload)

/** Days the reports are read on: in Term 3 and Term 2, in the holiday after Term 1, after Term 3. */
const DAYS = ['2027-09-29', '2027-06-02', '2027-04-20', '2027-12-15'].map(
  (day) => new Date(`${day}T09:00:00Z`),
)

type Row = Omit<UsageCount, 'id' | 'key'>

/**
 * Write a count row, as `lib/usageCounts.ts` does. A school row another spec already wrote for the
 * same week stays as it is (both reports read it); only rows written here are deleted afterwards.
 */
async function add(row: Row) {
  const inserted = rowsOf<{ id: number }>(
    await db().execute(sql`
      INSERT INTO "usage_counts" ("key", "week", "action", "period_kind", "period_start",
                                  "subject_grade", "plan_key", "lesson_key", "count")
      VALUES (${countKey(row)}, ${row.week}, ${row.action}::"enum_usage_counts_action",
              ${row.periodKind ?? null}::"enum_usage_counts_period_kind", ${row.periodStart ?? null},
              ${row.subjectGrade ?? null}, ${row.planKey ?? null}, ${row.lessonKey ?? null},
              ${row.count})
      ON CONFLICT ("key") DO NOTHING
      RETURNING "id"
    `),
  )
  countIds.push(...inserted.map((entry) => Number(entry.id)))
}

/** A plan in `subjectGrade` with an Official version of `count` lessons. */
async function planWithLessons(
  subjectGrade: number,
  count: number,
  name: string,
  lessonKeys?: string[],
) {
  const plan = (await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}${name}`, subjectGrade },
    overrideAccess: true,
  })) as LessonPlan
  const content = minimalBundleContent()
  const version = (await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      lessons: Array.from({ length: count }, (_, index) => ({
        ...content.lessons[0],
        number: index + 1,
        title: `Lesson ${index + 1}`,
        lessonId: index % 2 === 0 ? `${MARK}eq-${plan.id}-${index}` : undefined,
      })),
      lessonKeys,
      lessonPlan: plan.id,
      subjectGrade,
      semver: '1.0.0',
      title: `${MARK}${name} v1.0.0`,
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: version.id },
    overrideAccess: true,
  })
  return { plan, version }
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const { payload } = fx
  const subject = await payload.create({
    collection: 'subjects',
    data: { name: `${MARK}Chemistry` },
    overrideAccess: true,
  })
  const sg2 = await payload.create({
    collection: 'subject-grades',
    data: { subject: subject.id, grade: 11 },
    overrideAccess: true,
  })
  const sg1 = fx.subjectGrade.id
  // Biology has saved local keys, while Chemistry uses legacy keys for lessons without ARES IDs.
  const biology = await planWithLessons(sg1, 4, 'Biology', ['first', 'second', 'third', 'fourth'])
  const chemistry = await planWithLessons(sg2.id, 2, 'Chemistry')
  const unusedChemistry = await planWithLessons(sg2.id, 1, 'Unused Chemistry')
  // This version must stay out of the report even for the Site Administrator.
  await createVersionFixture(payload, {
    planId: unusedChemistry.plan.id,
    subjectGradeId: sg2.id,
    semver: '1.0.1',
  })
  chemistryGrade = sg2.id
  biologyPlan = biology.plan.id
  chemistryPlan = chemistry.plan.id
  unusedChemistryPlan = unusedChemistry.plan.id

  await markCountingStarted(payload)
  ;[keptStart] = rowsOf<{ week: string }>(
    await db().execute(sql`SELECT "week" FROM "usage_counts" WHERE ${marker}`),
  ).map((row) => row.week)
  await db().execute(sql`UPDATE "usage_counts" SET "week" = ${STARTED} WHERE ${marker}`)
  await db().execute(sql`
    UPDATE "usage_seen" SET "period_start" = ${SET_ASIDE} || "period_start"
    WHERE "period_start" LIKE ${`${FIXTURE_YEAR}%`}
  `)

  // Weeks in each term, in holidays and in December; 12 January 2026 is before counting began.
  const weeks = [
    '2027-01-04',
    '2027-01-11',
    '2027-02-01',
    '2027-02-15',
    '2027-03-29',
    '2027-04-19',
    '2027-05-10',
    '2027-06-07',
    '2027-07-26',
    '2027-08-30',
    '2027-09-06',
    '2027-09-20',
    '2027-09-27',
    '2027-10-25',
    '2027-12-13',
    '2026-01-12',
    STARTED,
    '2026-03-09',
    '2026-05-04',
    '2026-08-24',
    '2026-09-07',
    '2026-12-14',
  ]
  const plan1 = { subjectGrade: sg1, planKey: planKeyOf(biology.plan) }
  const plan2 = { subjectGrade: sg2.id, planKey: planKeyOf(chemistry.plan) }
  const lesson = (scope: typeof plan1, version: LessonBundleVersion, number: number) => ({
    ...scope,
    lessonKey: lessonKeyAt(version, number),
  })
  for (const [k, week] of weeks.entries()) {
    await add({ action: 'sign-in', week, count: k + 1 })
    await add({ action: 'plan-opened', week, count: k % 3, ...plan1 })
    if (k % 4 === 1) await add({ action: 'download-word', week, count: 1, ...plan1 })
    if (k % 5 === 2) await add({ action: 'download-pdf', week, count: 2, ...plan2 })
    for (const number of [1, 2, 3, 4]) {
      const scope = lesson(plan1, biology.version, number)
      // Some of these are 0: counted, but never a lesson opened.
      await add({ action: 'lesson-opened', week, count: (k + number) % 3, ...scope })
      if ((k + number) % 4 === 0) {
        await add({ action: 'download-quick-check', week, count: number, ...scope })
      }
      if ((k * number) % 7 === 3) await add({ action: 'emailed', week, count: 1, ...scope })
    }
    await add({
      action: 'download-presentation',
      week,
      count: week === '2027-09-27' ? 1 : k % 2,
      ...lesson(plan2, chemistry.version, 1),
    })
    await add({ action: 'lesson-opened', week, count: 1, ...lesson(plan2, chemistry.version, 2) })
    await add({
      action: 'download-answer-key',
      week,
      count: 3,
      subjectGrade: DELETED_GRADE,
      planKey: `plan:${DELETED_GRADE}`,
      lessonKey: 'gone',
    })
  }
  // The whole plan emailed once, in Term 3.
  await add({ action: 'emailed', week: '2027-09-20', count: 1, ...plan1 })

  const snapshot = (
    action: 'unique-users' | 'unique-users-so-far',
    periodKind: 'week' | 'term' | 'year',
    periodStart: string,
    week: string,
    count: number,
    subjectGrade?: number,
  ) => add({ action, periodKind, periodStart, week, count, subjectGrade })
  for (const subjectGrade of [undefined, sg1]) {
    const more = subjectGrade ? 1 : 0
    // Last year's terms and year. Term 1: one number from before counting began, one after.
    await snapshot('unique-users-so-far', 'term', '2026-T1', '2026-01-19', 9, subjectGrade)
    await snapshot('unique-users-so-far', 'term', '2026-T1', '2026-03-09', 3 + more, subjectGrade)
    await snapshot('unique-users-so-far', 'term', '2026-T2', '2026-05-04', 2 + more, subjectGrade)
    await snapshot('unique-users-so-far', 'term', '2026-T3', '2026-08-24', 2 + more, subjectGrade)
    await snapshot('unique-users-so-far', 'term', '2026-T3', '2026-09-07', 4 + more, subjectGrade)
    await snapshot(
      'unique-users-so-far',
      'year',
      '2026-01-01',
      '2026-09-07',
      9 + more,
      subjectGrade,
    )
    await snapshot('unique-users', 'year', '2026-01-01', '2026-12-28', 10 + more, subjectGrade)
    // This year's terms.
    await snapshot('unique-users-so-far', 'term', '2027-T1', '2027-01-25', 3 + more, subjectGrade)
    await snapshot('unique-users-so-far', 'term', '2027-T1', '2027-02-15', 4 + more, subjectGrade)
    // Term 2: so-far numbers, then the final number and a so-far number in its last week.
    await snapshot('unique-users-so-far', 'term', '2027-T2', '2027-05-10', 2 + more, subjectGrade)
    await snapshot('unique-users-so-far', 'term', '2027-T2', '2027-06-07', 5 + more, subjectGrade)
    await snapshot('unique-users-so-far', 'term', '2027-T2', '2027-07-26', 6 + more, subjectGrade)
    await snapshot('unique-users', 'term', '2027-T2', '2027-07-26', 8 + more, subjectGrade)
    // Term 3, with a week missing (13 September).
    for (const [w, week] of ['2027-08-30', '2027-09-06', '2027-09-20', '2027-10-25'].entries()) {
      await snapshot('unique-users-so-far', 'term', '2027-T3', week, 3 + w + more, subjectGrade)
    }
    // The year, with a final number after the last week any report here reads.
    await snapshot(
      'unique-users-so-far',
      'year',
      '2027-01-01',
      '2027-02-15',
      7 + more,
      subjectGrade,
    )
    await snapshot(
      'unique-users-so-far',
      'year',
      '2027-01-01',
      '2027-09-20',
      11 + more,
      subjectGrade,
    )
    await snapshot('unique-users', 'year', '2027-01-01', '2027-12-27', 12 + more, subjectGrade)
    // Weeks.
    await snapshot('unique-users', 'week', '2027-09-20', '2027-09-20', 2 + more, subjectGrade)
    await snapshot(
      'unique-users-so-far',
      'week',
      '2027-09-27',
      '2027-09-27',
      1 + more,
      subjectGrade,
    )
  }
  // Chemistry's only Term 3 number is from the week before the term began: still its number.
  await snapshot('unique-users-so-far', 'term', '2027-T3', '2027-08-23', 2, sg2.id)
  // A deleted subject-grade's number shows nowhere.
  await snapshot('unique-users-so-far', 'term', '2027-T3', '2027-09-06', 4, DELETED_GRADE)
}, 180_000)

afterAll(async () => {
  if (!fx) return
  if (countIds.length) {
    await fx.payload.delete({
      collection: 'usage-counts',
      where: { id: { in: countIds } },
      overrideAccess: true,
    })
  }
  if (keptStart) {
    await db().execute(sql`UPDATE "usage_counts" SET "week" = ${keptStart} WHERE ${marker}`)
  }
  await db().execute(sql`
    UPDATE "usage_seen" SET "period_start" = SUBSTRING("period_start" FROM ${SET_ASIDE.length + 1}::integer)
    WHERE "period_start" LIKE ${`${SET_ASIDE}%`}
  `)
  await fx.teardown()
})

it.each(REPORT_PERIODS.flatMap((period) => DAYS.map((day) => [period, day] as const)))(
  'gives the same %s report as the Payload reads on %s',
  async (period, day) => {
    for (const user of [fx.users.siteAdmin, fx.users.subjectAdmin] as User[]) {
      const req = await createLocalReq({ user }, fx.payload)
      const before = await readUsageReportBefore(req, user, period, day)
      const report = await readUsageReport(req, user, period, day)
      expect(report).toEqual(before)
      if (day === DAYS[0]) {
        // Both roles count Official lessons in a different subject-grade in every period.
        expect(report.unusedPlans.find(({ id }) => id === unusedChemistryPlan)?.lessons).toEqual([
          { number: 1, title: 'Lesson 1', opened: false, timesOpened: 0 },
        ])
        expect(report.usedLessons.find(({ plan }) => plan === chemistryPlan)).toMatchObject({
          subjectGrade: chemistryGrade,
          number: 1,
          title: 'Lesson 1',
        })
      }
    }
  },
)

it('exercises each case it compares', async () => {
  const user = fx.users.subjectAdmin
  const req = await createLocalReq({ user }, fx.payload)
  const term = await readUsageReport(req, user, 'term', DAYS[0])
  const biology = term.subjects.find((block) => block.id === fx.subjectGrade.id)!
  const chemistry = term.subjects.find((block) => block.id === chemistryGrade)!
  // Term 3: 13 September has no number and shows the one before it.
  expect(biology.weekly[0]!.unique).toEqual([4, 5, 5, 6, 6])
  // Term 2's first five weeks: the 10 May number.
  expect(biology.counts[1]!['unique-users']).toBe(3)
  // Chemistry's number from before Term 3 began.
  expect(chemistry.counts[0]!['unique-users']).toBe(2)
  // Term 3 last year, its first five weeks (24 August to 21 September 2026).
  expect(biology.weekly[2]).toEqual({
    opened: [5, 0, 3, 0, 0],
    downloads: [1, 0, 4, 0, 0],
    unique: [3, 3, 5, 5, 5],
  })
  expect(biology.counts[2]!['unique-users']).toBe(5)
  // This week: lesson 2 was emailed and lesson 4 downloaded; lesson 1 was opened, and lesson 3 only
  // with a count of 0, which is not opened.
  const week = await readUsageReport(req, user, 'week', DAYS[0])
  expect(week.unusedPlans.find((plan) => plan.id === biologyPlan)?.lessons).toEqual([
    { number: 1, title: 'Lesson 1', opened: true, timesOpened: 1 },
    { number: 3, title: 'Lesson 3', opened: false, timesOpened: 0 },
  ])
  // Weeks before counting began (February 2026) are empty in last year's chart; each year's final
  // number is after the weeks compared.
  const year = await readUsageReport(req, user, 'year', DAYS[0])
  expect(year.school.weekly[1]!.opened.slice(0, 6).map((value) => value == null)).toEqual([
    true,
    true,
    true,
    true,
    true,
    false,
  ])
  const biologyYear = year.subjects.find((block) => block.id === fx.subjectGrade.id)!
  expect(biologyYear.counts[0]!['unique-users']).toBe(12)
  expect(biologyYear.counts[1]!['unique-users']).toBe(10)
})

it('reads one unique-users number per week: the final one where the week has both', async () => {
  const { unique } = await readUsageRows(fx.payload, 'term', () => [
    { index: 0, firstWeek: '2027-05-03', lastWeek: '2027-07-26', uniqueStart: '2027-T2' },
  ])
  const biology = unique
    .filter((row) => row.subjectGrade === fx.subjectGrade.id)
    .sort((a, b) => a.week.localeCompare(b.week))
  expect(biology).toEqual([
    { column: 0, subjectGrade: fx.subjectGrade.id, week: '2027-05-10', count: 3, newest: false },
    { column: 0, subjectGrade: fx.subjectGrade.id, week: '2027-06-07', count: 6, newest: false },
    { column: 0, subjectGrade: fx.subjectGrade.id, week: '2027-07-26', count: 9, newest: true },
  ])
})

it('refuses a Teacher', async () => {
  const user = fx.users.teacher
  const req = await createLocalReq({ user }, fx.payload)
  await expect(readUsageReport(req, user, 'all', DAYS[0])).rejects.toMatchObject({ status: 403 })
})
