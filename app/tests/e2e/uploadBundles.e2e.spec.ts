/** ZIP import reporting on the combined upload page, against a disposable database and running app. */
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { test, expect, type Page } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalResourceLinks, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture

// The imported filenames sit behind **View file details**, collapsed until someone opens them.
async function openFileDetails(page: Page) {
  await page.getByText('View file details', { exact: true }).click()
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
  FINAL_EXPLANATION: null,
  SUMMARY_TABLE: null,
})

test.describe('ZIP upload report', () => {
  test.setTimeout(120_000)
  test.beforeAll(async () => {
    fx = await setupRoleFixture()
  })
  test.afterAll(async () => {
    await fx?.teardown()
  })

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
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    const checkReport = page.getByRole('group', { name: 'Check the files' })
    const summaryText = 'Lesson plans: 2 (format 1.0.0): 2 new'
    const summary = checkReport.getByText(summaryText, { exact: true })
    const importButton = checkReport.getByRole('button', { name: 'Import 2 files', exact: true })
    const firstRow = checkReport.getByText('lessons.zip/first.json · New', { exact: true })
    await expect(checkReport.getByText('Found 5 files:', { exact: true })).toBeVisible()
    await expect(checkReport.getByText('Not recognised: 3', { exact: true })).toBeVisible()
    await expect(importButton).toHaveCount(1)
    await expect(summary.or(importButton).or(firstRow)).toHaveText([
      summaryText,
      'Import 2 files',
      'lessons.zip/first.json · New',
    ])
    await expect(page.getByText('lessons.zip/broken.json · Not recognised')).toBeVisible()
    const invalid = page.getByRole('listitem').filter({
      has: page.getByText('lessons.zip/invalid.json · Not recognised', { exact: true }),
    })
    await expect(invalid.getByText(/schemaVersion: value "99\.0\.0"/)).toBeVisible()
    await expect(page.getByText('lessons.zip/folder/last.json · New')).toBeVisible()
    await expect(page.getByText('lessons.zip/readme.txt · Not recognised')).toBeVisible()
    await importButton.click()
    await expect(page.getByText('Imported 2 lesson plans.', { exact: true })).toBeVisible()
    await expect(page.getByText('lessons.zip/broken.json · Not recognised')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('mixed-upload.png'), fullPage: true })

    zip.file('broken.json', JSON.stringify(raw('99.browserZip3')))
    zip.file('invalid.json', JSON.stringify(raw('99.browserZip4')))
    const corrected = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    await page
      .getByLabel('Files', { exact: true })
      .setInputFiles({ name: 'lessons.zip', mimeType: 'application/zip', buffer: corrected })
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await importButton.click()
    await expect(page.getByText('Imported 2 lesson plans.', { exact: true })).toBeVisible()
    const report = page.getByRole('group').filter({
      has: page.getByRole('heading', { name: 'Import report:', exact: true }),
    })
    await expect(
      report.getByText('lessons.zip/first.json · Already here, identical', { exact: true }),
    ).toBeVisible()
    await expect(
      report.getByText('lessons.zip/folder/last.json · Already here, identical', { exact: true }),
    ).toBeVisible()
    await page
      .getByLabel('Files', { exact: true })
      .setInputFiles({ name: 'lessons.zip', mimeType: 'application/zip', buffer: corrected })
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await expect(page.getByText('lessons.zip/invalid.json · Already here, identical')).toBeVisible()
    await expect(
      checkReport.getByText('Lesson plans: 4 (format 1.0.0): 4 already here and identical'),
    ).toBeVisible()
    await expect(checkReport.getByText('Not recognised: 1', { exact: true })).toBeVisible()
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
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await expect(page.getByText('bad.zip/bad.json · Not recognised')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Nothing to import', exact: true }),
    ).toBeDisabled()
    await expect(page.getByText(/lessons.zip\/folder\/last.json · New/)).toHaveCount(0)
  })

  test('shows the Official list and imports only after confirmation', async ({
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
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await page.getByRole('button', { name: 'Import 1 file', exact: true }).click()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
    content.LESSONS[0].slo.purpose = 'New ARES release purpose'
    await page.getByLabel('Files', { exact: true }).setInputFiles(file())
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await expect(page.getByText('release.json · Replaces existing')).toBeVisible()
    const replace = page.getByRole('checkbox', { name: 'Replace all 1 listed' })
    await expect(replace).not.toBeChecked()
    await expect(
      page.getByRole('button', { name: 'Nothing to import', exact: true }),
    ).toBeDisabled()
    await expect(page.getByText(/Changes Official from version 1.0.0 to 2.0.0/)).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('release-confirmation.png'), fullPage: true })
    await replace.check()
    const password = page.getByLabel('Enter your current password to replace files')
    const passwordNeeded = page.getByRole('button', { name: 'Enter your password to import' })
    const importButton = page.getByRole('button', { name: 'Import 1 file', exact: true })
    const replacementCount = page.getByText('1 replaces existing', { exact: true })
    await expect(replacementCount).toHaveClass('ares-upload__replace')
    await expect(
      replacementCount
        .or(page.getByText('Replace all 1 listed', { exact: true }))
        .or(page.getByText('Enter your current password to replace files', { exact: true }))
        .or(passwordNeeded)
        .or(page.getByText('release.json · Replaces existing', { exact: true })),
    ).toHaveText([
      '1 replaces existing',
      'Replace all 1 listed',
      'Enter your current password to replace files',
      'Enter your password to import',
      'release.json · Replaces existing',
    ])
    await expect(passwordNeeded).toBeDisabled()
    await password.fill('wrong password')
    await importButton.click()
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(
      'That password is not correct.',
    )
    // A failed import keeps the selection, so the same import can be retried.
    await expect(replace).toBeChecked()
    await expect(page.getByText('1 file selected.', { exact: true })).toBeVisible()
    await expect(passwordNeeded).toBeDisabled()
    await password.fill(fx.password)
    await importButton.click()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
    await openFileDetails(page)
    await expect(
      page.getByRole('list', { name: 'Imported files' }).getByText('release.json', { exact: true }),
    ).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('release-imported.png'), fullPage: true })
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
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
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
    await page.getByRole('button', { name: 'Check files', exact: true }).click()

    const confirm = page.getByRole('group', { name: 'Check the files' })
    await expect(confirm).toBeVisible()
    await expect(confirm.getByText(/Changes Official from version 1.0.0 to 2.0.0/)).toBeVisible()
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
    await expect(
      checkChoices.or(confirm.getByText('Replace all 1 listed', { exact: true })).or(importButton),
    ).toHaveText(['Check these choices', 'Replace all 1 listed', 'Check these choices first'])
    await page.screenshot({ path: testInfo.outputPath('confirm-taxonomy.png'), fullPage: true })
    await newSubject.check()
    await checkChoices.click()
    await page.getByRole('checkbox', { name: 'Replace all 1 listed' }).check()
    await page.getByLabel('Enter your current password to replace files').fill(fx.password)
    await page.getByRole('button', { name: 'Import 4 files', exact: true }).click()
    await expect(page.getByText('Imported 4 lesson plans.', { exact: true })).toBeVisible()
    await openFileDetails(page)
    const imported = page.getByRole('list', { name: 'Imported files' })
    await expect(imported.getByText('new.zip/geo-a.json', { exact: true })).toBeVisible()
    await expect(imported.getByText('new.zip/bio.json', { exact: true })).toBeVisible()
  })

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
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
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
    // A successful import clears both pickers and leaves Check files disabled until new files arrive.
    await expect(filesInput).toHaveValue('')
    await expect(folderInput).toHaveValue('')
    const check = page.getByRole('button', { name: 'Check files', exact: true })
    await expect(check).toBeDisabled()
    await expect(folderInput).toHaveAttribute('webkitdirectory', '')
    await folderInput.setInputFiles(folder)
    await expect(folderInput).not.toHaveValue('')
    await expect(filesInput).toHaveValue('')
    await expect(page.getByText('3 files selected.', { exact: true })).toBeVisible()
    await expect(check).toBeEnabled()
    await check.click()
    await expect(page.getByText(/_L1_(QuickCheck|AnswerKey)\.pdf · New/)).toHaveCount(2)
    await expect(page.getByText(unmatched, { exact: false })).toBeVisible()

    await page.getByRole('button', { name: 'Import 2 files', exact: true }).click()
    await expect(page.getByText('Imported 2 supporting documents.', { exact: true })).toBeVisible()
    // The picker is empty after an import, so the folder is chosen again for the next check.
    await folderInput.setInputFiles(folder)
    await check.click()
    await expect(
      page.getByText(/_L1_(QuickCheck|AnswerKey)\.pdf · Already here, identical/),
    ).toHaveCount(2)
    await expect(page.getByText(unmatched, { exact: false })).toBeVisible()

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
    const check = page.getByRole('button', { name: 'Check files', exact: true })
    const receiptHeading = page.getByRole('heading', { name: 'Import report:', exact: true })
    await filesInput.setInputFiles([
      plan(),
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes') },
    ])
    await check.click()
    await page.getByRole('button', { name: 'Import 1 file', exact: true }).click()

    await expect(receiptHeading).toBeVisible()
    await expect(page.getByText('Imported 1 lesson plan.', { exact: true })).toBeVisible()
    // Files that were not imported stay visible without opening the details.
    await expect(page.getByText('notes.txt · Not recognised', { exact: true })).toBeVisible()
    const imported = page.getByRole('list', { name: 'Imported files' })
    const details = page.locator('details', { hasText: 'View file details' })
    await expect(details).toHaveJSProperty('open', false)
    await expect(imported).toBeHidden()
    await openFileDetails(page)
    await expect(details).toHaveJSProperty('open', true)
    await expect(imported.getByText('receipt.json', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('receipt-desktop.png'), fullPage: true })
    // Phones hide the upload form, receipt included, and point to a wider screen.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(
      page.getByText('Use a wider screen to check and import the files.', { exact: true }),
    ).toBeVisible()
    await expect(receiptHeading).toBeHidden()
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
      page.getByText('receipt.json · Already here, identical', { exact: true }),
    ).toBeVisible()
  })
})
