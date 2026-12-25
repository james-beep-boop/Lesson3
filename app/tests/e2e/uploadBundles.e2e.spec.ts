/** ZIP import reporting on the combined upload page, against a disposable database and running app. */
import { copyFile, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { test, expect, type Locator, type Page, type Request } from '@playwright/test'

import { makeFullGrade } from '../../scripts/make-full-grade'

import cellStructure from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { ARES_PART_BYTES, MAX_ARES_DIRECT_BYTES } from '../../src/ingest/aresUpload/limits'
import { rawToBundle } from '../../src/ingest/toBundle'
import { relId } from '../../src/lib/relId'
import { stripIds } from '../../src/lib/stripIds'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { expectGapUnderLabel } from '../helpers/labelGap'
import { MARK, minimalResourceLinks, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotV2Release, stubArt } from '../helpers/pilotV2Fixture'

let fx: RoleFixture

// A report row, found by the full path its grey short file name carries as a tooltip.
const reportRow = (page: Page, file: string) =>
  page.locator('.ares-upload__rows > li').filter({ has: page.getByTitle(file, { exact: true }) })
const rowStatus = (page: Page, file: string) =>
  reportRow(page, file).locator('.ares-upload__status')

// True when the page scrolls sideways at the current width.
const sideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

async function importWithoutFiles(page: Page, button: Locator, receipt: string) {
  const requests: Request[] = []
  const observe = (request: Request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/ares-upload')
      requests.push(request)
  }
  page.on('request', observe)
  try {
    await button.click()
    await expect(page.getByText(receipt, { exact: true })).toBeVisible()
  } finally {
    page.off('request', observe)
  }
  const forms = await Promise.all(
    requests.map((request) => {
      const body = request.postDataBuffer()
      expect(body).not.toBeNull()
      return new Response(Uint8Array.from(body!), { headers: request.headers() }).formData()
    }),
  )
  expect(forms.map((form) => form.get('action'))).toEqual(['select', 'import'])
  for (const form of forms) {
    expect(form.get('uploadId')).toBeTruthy()
    expect(form.get('uploadId')).toBe(forms[0].get('uploadId'))
    expect(Array.from(form.values()).every((field) => typeof field === 'string')).toBe(true)
  }
}

// Rows that need nothing fold into one line per kind, behind **Show details**. This opens them all.
async function openAllDetails(page: Page) {
  const closed = page.locator('.ares-upload__groups > li > details:not([open]) > summary')
  for (let left = await closed.count(); left > 0; left--) await closed.first().click()
}

const raw = (id: string, subject = fx.subject.name, grade = fx.subjectGrade.grade) => ({
  schemaVersion: '1.0.0',
  META: {
    subject,
    grade,
    substrand_id: id,
    substrand_name: `${MARK}${id}`,
    titleDoc: `${MARK}ZIP ${id}`,
  },
  UNIT: null,
  LESSONS: [
    {
      number: 1,
      title: `${MARK}Lesson`,
      duration: '40 minutes',
      slo: { purpose: 'p', knowledge: 'k', skills: 's', attitudes: 'a', keyInquiry: 'q' },
      framework: [
        {
          phase: 'Predict Phase',
          learnerExperience: 'x',
          teacherMoves: 'y',
          sensemakingStrategy: 'z',
          formativeAssessment: 'w',
        },
      ],
      resourceLinks: minimalResourceLinks(),
      summaryTablePrompt: { observed: 'o', learned: 'l', explained: 'e' },
    },
  ],
  // With all three documents the plan carries no notes, so a new one folds into its group's line.
  FINAL_EXPLANATION: cellStructure.FINAL_EXPLANATION,
  SUMMARY_TABLE: {
    ...cellStructure.SUMMARY_TABLE,
    lessons: cellStructure.SUMMARY_TABLE.lessons.slice(0, 1),
  },
})

test.describe('ZIP upload report', () => {
  test.setTimeout(120_000)
  test.beforeAll(async () => {
    fx = await setupRoleFixture()
  })
  test.afterAll(async () => {
    await fx?.teardown()
  })

  for (const mode of ['clean', 'retry', 'resume', 'reload', 'foreground'] as const) {
    test(`checks a ZIP over 64 MB and imports the checked copy (${mode})`, async ({
      page,
    }, testInfo) => {
      await loginAs(page, fx, 'siteAdmin')
      await page.goto(`${BASE}/ares-upload`)
      const content = raw(`99.stagedBrowserZip${mode}`)
      const zip = await new JSZip()
        .file('plan.json', JSON.stringify(content))
        .file('padding.bin', Buffer.alloc(MAX_ARES_DIRECT_BYTES), { compression: 'STORE' })
        .generateAsync({ type: 'nodebuffer' })
      expect(zip.length).toBeGreaterThan(MAX_ARES_DIRECT_BYTES)
      await mkdir(testInfo.outputDir, { recursive: true })
      const filename = testInfo.outputPath('large.zip')
      await writeFile(filename, zip)

      const interruptedAt = 2 * ARES_PART_BYTES
      const percent = Math.floor((interruptedAt / zip.length) * 100)
      const attempts: number[] = []
      let starts = 0
      let resumes = 0
      let failures = mode === 'clean' ? 0 : mode === 'retry' ? 2 : 4
      await page.route('**/api/ares-upload', async (route) => {
        // The action and offset precede the file part in the multipart body.
        const fields = route.request().postDataBuffer()?.subarray(0, 1_024).toString() ?? ''
        const action = /name="action"\r\n\r\n([^\r]+)/.exec(fields)?.[1]
        if (action === 'start-zip') starts++
        if (action === 'zip-status' && fields.includes('name="stagedZip"')) resumes++
        if (action === 'zip-part') {
          const offset = Number(/name="offset"\r\n\r\n(\d+)/.exec(fields)?.[1])
          attempts.push(offset)
          if (offset === interruptedAt && failures > 0) {
            failures--
            await route.abort('failed')
            return
          }
        }
        await route.continue()
      })

      const files = page.getByLabel('Files', { exact: true })
      try {
        await files.setInputFiles(filename)
        await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
        if (mode === 'retry') {
          await expect.poll(() => failures).toBe(1)
          await expect(page.getByText(`Uploading… ${percent}%`, { exact: true })).toBeVisible()
        }
        if (mode === 'resume' || mode === 'reload' || mode === 'foreground') {
          await expect(
            page.getByText(`Upload paused at ${percent}%. Check the WiFi, then press Resume.`),
          ).toBeVisible({ timeout: 45_000 })
          await expect(
            page.getByRole('button', { name: 'Cancel upload', exact: true }),
          ).toBeVisible()
          expect(attempts).toEqual([0, ARES_PART_BYTES, ...Array<number>(4).fill(interruptedAt)])
          if (mode === 'reload') {
            await page.reload()
            await files.setInputFiles(filename)
            await expect(page.getByText(`Resume the earlier upload (${percent}%)?`)).toBeVisible()
          }
          if (mode === 'foreground') {
            await page.evaluate(() => {
              Object.defineProperty(document, 'visibilityState', { value: 'visible' })
              document.dispatchEvent(new Event('visibilitychange'))
              document.dispatchEvent(new Event('visibilitychange'))
            })
          } else {
            await page.getByRole('button', { name: 'Resume', exact: true }).click()
          }
        }
        await expect(page.getByText('Lesson plans: 1 new', { exact: true })).toBeVisible({
          timeout: 45_000,
        })
      } finally {
        await unlink(filename)
      }
      const complete = Array.from(
        { length: Math.ceil(zip.length / ARES_PART_BYTES) },
        (_, index) => index * ARES_PART_BYTES,
      )
      const failed = mode === 'clean' ? 0 : mode === 'retry' ? 2 : 4
      expect(attempts).toEqual([
        ...complete.slice(0, 2),
        ...Array<number>(failed).fill(interruptedAt),
        ...complete.slice(2),
      ])
      expect(starts).toBe(1)
      expect(resumes).toBe(mode === 'clean' || mode === 'retry' ? 0 : 1)
      await importWithoutFiles(
        page,
        page.getByRole('button', { name: 'Import 1 file', exact: true }),
        'Imported 1 lesson plan.',
      )
      await openAllDetails(page)
      await expect(rowStatus(page, 'large.zip/plan.json')).toHaveText('Added')
      await expect(rowStatus(page, 'large.zip/padding.bin')).toHaveText('Not a known file type')
      const {
        docs: [plan],
      } = await fx.payload.find({
        collection: 'lesson-plans',
        where: { title: { equals: content.META.titleDoc } },
        depth: 0,
      })
      const version = await fx.payload.findByID({
        collection: 'lesson-bundle-versions',
        id: relId(plan.officialVersion)!,
        depth: 0,
      })
      expect(version.lessons).toMatchObject([
        { title: content.LESSONS[0].title, slo: content.LESSONS[0].slo },
      ])
    })
  }

  test('imports valid files and shows rejected and skipped filenames after refresh', async ({
    page,
  }, testInfo) => {
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/ares-upload`)
    const zip = new JSZip()
      .file('first.json', JSON.stringify(raw('99.browserZip1')))
      .file('broken.json', '{broken')
      .file('invalid.json', JSON.stringify({ ...raw('99.browserZip4'), schemaVersion: '99.0.0' }))
      .file('folder/last.json', JSON.stringify(raw('99.browserZip2')))
      .file('readme.txt', 'Notes')
    const filesInput = page.getByLabel('Files', { exact: true })
    await filesInput.setInputFiles({
      name: 'lessons.zip',
      mimeType: 'application/zip',
      buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    })
    await expect(filesInput).toHaveValue(/lessons\.zip$/)
    await expect(page.getByLabel('Folder', { exact: true })).toHaveValue('')
    await expect(page.getByText('1 file selected.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    const checkReport = page.getByRole('group', { name: 'Check the files' })
    const attention = checkReport.getByRole('list', { name: 'Needs your attention' })
    const summary = checkReport.getByText('Lesson plans: 2 new', { exact: true })
    const importButton = checkReport.getByRole('button', { name: 'Import 2 files', exact: true })
    await expect(checkReport.getByText('Found 5 files.', { exact: true })).toBeVisible()
    await expect(importButton).toHaveCount(1)
    // The import button comes first, in the box at the top, then the files that need
    // attention, then the folded lines under Everything else.
    await expect(attention.locator(':scope > li')).toHaveCount(3)
    await expect(attention.or(summary).or(importButton)).toHaveCount(3)
    const tops = await Promise.all(
      [importButton, attention, summary].map(async (item) => (await item.boundingBox())!.y),
    )
    expect(tops).toEqual([...tops].sort((a, b) => a - b))
    for (const file of ['broken.json', 'invalid.json', 'readme.txt'])
      await expect(rowStatus(page, `lessons.zip/${file}`)).toHaveText('Not a known file type')
    await expect(
      reportRow(page, 'lessons.zip/invalid.json').getByText(/schemaVersion: value "99\.0\.0"/),
    ).toBeVisible()
    // The new plans are behind Show details, and name their older format there.
    await expect(reportRow(page, 'lessons.zip/folder/last.json')).toBeHidden()
    await openAllDetails(page)
    await expect(rowStatus(page, 'lessons.zip/folder/last.json')).toHaveText('New')
    await expect(rowStatus(page, 'lessons.zip/first.json')).toHaveText('New')
    await expect(
      checkReport.getByText('This lesson plan uses an older format (1.0.0). It still works.'),
    ).toHaveCount(2)
    await importWithoutFiles(page, importButton, 'Imported 2 lesson plans.')
    await expect(rowStatus(page, 'lessons.zip/broken.json')).toHaveText('Not a known file type')
    await page.screenshot({ path: testInfo.outputPath('mixed-upload.png'), fullPage: true })

    zip.file('broken.json', JSON.stringify(raw('99.browserZip3')))
    zip.file('invalid.json', JSON.stringify(raw('99.browserZip4')))
    const corrected = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    await page
      .getByLabel('Files', { exact: true })
      .setInputFiles({ name: 'lessons.zip', mimeType: 'application/zip', buffer: corrected })
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    await importButton.click()
    await expect(page.getByText('Imported 2 lesson plans.', { exact: true })).toBeVisible()
    await expect(page.getByText('Added new: 2 lesson plans.', { exact: true })).toBeVisible()
    await expect(
      page.getByText('Already here with no change: 2 lesson plans.', { exact: true }),
    ).toBeVisible()
    await openAllDetails(page)
    await expect(rowStatus(page, 'lessons.zip/first.json')).toHaveText('Already here (no change)')
    await expect(rowStatus(page, 'lessons.zip/folder/last.json')).toHaveText(
      'Already here (no change)',
    )
    await expect(rowStatus(page, 'lessons.zip/broken.json')).toHaveText('Added')
    await page
      .getByLabel('Files', { exact: true })
      .setInputFiles({ name: 'lessons.zip', mimeType: 'application/zip', buffer: corrected })
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    await expect(
      checkReport.getByText('Lesson plans: 4 already here (no change)', { exact: true }),
    ).toBeVisible()
    await openAllDetails(page)
    await expect(rowStatus(page, 'lessons.zip/invalid.json')).toHaveText('Already here (no change)')
    await expect(attention.locator(':scope > li')).toHaveCount(1)
    await expect(rowStatus(page, 'lessons.zip/readme.txt')).toHaveText('Not a known file type')
    await expect(
      page.getByRole('button', { name: 'Nothing to import', exact: true }),
    ).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('identical-upload.png'), fullPage: true })

    const openedPicker = page.waitForEvent('filechooser')
    await filesInput.click()
    await openedPicker
    await filesInput.dispatchEvent('cancel')
    await expect(filesInput).toHaveValue(/lessons\.zip$/)
    await expect(checkReport).toBeVisible()

    const reopenedPicker = page.waitForEvent('filechooser')
    await filesInput.click()
    const picker = await reopenedPicker
    await picker.setFiles({
      name: 'lessons.zip',
      mimeType: 'application/zip',
      buffer: corrected,
    })
    await expect(filesInput).toHaveValue(/lessons\.zip$/)
    await expect(checkReport).toHaveCount(0)

    // A completed all-invalid attempt replaces the earlier successes with its own report.
    await filesInput.setInputFiles({
      name: 'bad.zip',
      mimeType: 'application/zip',
      buffer: await new JSZip().file('bad.json', '{').generateAsync({ type: 'nodebuffer' }),
    })
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    await expect(rowStatus(page, 'bad.zip/bad.json')).toHaveText('Not a known file type')
    await expect(
      page.getByRole('button', { name: 'Nothing to import', exact: true }),
    ).toBeDisabled()
    await expect(reportRow(page, 'lessons.zip/folder/last.json')).toHaveCount(0)
  })

  test('shows both plan update choices and starts a new Official after confirmation', async ({
    page,
  }, testInfo) => {
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/ares-upload`)
    const content = raw('99.releaseBrowser')
    const file = () => ({
      name: 'release.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(content)),
    })
    await page.getByLabel('Files', { exact: true }).setInputFiles(file())
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Check the files' })).toBeVisible()
    await expect(page.getByRole('radio', { name: 'Replace (start again at 1.0.0)' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Import 1 file', exact: true }).click()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
    const {
      docs: [plan],
    } = await fx.payload.find({
      collection: 'lesson-plans',
      where: {
        title: { equals: content.META.titleDoc },
        subjectGrade: { equals: fx.subjectGrade.id },
      },
      depth: 0,
    })
    const saved = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(content),
        lessonPlan: plan.id,
        subjectGrade: fx.subjectGrade.id,
        sourceVersion: relId(plan.officialVersion),
        author: fx.users.editor.id,
        semver: '1.0.1',
      } as never,
    })
    content.LESSONS[0].slo.purpose = 'New ARES release purpose'
    await page.getByLabel('Files', { exact: true }).setInputFiles(file())
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    // One question for the changed plan, at the top, with the plan behind its disclosure.
    const question = page.getByRole('group', { name: '1 lesson plan has changed' })
    await question.getByText('Show the 1 lesson plan', { exact: true }).click()
    const releaseRow = reportRow(page, 'release.json')
    await expect(rowStatus(page, 'release.json')).toHaveText('Updates the current copy')
    const replaceMode = question.getByRole('radio', { name: 'Replace (start again at 1.0.0)' })
    const addMode = question.getByRole('radio', { name: 'Add as a new version' })
    const keepMode = question.getByRole('radio', { name: "Don't update these" })
    const replacedDetail =
      "Replaces the Official (version 1.0.0) with a new version 1.0.0. 1 saved version stays, marked 'Based on an older plan'."
    const addedDetail = 'This becomes the new Official version (2.0.0). Earlier versions are kept.'
    // Nothing is picked at the start, and Import stays blocked until an answer is picked.
    for (const mode of [replaceMode, addMode, keepMode]) await expect(mode).not.toBeChecked()
    await expect(
      page.getByText('Choose what to do with the 1 changed lesson plan to continue.', {
        exact: true,
      }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Choose what to do first', exact: true }),
    ).toBeDisabled()
    await addMode.check()
    await expect(releaseRow.getByText(addedDetail, { exact: true })).toBeVisible()
    await keepMode.check()
    await expect(
      page.getByRole('button', { name: 'Nothing to import', exact: true }),
    ).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('release-confirmation.png'), fullPage: true })
    await replaceMode.check()
    await expect(releaseRow.getByText(replacedDetail, { exact: true })).toBeVisible()
    await expect(page.getByText(/to continue\.$/)).toHaveCount(0)
    const password = page.getByLabel('Enter your current password to replace files')
    const passwordNeeded = page.getByRole('button', { name: 'Enter your password to import' })
    const importButton = page.getByRole('button', { name: 'Import 1 file', exact: true })
    // The replacement is red, and the question comes before the password and Import.
    await expect(releaseRow).toHaveClass('ares-upload__replace')
    await expect(
      question
        .locator('legend')
        .or(page.getByText('Enter your current password to replace files', { exact: true }))
        .or(passwordNeeded),
    ).toHaveText([
      '1 lesson plan has changed',
      'Enter your current password to replace files',
      'Enter your password to import',
    ])
    await expect(passwordNeeded).toBeDisabled()
    // #888: the default 1280px width comes last, so the rest of the test runs as before.
    await expectGapUnderLabel(password, testInfo, 'upload', [360, 1280])
    await password.fill('wrong password')
    await importButton.click()
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(
      'That password is not correct.',
    )
    // A failed import keeps the selection, so the same import can be retried.
    await expect(replaceMode).toBeChecked()
    await expect(page.getByText('1 file selected.', { exact: true })).toBeVisible()
    await expect(passwordNeeded).toBeDisabled()
    await password.fill(fx.password)
    await importButton.click()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
    // The import report gives the group one line, with its files behind Show details.
    await expect(
      page
        .getByRole('list', { name: 'Import report' })
        .getByText(
          'Replaced 1 lesson plan. It starts again at version 1.0.0. The old Official is in Manage → Replaced plans and presentations.',
          { exact: true },
        ),
    ).toBeVisible()
    await openAllDetails(page)
    await expect(rowStatus(page, 'release.json')).toHaveText('Added')
    await page.screenshot({ path: testInfo.outputPath('release-imported.png'), fullPage: true })
    const updated = await fx.payload.findByID({ collection: 'lesson-plans', id: plan.id, depth: 0 })
    expect(updated.round).toBe(2)
    expect(relId(updated.officialVersion)).not.toBe(relId(plan.officialVersion))
    await page.context().clearCookies()
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/lessons/${plan.id}`)
    await expect(page.locator('.lesson-context')).toContainText('1.0.0')
    const notice = page.getByRole('note')
    await expect(notice).toContainText(`Updated by ${fx.users.siteAdmin.name} (from ARES) on`)
    await expect(notice.locator('br')).toHaveCount(0)
    await page.goto(`${BASE}/lessons/${plan.id}?version=${saved.id}`)
    await expect(page.locator('.lesson-context')).toContainText('1.0.1 · Based on an older plan')
    await expect(page.getByText(/Updated by .* \(from ARES\) on/)).toHaveCount(0)
  })

  test('confirms Official updates and missing subjects and grades in one round', async ({
    page,
  }, testInfo) => {
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/ares-upload`)
    const updating = raw('99.combinedRelease')
    await page.getByLabel('Files', { exact: true }).setInputFiles({
      name: 'existing.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(updating)),
    })
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    await page.getByRole('button', { name: 'Import 1 file', exact: true }).click()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
    updating.LESSONS[0].slo.purpose = 'Updated in the combined confirmation round'
    const before = await fx.payload.count({ collection: 'lesson-bundle-versions' })
    // A new subject that shares the fixture's long MARK prefix with `${MARK}Biology` — so it is
    // "similar" and must be answered — plus a new grade of the existing fixture subject.
    const geography = `${MARK}Geography`
    const zip = new JSZip()
      .file('updated.json', JSON.stringify(updating))
      .file('geo-a.json', JSON.stringify(raw('99.newTax1', geography, 9)))
      .file('geo-b.json', JSON.stringify(raw('99.newTax2', geography, 9)))
      .file('bio.json', JSON.stringify(raw('99.newTax3', fx.subject.name, 9)))
    await page.getByLabel('Files', { exact: true }).setInputFiles({
      name: 'new.zip',
      mimeType: 'application/zip',
      buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    })
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()

    const confirm = page.getByRole('group', { name: 'Check the files' })
    await expect(confirm).toBeVisible()
    const question = confirm.getByRole('group', { name: '1 lesson plan has changed' })
    await question.getByText('Show the 1 lesson plan', { exact: true }).click()
    // Nothing is picked yet, so the row shows what the server does by default: Add.
    await expect(question.getByRole('radio')).toHaveCount(3)
    for (const radio of await question.getByRole('radio').all())
      await expect(radio).not.toBeChecked()
    await expect(
      reportRow(page, 'new.zip/updated.json').getByText(
        'This becomes the new Official version (2.0.0). Earlier versions are kept.',
        { exact: true },
      ),
    ).toBeVisible()
    expect(await fx.payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
    const newSubject = confirm.getByRole('checkbox', {
      name: `Create ${geography} Grade 9`,
      exact: false,
    })
    const newGrade = confirm.getByRole('checkbox', { name: `Create ${fx.subject.name} Grade 9` })
    const checkChoices = confirm.getByRole('button', { name: 'Check these choices', exact: true })
    const importButton = confirm.getByRole('button', { name: 'Check these choices first' })
    await expect(newSubject).not.toBeChecked()
    await expect(newGrade).toBeChecked()
    await expect(importButton).toBeDisabled()
    // Every decision and the Import button come before the lists; nothing to decide comes after.
    const everythingElse = confirm.getByRole('heading', { name: 'Everything else' })
    await expect(
      question.locator('legend').or(checkChoices).or(importButton).or(everythingElse),
    ).toHaveText([
      '1 lesson plan has changed',
      'Check these choices',
      'Check these choices first',
      'Everything else',
    ])
    const rest = confirm.getByRole('list', { name: 'Everything else' })
    await expect(rest.getByText('Lesson plans: 3 new', { exact: true })).toBeVisible()
    for (const role of ['button', 'radio', 'checkbox', 'combobox'] as const)
      await expect(rest.getByRole(role)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('confirm-taxonomy.png'), fullPage: true })
    await newSubject.check()
    await checkChoices.click()
    await page.getByRole('radio', { name: 'Add as a new version' }).check()
    await page.getByLabel('Enter your current password to replace files').fill(fx.password)
    await page.getByRole('button', { name: 'Import 4 files', exact: true }).click()
    await expect(page.getByText('Imported 4 lesson plans.', { exact: true })).toBeVisible()
    await openAllDetails(page)
    await expect(rowStatus(page, 'new.zip/geo-a.json')).toHaveText('Added')
    await expect(rowStatus(page, 'new.zip/bio.json')).toHaveText('Added')
    const {
      docs: [plan],
    } = await fx.payload.find({
      collection: 'lesson-plans',
      where: {
        title: { equals: updating.META.titleDoc },
        subjectGrade: { equals: fx.subjectGrade.id },
      },
      depth: 0,
    })
    await page.context().clearCookies()
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/lessons/${plan.id}`)
    await expect(page.locator('.lesson-context')).toHaveText('Lesson version 2.0.0 · Official')
    const notice = page.getByRole('note')
    await expect(notice).toContainText(`Updated by ${fx.users.siteAdmin.name} (from ARES) on`)
    await expect(notice.locator('time')).toHaveAttribute('datetime', plan.officialChangedAt!)
    await expect(notice.locator('br')).toHaveCount(1)
    await expect(notice).toContainText('The earlier v1.0.0 remains in Versions & details.')
    await expect(notice).not.toContainText(fx.users.siteAdmin.email)
  })

  for (const width of [1280, 360]) {
    test(`shows Upload, Review and Import steps and the import's progress by its button (${width} px, #983)`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 800 })
      await loginAs(page, fx, 'siteAdmin')
      await page.goto(`${BASE}/ares-upload`)
      const bar = page.getByRole('list', { name: 'Steps' })
      const step = (name: string) => bar.getByRole('listitem').filter({ hasText: name })
      const current = bar.locator('[aria-current="step"]')
      const nothingAdded = page.getByText(
        'Nothing is added to the library until you press Import in step 3.',
        { exact: true },
      )
      const slow = page.locator('.ares-upload__notice')
      const readReport = page.getByText(
        'Read the report below, answer any questions, then press Import at the bottom.',
        { exact: true },
      )

      // Before upload: Upload is current, and nothing is added until Import.
      await expect(current).toHaveCount(1)
      await expect(current).toContainText('Upload')
      await expect(nothingAdded).toBeVisible()
      await expect(slow).toBeVisible()
      await expect(slow).toContainText('Large uploads take time.')
      await expect(readReport).toHaveCount(0)
      // The bar fits on one or two lines and the page doesn't scroll sideways.
      const { height } = (await bar.boundingBox())!
      const lineHeight = await bar.evaluate((list) => parseFloat(getComputedStyle(list).fontSize))
      expect(height).toBeLessThan(lineHeight * 4)
      expect(await sideScroll(page)).toBe(false)
      await page.screenshot({ path: testInfo.outputPath(`steps-upload-${width}.png`) })

      await page.getByLabel('Files', { exact: true }).setInputFiles({
        name: `steps-${width}.json`,
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(raw(`99.steps${width}`))),
      })
      await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
      const importButton = page.getByRole('button', { name: 'Import 1 file', exact: true })
      await expect(importButton).toBeVisible()

      // Report shown: Upload ticked, Review current.
      await expect(current).toContainText('Review')
      await expect(step('Upload')).toContainText('✓')
      await expect(readReport).toBeVisible()
      await expect(nothingAdded).toHaveCount(0)
      await expect(slow).toHaveCount(0)
      expect(await sideScroll(page)).toBe(false)
      await page.screenshot({ path: testInfo.outputPath(`steps-review-${width}.png`) })

      // Hold the import, so its progress can be seen beside the button.
      let release!: () => void
      const held = new Promise<void>((resolve) => (release = resolve))
      await page.route('**/api/ares-upload', async (route) => {
        const fields = route.request().postDataBuffer()?.toString() ?? ''
        if (/name="action"\r\n\r\nimport\r/.test(fields)) await held
        await route.continue()
      })
      await importButton.click()
      const importing = page.getByRole('button', { name: 'Importing…', exact: true })
      const progress = page.getByText('Importing… This can take several minutes for many files.', {
        exact: true,
      })
      await expect(progress).toBeVisible()
      await expect(progress).toBeInViewport()
      await expect(importing).toBeInViewport()
      const buttonBox = (await importing.boundingBox())!
      const progressBox = (await progress.boundingBox())!
      expect(progressBox.y).toBeGreaterThan(buttonBox.y)
      expect(progressBox.y - (buttonBox.y + buttonBox.height)).toBeLessThan(100)
      await expect(current).toContainText('Import')
      await page.screenshot({ path: testInfo.outputPath(`steps-importing-${width}.png`) })
      release()

      // Import report: all three ticked, none current.
      await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
      await expect(current).toHaveCount(0)
      for (const name of ['Upload', 'Review', 'Import']) await expect(step(name)).toContainText('✓')
      expect(await sideScroll(page)).toBe(false)
      await page.screenshot({ path: testInfo.outputPath(`steps-done-${width}.png`) })
    })
  }

  test('checks a folder before importing supporting files', async ({ page }, testInfo) => {
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/ares-upload`)
    const bundle = raw('99.supportingFiles')
    const filePrefix = `${MARK}BIO_10_SS99.1`
    await page.getByLabel('Files', { exact: true }).setInputFiles({
      name: 'lessons.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...bundle, META: { ...bundle.META, filePrefix } })),
    })
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    await page.getByRole('button', { name: 'Import 1 file', exact: true }).click()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()

    const folder = testInfo.outputPath('worksheets')
    await mkdir(folder, { recursive: true })
    const pdf = new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url)
    const unmatched = `${filePrefix}_unknown_L1_QuickCheck.pdf`
    const names = [`${filePrefix}_L1_QuickCheck.pdf`, `${filePrefix}_L1_AnswerKey.pdf`, unmatched]
    for (const name of names) {
      await copyFile(pdf, join(folder, name))
    }
    const filesInput = page.getByLabel('Files', { exact: true })
    const folderInput = page.getByLabel('Folder', { exact: true })
    // A successful import clears both pickers and leaves Upload and review disabled until new files arrive.
    await expect(filesInput).toHaveValue('')
    await expect(folderInput).toHaveValue('')
    const check = page.getByRole('button', { name: 'Upload and review', exact: true })
    await expect(check).toBeDisabled()
    await expect(folderInput).toHaveAttribute('webkitdirectory', '')
    await folderInput.setInputFiles(folder)
    await expect(folderInput).not.toHaveValue('')
    await expect(filesInput).toHaveValue('')
    await expect(page.getByText('3 files selected.', { exact: true })).toBeVisible()
    await expect(check).toBeEnabled()
    await check.click()
    // The file that matches no lesson stays open; the two matched ones fold into one line.
    const unmatchedRow = page.locator('.ares-upload__rows > li').filter({ hasText: unmatched })
    await expect(page.getByText('Supporting documents: 2 new', { exact: true })).toBeVisible()
    await expect(unmatchedRow).toBeVisible()

    await page.getByRole('button', { name: 'Import 2 files', exact: true }).click()
    await expect(page.getByText('Imported 2 supporting documents.', { exact: true })).toBeVisible()
    // The picker is empty after an import, so the folder is chosen again for the next check.
    await folderInput.setInputFiles(folder)
    await check.click()
    await expect(
      page.getByText('Supporting documents: 2 already here (no change)', { exact: true }),
    ).toBeVisible()
    await expect(unmatchedRow).toBeVisible()

    const dataTransfer = await page.evaluateHandle(() => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['{}'], 'dropped.json'))
      return transfer
    })
    await page.locator('.ares-upload__drop').dispatchEvent('drop', { dataTransfer })
    await expect(folderInput).toHaveValue('')
    await expect(filesInput).toHaveValue('')
    await expect(page.getByText('1 file selected.', { exact: true })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Check the files' })).toHaveCount(0)
  })

  test('resets the picker after an import, keeps the receipt collapsed, and checks a file chosen again', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/ares-upload`)
    const plan = () => ({
      name: 'receipt.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(raw('99.receiptPicker'))),
    })
    const filesInput = page.getByLabel('Files', { exact: true })
    const folderInput = page.getByLabel('Folder', { exact: true })
    const check = page.getByRole('button', { name: 'Upload and review', exact: true })
    const receiptHeading = page.getByRole('heading', { name: 'Import report:', exact: true })
    await filesInput.setInputFiles([
      plan(),
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes') },
    ])
    await check.click()
    await page.getByRole('button', { name: 'Import 1 file', exact: true }).click()

    await expect(receiptHeading).toBeVisible()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
    // One line per group, each with its files behind Show details.
    await expect(rowStatus(page, 'notes.txt')).toHaveText('Not a known file type')
    await expect(page.getByText('Not imported: 1 other file.', { exact: true })).toBeVisible()
    await expect(page.getByText('Added new: 1 lesson plan.', { exact: true })).toBeVisible()
    const details = page
      .locator('.ares-upload__groups > li')
      .filter({ hasText: 'Added new: 1 lesson plan.' })
      .locator('details')
    await expect(details).toHaveJSProperty('open', false)
    await expect(reportRow(page, 'receipt.json')).toBeHidden()
    await details.getByText('Show details', { exact: true }).click()
    await expect(details).toHaveJSProperty('open', true)
    await expect(rowStatus(page, 'receipt.json')).toHaveText('Added')
    await page.screenshot({ path: testInfo.outputPath('receipt-desktop.png'), fullPage: true })
    // Phones show the receipt too (#791), without spilling sideways.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(receiptHeading).toBeVisible()
    expect(await sideScroll(page)).toBe(false)
    await page.setViewportSize({ width: 1280, height: 900 })

    // The picker is empty, so choosing the same file again opens it and starts a new check.
    await expect(filesInput).toHaveValue('')
    await expect(folderInput).toHaveValue('')
    await expect(page.getByText(/file selected\./)).toHaveCount(0)
    await expect(check).toBeDisabled()
    const picker = page.waitForEvent('filechooser')
    await filesInput.click()
    await (await picker).setFiles(plan())
    await expect(page.getByText('1 file selected.', { exact: true })).toBeVisible()
    await expect(check).toBeEnabled()
    // The receipt stays until the next check starts.
    await expect(receiptHeading).toBeVisible()
    await check.click()
    await expect(receiptHeading).toHaveCount(0)
    await expect(
      page.getByText('Lesson plans: 1 already here (no change)', { exact: true }),
    ).toBeVisible()
  })

  test('a technician uploads, replaces and imports from a 360 px phone (#791)', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/ares-upload`)
    const content = raw('99.phoneUpload')
    const zip = async () => ({
      name: 'phone.zip',
      mimeType: 'application/zip',
      buffer: await new JSZip()
        .file('phone/plan.json', JSON.stringify(content))
        .generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    })
    const filesInput = page.getByLabel('Files', { exact: true })
    const check = page.getByRole('button', { name: 'Upload and review', exact: true })
    // Phones can't pick a folder or take a drop, so only Files shows.
    await expect(filesInput).toBeVisible()
    await expect(page.getByLabel('Folder', { exact: true })).toBeHidden()
    await expect(page.locator('.ares-upload__drop')).toBeHidden()
    await expect(page.getByText(/wider screen/)).toHaveCount(0)
    expect(await sideScroll(page)).toBe(false)

    await filesInput.setInputFiles(await zip())
    // Buttons and inputs take the full width of the form on a phone.
    const fullWidth = async (control: Locator) => {
      const form = (await page.locator('.ares-upload__form').boundingBox())!
      expect((await control.boundingBox())!.width).toBeGreaterThan(form.width - 40)
    }
    await fullWidth(check)
    await check.click()
    await page.getByRole('button', { name: 'Import 1 file', exact: true }).click()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()

    content.LESSONS[0].slo.purpose = 'Changed on a phone'
    await filesInput.setInputFiles(await zip())
    await check.click()
    await expect(rowStatus(page, 'phone.zip/phone/plan.json')).toHaveText(
      'Updates the current copy',
    )
    expect(await sideScroll(page)).toBe(false)
    await page.getByRole('radio', { name: 'Replace (start again at 1.0.0)' }).check()
    const password = page.getByLabel('Enter your current password to replace files')
    await password.fill(fx.password)
    const importButton = page.getByRole('button', { name: 'Import 1 file', exact: true })
    // The check report replaces Upload and review with Import until the receipt.
    for (const control of [password, importButton]) await fullWidth(control)
    await page.screenshot({ path: testInfo.outputPath('phone-check.png'), fullPage: true })
    await importButton.click()
    await expect(page.getByRole('heading', { name: 'Import report:', exact: true })).toBeVisible()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
    await openAllDetails(page)
    await expect(rowStatus(page, 'phone.zip/phone/plan.json')).toHaveText('Added')
    expect(await sideScroll(page)).toBe(false)
    await page.screenshot({ path: testInfo.outputPath('phone-receipt.png'), fullPage: true })

    // A new subject whose name has no spaces wraps on the check and the receipt, not sideways.
    const longSubject = `${MARK}${'W'.repeat(60)}`
    await filesInput.setInputFiles({
      name: 'long.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(raw('99.phoneLong', longSubject, 9))),
    })
    await check.click()
    const create = page.getByRole('checkbox', {
      name: `Create ${longSubject} Grade 9`,
      exact: false,
    })
    await expect(create).toBeVisible()
    expect(await sideScroll(page)).toBe(false)
    await create.check()
    await page.getByRole('button', { name: 'Check these choices', exact: true }).click()
    await page.getByRole('button', { name: 'Import 1 file', exact: true }).click()
    await expect(page.getByText(`Created ${longSubject} Grade 9.`, { exact: true })).toBeVisible()
    expect(await sideScroll(page)).toBe(false)

    // A wider screen brings Folder and the drop box back, and buttons go back to their own width.
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(page.getByLabel('Folder', { exact: true })).toBeVisible()
    await expect(page.locator('.ares-upload__drop')).toBeVisible()
    const wide = (await page.locator('.ares-upload__form').boundingBox())!
    expect((await check.boundingBox())!.width).toBeLessThan(wide.width / 2)
  })

  test('reports a small presentation package in plain words and fits a 360 px phone', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/ares-upload`)
    const release = pilotV2Release()
    const substrand = '99.plainReport'
    const folder = `package/SS${substrand}_Plant_Nutrition`
    // The vendored final explanation lacks the fourth rubric level, so this plan has none.
    // The plan's title and versions are named from titleDoc: MARK puts them in this run's teardown,
    // which must remove them before it can remove the fixture's subject and grade.
    const plan = {
      ...release.plan,
      schemaVersion: '1.3.0',
      META: {
        ...release.plan.META,
        documents: { LessonSequence: 'ARES-D-12345678' },
        subject: fx.subject.name,
        grade: fx.subjectGrade.grade,
        substrand_id: substrand,
        substrand_name: `${MARK}Plant Nutrition`,
        titleDoc: `${MARK}Plain report`,
      },
      FINAL_EXPLANATION: null,
    }
    const { spec, aids, ids } = release[1]
    const zip = new JSZip()
      .file(`${folder}/plan.json`, JSON.stringify(plan))
      .file(`${folder}/L01.spec.json`, JSON.stringify(spec))
      .file(`${folder}/L01.aids.json`, JSON.stringify(aids))
      .file(`${folder}/L01.ids.json`, JSON.stringify(ids))
    const pictures = await stubArt(spec)
    for (const [id, png] of pictures) zip.file(`${folder}/art/${id}.png`, png)
    await page.getByLabel('Files', { exact: true }).setInputFiles({
      name: 'package.zip',
      mimeType: 'application/zip',
      buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    })
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    const files = 3 + pictures.size
    await page.getByRole('button', { name: `Import ${files} files`, exact: true }).click()

    await expect(
      page.getByText(
        `Imported 1 lesson plan, 1 presentation, 1 teacher aid and ${pictures.size} presentation pictures.`,
        { exact: true },
      ),
      // The import writes a presentation and its pictures as well as the plan.
    ).toBeVisible({ timeout: 30_000 })
    const full = (name: string) => `package.zip/${folder}/${name}`
    const lesson = `${fx.subject.name} Grade ${fx.subjectGrade.grade} · ${substrand} ${plan.META.substrand_name} · Lesson 1, ${plan.LESSONS[0]!.title}`
    // The added files and the ID file fold into one line each; the details start closed.
    for (const line of [
      `Added new: 1 lesson plan, 1 presentation, ${pictures.size} ${pictures.size === 1 ? 'picture' : 'pictures'} and 1 handout.`,
      'Checked 1 ID file against its presentation. ID files are only used for this check and are not kept.',
    ])
      await expect(page.getByText(line, { exact: true })).toBeVisible()
    const deckRow = reportRow(page, full('L01.spec.json'))
    await expect(deckRow).toBeHidden()

    await openAllDetails(page)
    await expect(deckRow.locator('strong')).toContainText(`Presentation for ${lesson}`)
    await expect(deckRow.locator('.ares-upload__status')).toHaveText('Added')
    await expect(deckRow.locator('.ares-upload__file')).toHaveText(
      `…/package/SS${substrand}_Plant_Nutrition/L01.spec.json`,
    )
    await expect(deckRow.getByText('Added as the Official presentation.')).toBeVisible()
    const aidsRow = reportRow(page, full('L01.aids.json'))
    await expect(aidsRow.locator('strong')).toContainText(
      `Teacher handouts and notes for ${lesson}`,
    )
    await expect(aidsRow.getByText('Kept with its presentation.')).toBeVisible()
    const [artId] = pictures.keys()
    await expect(reportRow(page, full(`art/${artId}.png`)).locator('strong')).toHaveText(
      `Picture used in ${fx.subject.name} Grade ${fx.subjectGrade.grade} · ${substrand} ${plan.META.substrand_name}, Lesson 1.`,
    )
    await expect(rowStatus(page, full('L01.ids.json'))).toHaveText('Read only (not kept)')
    // Matched by lesson ID: no folder note, no format line for the newest format.
    await expect(page.getByText(/The folder says|format \d|presentation IDs/)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('plain-receipt.png'), fullPage: true })

    // A phone shows the same receipt, open details included, and nothing spills sideways.
    await page.setViewportSize({ width: 360, height: 800 })
    await expect(deckRow.locator('strong')).toBeVisible()
    expect(await sideScroll(page)).toBe(false)
    await page.screenshot({ path: testInfo.outputPath('plain-receipt-phone.png'), fullPage: true })
  })

  test('offers the same choice for a changed presentation and keeps a teacher’s version', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/ares-upload`)
    const release = pilotV2Release()
    const substrand = '99.deckReplace'
    const folder = `package/SS${substrand}_Plant_Nutrition`
    const plan = {
      ...release.plan,
      META: {
        ...release.plan.META,
        subject: fx.subject.name,
        grade: fx.subjectGrade.grade,
        substrand_id: substrand,
        substrand_name: `${MARK}Deck replace`,
        titleDoc: `${MARK}Deck replace`,
      },
      FINAL_EXPLANATION: null,
    }
    const { spec, aids, ids } = release[1]
    const pictures = await stubArt(spec)
    const pack = async (deck: typeof spec) => {
      const zip = new JSZip()
        .file(`${folder}/plan.json`, JSON.stringify(plan))
        .file(`${folder}/L01.spec.json`, JSON.stringify(deck))
        .file(`${folder}/L01.aids.json`, JSON.stringify(aids))
        .file(`${folder}/L01.ids.json`, JSON.stringify(ids))
      for (const [id, png] of pictures) zip.file(`${folder}/art/${id}.png`, png)
      return {
        name: 'package.zip',
        mimeType: 'application/zip',
        buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
      }
    }
    await page.getByLabel('Files', { exact: true }).setInputFiles(await pack(spec))
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    await page
      .getByRole('button', { name: `Import ${3 + pictures.size} files`, exact: true })
      .click()
    await expect(page.getByText(/^Imported 1 lesson plan, 1 presentation/)).toBeVisible({
      timeout: 30_000,
    })
    const {
      docs: [deck],
    } = await fx.payload.find({
      collection: 'decks',
      where: { substrandId: { equals: substrand }, lessonNumber: { equals: 1 } },
      depth: 0,
    })
    const official = await fx.payload.findByID({
      collection: 'deck-versions',
      id: relId(deck.officialVersion)!,
      depth: 0,
      showHiddenFields: true,
    })
    // A Teacher with editing access saved their own 1.0.1 of the presentation.
    const savedPresentation = await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        author: fx.users.editor.id,
        semver: '1.0.1',
        sourceVersion: official.id,
        spec: {
          ...(stripIds(official.spec) as object),
          lesson_oneliner: 'The teacher’s own note.',
        },
      } as never,
    })

    await page.goto(`${BASE}/ares-upload`)
    await page
      .getByLabel('Files', { exact: true })
      .setInputFiles(await pack({ ...spec, lesson_oneliner: 'A revised presentation.' }))
    await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
    const deckRow = reportRow(page, `package.zip/${folder}/L01.spec.json`)
    const choice = page.getByRole('group', { name: '1 presentation has changed' })
    await choice.getByText('Show the 1 presentation', { exact: true }).click()
    const replaceMode = choice.getByRole('radio', { name: 'Replace (start again at 1.0.0)' })
    const addMode = choice.getByRole('radio', { name: 'Add as a new version' })
    const replacedDetail =
      "Replaces the Official (version 1.0.0) with a new version 1.0.0. 1 saved version stays, marked 'Based on an older presentation'."
    await expect(replaceMode).not.toBeChecked()
    await replaceMode.check()
    await expect(
      choice.getByText(
        "The new presentation becomes version 1.0.0. The old Official is kept out of sight for a year. Saved versions stay, marked 'Based on an older presentation'.",
      ),
    ).toBeVisible()
    await expect(deckRow.getByText(replacedDetail, { exact: true })).toBeVisible()
    await expect(deckRow.getByText(/delete/i)).toHaveCount(0)
    await expect(page.getByRole('checkbox', { name: /^Replace the presentation for/ })).toHaveCount(
      0,
    )
    await addMode.check()
    await expect(
      deckRow.getByText(
        'This becomes the new Official version (2.0.0). Earlier versions are kept.',
        { exact: true },
      ),
    ).toBeVisible()
    await replaceMode.check()
    await expect(deckRow.getByText(replacedDetail, { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('presentation-choice.png'), fullPage: true })
    await page.getByLabel('Enter your current password to replace files').fill(fx.password)
    await page.getByRole('button', { name: /^Import \d+ files?$/ }).click()
    await expect(page.getByRole('heading', { name: 'Import report:' })).toBeVisible({
      timeout: 30_000,
    })
    const kept = await fx.payload.findByID({ collection: 'decks', id: deck.id, depth: 0 })
    expect(kept).toMatchObject({ uid: deck.uid, round: 2 })

    await page.context().clearCookies()
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/manage?open=presentations,presentations.mine`)
    const savedRow = page.locator('.lp-manage__row').filter({
      has: page.locator(
        `a[href="/admin/collections/deck-versions/${savedPresentation.id}?edit=1"]`,
      ),
    })
    await expect(savedRow).toBeVisible()
    await expect(savedRow).toContainText('Version 1.0.1 · Based on an older presentation')
  })

  test('keeps importing a large ZIP after the page closes and shows it when the page reopens', async ({
    page,
  }, testInfo) => {
    test.setTimeout(600_000)
    // The role fixture already uses sub-strand 99.1 in its own grade, so this grade starts empty.
    const grade = 10
    await fx.payload.create({
      collection: 'subject-grades',
      data: { subject: fx.subject.id, grade },
    })
    const out = testInfo.outputPath('grade')
    await rm(out, { recursive: true, force: true })
    await mkdir(testInfo.outputDir, { recursive: true })
    const lessons = 60
    const totals = await makeFullGrade({
      out,
      seed: `${MARK}background`,
      units: 3,
      lessons,
      pictureMb: 1.2,
    })
    const zip = new JSZip()
    for (const entry of await readdir(out, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const file = join(entry.parentPath, entry.name)
      const name = file.slice(out.length + 1)
      let contents = await readFile(file)
      if (name.endsWith('_data.json')) {
        const bundle = JSON.parse(contents.toString())
        bundle.META.subject = fx.subject.name
        bundle.META.grade = grade
        bundle.META.titleDoc = `${MARK}Background ${bundle.META.unitId}`
        contents = Buffer.from(JSON.stringify(bundle))
      }
      zip.file(name, contents, { compression: 'STORE' })
    }
    const filename = testInfo.outputPath('grade.zip')
    await writeFile(filename, await zip.generateAsync({ type: 'nodebuffer' }))
    await rm(out, { recursive: true })

    try {
      await loginAs(page, fx, 'siteAdmin')
      await page.goto(`${BASE}/ares-upload`)
      await page.getByLabel('Files', { exact: true }).setInputFiles(filename)
      await page.getByRole('button', { name: 'Upload and review', exact: true }).click()
      await expect(page.getByText('Lesson plans: 3 new', { exact: true })).toBeVisible({
        timeout: 120_000,
      })
    } finally {
      await unlink(filename)
    }
    await page
      .getByRole('button', { name: `Import ${totals.files.toLocaleString('en')} files` })
      .click()
    await expect(
      page.getByText(
        'You can close this page. The import carries on, and this page shows it when you come back.',
      ),
    ).toBeVisible()
    const context = page.context()
    await page.close()

    const reopened = await context.newPage()
    await reopened.goto(`${BASE}/ares-upload`)
    // The import counts the files the button named, not the check's lessons.
    const importing = new RegExp(
      `^Importing… [\\d,]+ of ${totals.files.toLocaleString('en')} files$`,
    )
    await expect(reopened.getByText(importing)).toBeVisible({ timeout: 60_000 })
    await expect(reopened.getByText(/^Imported 3 lesson plans, /)).toBeVisible({
      timeout: 300_000,
    })
    const { totalDocs } = await fx.payload.count({
      collection: 'decks',
      where: { 'lessonPlan.title': { like: `${MARK}Background` } },
    })
    expect(totalDocs).toBe(lessons)
  })
})
