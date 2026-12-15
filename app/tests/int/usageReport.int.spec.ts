import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { readUsageReport } from '../../src/lib/usageReport'
import { countKey, lessonKeyAt, planKeyOf } from '../../src/lib/usageCounts'
import type { UsageCount } from '../../src/payload-types'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 120_000)

afterAll(async () => {
  if (!fx) return
  await fx.payload.delete({
    collection: 'usage-counts',
    where: { subjectGrade: { equals: fx.subjectGrade.id } },
    overrideAccess: true,
  })
  await fx.teardown()
})

it('distinguishes a counted week with no activity from a week before counting started', async () => {
  const req = await createLocalReq({ user: fx.users.subjectAdmin }, fx.payload)
  const {
    docs: [start],
  } = await fx.payload.find({
    collection: 'usage-counts',
    where: { action: { equals: 'counting-started' } },
    req,
    overrideAccess: false,
  })
  expect(start).toBeDefined()
  const report = await readUsageReport(req, fx.users.subjectAdmin, 'week', new Date(start!.week))
  expect(report.subjects.find(({ id }) => id === fx.subjectGrade.id)).toMatchObject({
    counts: [{}, null],
    notUsed: { total: 1, unused: 1, opened: 0 },
  })
})

it('uses Official lessons and the selected weeks for the activity totals and unused list', async () => {
  const { payload, subjectGrade, users } = fx
  const plan = await payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Lesson use`, subjectGrade: subjectGrade.id },
    overrideAccess: true,
  })
  const content = minimalBundleContent()
  const titles = ['Opened', 'Never opened', 'Presentation downloaded', 'File downloaded', 'Emailed']
  const version = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      lessons: titles.map((title, index) => ({
        ...content.lessons[0],
        number: index + 1,
        title,
        lessonId: index % 2 === 0 ? `${MARK}${index}` : undefined,
      })),
      lessonPlan: plan.id,
      subjectGrade: subjectGrade.id,
      semver: '1.0.0',
      title: `${MARK}Lesson use v1.0.0`,
    } as never,
    overrideAccess: true,
  })
  await payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: version.id },
    overrideAccess: true,
  })

  const today = new Date('2038-01-21T12:00:00Z')
  const week = '2038-01-18'
  const lastWeek = '2038-01-11'

  async function add(
    action: UsageCount['action'],
    options: Partial<Omit<UsageCount, 'id' | 'key' | 'action'>> = {},
  ) {
    const row = { action, week, subjectGrade: subjectGrade.id, count: 1, ...options }
    await payload.create({
      collection: 'usage-counts',
      data: { ...row, key: countKey(row) },
      overrideAccess: true,
    })
  }

  const target = (n: number) => ({ planKey: planKeyOf(plan), lessonKey: lessonKeyAt(version, n) })
  await add('lesson-opened', target(1))
  await add('download-pdf', { week: lastWeek, planKey: planKeyOf(plan) })
  await add('download-word', { planKey: planKeyOf(fx.plan) })
  await add('download-presentation', target(3))
  await add('download-quick-check', target(4))
  await add('emailed', target(5))
  await add('unique-users-so-far', { periodKind: 'week', periodStart: week, count: 3 })
  await add('unique-users', { week: lastWeek, periodKind: 'week', periodStart: lastWeek, count: 2 })

  const req = await createLocalReq({ user: users.subjectAdmin }, payload)
  const report = await readUsageReport(req, users.subjectAdmin, 'week', today)
  const subject = report.subjects.find(({ id }) => id === subjectGrade.id)
  expect(subject).toMatchObject({
    yours: true,
    notUsed: { total: 6, unused: 2, opened: 1 },
    counts: [
      {
        'unique-users': 3,
        'lesson-opened': 1,
        'download-word': 1,
        'download-presentation': 1,
        'download-quick-check': 1,
        emailed: 1,
      },
      { 'unique-users': 2, 'download-pdf': 1 },
    ],
  })
  expect(subject?.counts[0]).not.toHaveProperty('download-pdf')
  expect(report.school.counts[0]?.['download-quick-check']).toBeGreaterThanOrEqual(1)
  expect(report.unusedPlans.filter((entry) => entry.subjectGrade === subjectGrade.id)).toEqual([
    {
      id: plan.id,
      subjectGrade: subjectGrade.id,
      title: expect.any(String),
      lessons: [
        { number: 1, title: 'Opened', opened: true, timesOpened: 1 },
        { number: 2, title: 'Never opened', opened: false, timesOpened: 0 },
      ],
    },
  ])
  expect(
    report.usedLessons
      .filter((entry) => entry.plan === plan.id)
      .map(({ number, downloaded, emailed }) => ({ number, downloaded, emailed })),
  ).toEqual([
    { number: 3, downloaded: 1, emailed: 0 },
    { number: 4, downloaded: 1, emailed: 0 },
    { number: 5, downloaded: 0, emailed: 1 },
  ])
  expect(report.weeks).toEqual([[week], [lastWeek]])
  expect(subject?.weekly).toEqual([
    { opened: [1], downloads: [3], unique: [3] },
    { opened: [0], downloads: [1], unique: [2] },
  ])

  const all = await readUsageReport(req, users.subjectAdmin, 'all', today)
  expect(all.subjects.find(({ id }) => id === subjectGrade.id)).toMatchObject({
    notUsed: { total: 6, unused: 0, opened: 0 },
    counts: [{ 'download-word': 1, 'download-pdf': 1 }],
  })
  expect(all.unusedPlans.filter((entry) => entry.subjectGrade === subjectGrade.id)).toEqual([])
})
