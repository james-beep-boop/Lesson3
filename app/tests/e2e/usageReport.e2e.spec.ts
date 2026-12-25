import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

import { countKey, lessonKeyAt, planKeyOf, usageWeek } from '../../src/lib/usageCounts'
import type { SubjectGrade, UsageCount } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { openPanel, panelRegion, panelTrigger } from '../helpers/manageUi'

let fx: RoleFixture
let second: SubjectGrade
let other: SubjectGrade
// Long enough to be shortened on a phone.
const usedTitle = 'Downloaded lesson about the structure of the cell membrane'
const openedTitle = 'Opened lesson about using a light microscope safely'

/** This week's lesson use, so all three charts have something to draw. */
async function addLessonUse() {
  const { payload, subjectGrade } = fx
  const plan = await payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Usage charts`, subjectGrade: subjectGrade.id },
    overrideAccess: true,
  })
  const content = minimalBundleContent()
  const version = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      lessons: [usedTitle, openedTitle].map((title, index) => ({
        ...content.lessons[0],
        number: index + 1,
        title,
      })),
      lessonPlan: plan.id,
      subjectGrade: subjectGrade.id,
      semver: '1.0.0',
      title: `${MARK}Usage charts v1.0.0`,
    } as never,
    overrideAccess: true,
  })
  await payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: version.id },
    overrideAccess: true,
  })
  const uses: [UsageCount['action'], number, number][] = [
    ['lesson-opened', 1, 3],
    ['download-presentation', 1, 2],
    ['lesson-opened', 2, 4],
  ]
  for (const [action, lesson, count] of uses) {
    const row = {
      action,
      week: usageWeek(new Date()),
      subjectGrade: subjectGrade.id,
      planKey: planKeyOf(plan),
      lessonKey: lessonKeyAt(version, lesson),
      count,
    }
    await payload.create({
      collection: 'usage-counts',
      data: { ...row, key: countKey(row) },
      overrideAccess: true,
    })
  }
}

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const addGrade = (grade: number) =>
    fx.payload.create({
      collection: 'subject-grades',
      data: { subject: fx.subject.id, grade },
      overrideAccess: true,
    })
  second = await addGrade(10)
  other = await addGrade(11)
  await fx.payload.update({
    collection: 'users',
    id: fx.users.subjectAdmin.id,
    data: {
      assignments: [fx.subjectGrade, second].map(({ id }) => ({
        role: 'subjectAdmin',
        subjectGrade: id,
      })),
    },
    overrideAccess: true,
  })
  await addLessonUse()
})

test.afterAll(async () => {
  if (!fx) return
  await fx.payload.delete({
    collection: 'usage-counts',
    where: { subjectGrade: { equals: fx.subjectGrade.id } },
    overrideAccess: true,
  })
  await fx.teardown()
})

for (const width of [1280, 360]) {
  test(`downloads the selected term and handles failed downloads at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    await openPanel(page, 'Usage')
    const panel = await panelRegion(page, 'Usage')
    const switcher = panel.getByRole('group', { name: 'Usage period' })
    for (const [choice, label] of [
      ['Week', 'Download week counts (.csv)'],
      ['Year', 'Download year counts (.csv)'],
      ['All time', 'Download all-time counts (.csv)'],
      ['Term', 'Download term counts (.csv)'],
    ]) {
      await switcher.getByRole('button', { name: choice, exact: true }).click()
      await expect(panel.getByRole('button', { name: label, exact: true })).toBeEnabled()
    }
    const button = panel.getByRole('button', { name: 'Download term counts (.csv)' })
    const headers = panel
      .getByRole('table', { name: 'Whole school usage' })
      .getByRole('columnheader')
    await expect(headers.first()).toHaveText(/^T[1-3] \d{4}/)
    const termColumns = await headers.evaluateAll((columns) =>
      columns.map(
        (column) =>
          `${column.firstChild?.textContent} (${column.querySelector('span')?.textContent})`,
      ),
    )
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()])
    expect(download.suggestedFilename()).toMatch(
      /^content-manager-usage-term-\d{4}-\d{2}-\d{2}\.csv$/,
    )
    const csv = await readFile(await download.path(), 'utf8')
    expect(csv.split('\r\n')[0]).toBe(['Block', 'Count', ...termColumns].join(','))

    const unexpectedDownloads: string[] = []
    page.on('download', (file) => unexpectedDownloads.push(file.suggestedFilename()))
    const csvUrl = `${BASE}/api/usage-counts.csv?period=term`
    for (const status of [503, 200]) {
      await page.route(csvUrl, (route) => route.fulfill({ status, json: { errors: [] } }), {
        times: 1,
      })
      await Promise.all([page.waitForResponse(csvUrl), button.click()])
      await expect(panel.getByRole('alert')).toHaveText(
        'The numbers could not be downloaded. Try again.',
      )
      expect(unexpectedDownloads).toEqual([])
    }

    await page.context().clearCookies({ name: 'payload-token' })
    const [expired] = await Promise.all([page.waitForResponse(csvUrl), button.click()])
    expect(expired.status()).toBe(401)
    const alert = panel.getByRole('alert')
    await expect(alert).toHaveText('Your sign-in has ended. Sign in again, then try once more.')
    await expect(alert.getByRole('link', { name: 'Sign in again' })).toHaveAttribute(
      'href',
      '/login',
    )
    expect(unexpectedDownloads).toEqual([])
    for (const element of [button, alert]) {
      const box = await element.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    }
  })

  test(`Site Administrator opens Usage and the switch stays pinned at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 800 })
    const requests: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/usage-report') requests.push(url.searchParams.get('period')!)
    })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    await expect(panelTrigger(page, 'Usage')).toHaveAttribute('aria-expanded', 'false')
    expect(requests).toEqual([])
    await openPanel(page, 'Usage')
    const panel = await panelRegion(page, 'Usage')
    const switcher = panel.getByRole('group', { name: 'Usage period' })
    await expect(switcher.getByRole('button', { name: 'Week', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(panel.getByRole('status')).not.toHaveText('Loading usage…')
    await switcher.getByRole('button', { name: 'Year' }).click()
    const school = panel.getByRole('table', { name: 'Whole school usage' })
    await expect(school.getByRole('columnheader', { name: /^\d{4}/ }).first()).toBeVisible()
    const blocks = panel.locator('details:has(> summary > strong)')
    await expect(blocks.first().locator('summary').first()).toContainText('Whole school')
    await expect(blocks.first()).toHaveAttribute('open', '')
    await expect(panel.getByRole('heading', { name: 'Subjects and grades' })).toBeVisible()
    await expect(
      panel.locator('summary').filter({ hasText: fx.subjectGrade.displayName! }),
    ).toContainText(/unique users?$/)
    expect(await panel.locator('details[open] > summary > strong').allTextContents()).toEqual([
      'Whole school',
    ])
    expect(requests).toEqual(['week', 'year'])

    const choices = switcher.getByRole('button')
    await expect(choices).toHaveCount(4)
    const choiceBounds = await choices.evaluateAll((buttons) =>
      buttons.map((button) => {
        const { left, right, height } = button.getBoundingClientRect()
        return { left, right, height }
      }),
    )
    for (const [index, { left, height }] of choiceBounds.entries()) {
      expect(height).toBeGreaterThanOrEqual(44)
      if (index > 0) expect(left - choiceBounds[index - 1]!.right).toBeGreaterThanOrEqual(4)
    }

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    const tableFits = await school.evaluate((table) => ({
      right: table.getBoundingClientRect().right,
      viewport: document.documentElement.clientWidth,
      width: table.clientWidth,
      contentWidth: table.scrollWidth,
    }))
    expect(tableFits.right).toBeLessThanOrEqual(tableFits.viewport)
    expect(tableFits.contentWidth).toBeLessThanOrEqual(tableFits.width)

    const charts = panel.getByRole('region', { name: 'Charts' })
    const chooser = charts.getByLabel('Show charts for')
    await expect(chooser.locator('option').first()).toHaveText('Whole school')
    await expect(charts.getByRole('img', { name: /^Line chart of each week\./ })).toBeVisible()
    await chooser.selectOption({ label: other.displayName! })
    await expect(
      charts.getByText(
        'No presentations or supporting files were downloaded or emailed for a lesson in this period.',
      ),
    ).toBeVisible()
    await expect(
      charts.getByText(
        'No lesson was opened on the lesson page without being downloaded or emailed in this period.',
      ),
    ).toBeVisible()
    // This test's own subject-grade, so other tests' lessons stay out of its bars. All three
    // charts draw, each with its words for screen readers.
    await chooser.selectOption({ label: fx.subjectGrade.displayName! })
    await expect(
      charts.getByRole('img', { name: /^Most downloaded or emailed files by lesson, bar chart\./ }),
    ).toHaveAccessibleName(new RegExp(`Lesson 1: ${usedTitle} \\(.+\\), 2 downloads and 0 emails`))
    await expect(
      charts.getByRole('img', {
        name: /^Lessons opened on the lesson page but not downloaded or emailed, bar chart\./,
      }),
    ).toHaveAccessibleName(new RegExp(`Lesson 2: ${openedTitle} \\(.+\\), 4 times opened`))
    await expect(charts.locator('canvas')).toHaveCount(3)
    const chartsFit = await charts.evaluate((section) => ({
      right: section.getBoundingClientRect().right,
      viewport: document.documentElement.clientWidth,
    }))
    expect(chartsFit.right).toBeLessThanOrEqual(chartsFit.viewport)
    await charts.scrollIntoViewIfNeeded()
    await testInfo.attach(`usage-charts-${width}px`, {
      body: await charts.screenshot(),
      contentType: 'image/png',
    })

    await panelTrigger(page, 'Usage').evaluate((trigger) =>
      trigger.scrollIntoView({ block: 'start' }),
    )
    await testInfo.attach(`usage-${width}px`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
    await page.evaluate(() => window.scrollBy(0, 300))
    await expect
      .poll(() =>
        switcher.evaluate((node) => Math.round(node.parentElement!.getBoundingClientRect().top)),
      )
      .toBe(0)
    await expect(switcher).toBeInViewport()
    await testInfo.attach(`usage-sticky-${width}px`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
  })
}

test('Subject Administrator sees both of their grades before Whole school and other grades', async ({
  page,
}) => {
  await loginAs(page, fx, 'subjectAdmin')
  await page.goto(`${BASE}/manage?open=usage`)
  await expect(panelTrigger(page, 'Usage')).toHaveAttribute('aria-expanded', 'true')
  const panel = await panelRegion(page, 'Usage')
  await panel.getByRole('button', { name: 'Week', exact: true }).click()
  await expect(panel.getByRole('columnheader', { name: /This week/ }).first()).toBeVisible()
  await expect(panel.locator('details[open] > summary > strong')).toHaveText([
    second.displayName!,
    fx.subjectGrade.displayName!,
  ])
  const summaries = panel
    .locator('summary')
    .filter({ hasText: /Yours|Whole school|Other subjects and grades/ })
  expect(await summaries.allTextContents()).toEqual([
    expect.stringContaining('Yours'),
    expect.stringContaining('Yours'),
    expect.stringContaining('Whole school'),
    'Other subjects and grades',
  ])
  await expect(panel.getByRole('table', { name: 'Whole school usage' })).toHaveCount(0)
  await expect(panel.getByLabel('Show charts for').locator('option').first()).toHaveText(
    second.displayName!,
  )
  const others = panel.locator('summary').filter({ hasText: 'Other subjects and grades' })
  await expect(others.locator('..')).not.toHaveAttribute('open', '')
  await others.click()
  const otherGrade = panel.locator('summary').filter({ hasText: other.displayName! })
  await expect(otherGrade).toContainText(/unique users?$/)
  await expect(otherGrade.locator('..')).not.toHaveAttribute('open', '')
})

for (const role of ['teacher', 'editor'] as const) {
  test(`Usage is unavailable to a Teacher ${role === 'editor' ? 'with' : 'without'} editing access`, async ({
    page,
  }) => {
    await loginAs(page, fx, role)
    await page.goto(`${BASE}/manage?open=usage`)
    await expect(panelTrigger(page, 'Usage')).toHaveCount(0)
    expect((await page.request.get(`${BASE}/api/usage-report?period=term`)).status()).toBe(403)
  })
}
