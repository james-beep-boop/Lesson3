/** ZIP import reporting on the combined upload page, against a disposable database and running app. */
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { test, expect } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalResourceLinks, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture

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
    await page.getByLabel('Files', { exact: true }).setInputFiles({
      name: 'lessons.zip',
      mimeType: 'application/zip',
      buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    })
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await expect(page.getByText('lessons.zip/broken.json · Not recognised')).toBeVisible()
    const invalid = page.getByRole('listitem').filter({
      has: page.getByText('lessons.zip/invalid.json · Not recognised', { exact: true }),
    })
    await expect(invalid.getByText(/schemaVersion: value "99\.0\.0"/)).toBeVisible()
    await expect(page.getByText('lessons.zip/folder/last.json · New')).toBeVisible()
    await expect(page.getByText('lessons.zip/readme.txt · Not recognised')).toBeVisible()
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByText('Imported 2 files.', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('mixed-upload.png'), fullPage: true })

    zip.file('broken.json', JSON.stringify(raw('99.browserZip3')))
    zip.file('invalid.json', JSON.stringify(raw('99.browserZip4')))
    const corrected = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    await page
      .getByLabel('Files', { exact: true })
      .setInputFiles({ name: 'lessons.zip', mimeType: 'application/zip', buffer: corrected })
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByText('Imported 2 files.', { exact: true })).toBeVisible()
    const report = page.getByRole('group', { name: 'Import report' })
    await expect(
      report.getByText('lessons.zip/first.json · Unchanged', { exact: true }),
    ).toBeVisible()
    await expect(
      report.getByText('lessons.zip/folder/last.json · Unchanged', { exact: true }),
    ).toBeVisible()
    await page
      .getByLabel('Files', { exact: true })
      .setInputFiles({ name: 'lessons.zip', mimeType: 'application/zip', buffer: corrected })
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await expect(page.getByText('lessons.zip/invalid.json · Unchanged')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('unchanged-upload.png'), fullPage: true })

    // A completed all-invalid attempt replaces the earlier successes with its own report.
    await page.getByLabel('Files', { exact: true }).setInputFiles({
      name: 'bad.zip',
      mimeType: 'application/zip',
      buffer: await new JSZip().file('bad.json', '{').generateAsync({ type: 'nodebuffer' }),
    })
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await expect(page.getByText('bad.zip/bad.json · Not recognised')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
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
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByText('Imported 1 file.', { exact: true })).toBeVisible()
    content.LESSONS[0].slo.purpose = 'New ARES release purpose'
    await page.getByLabel('Files', { exact: true }).setInputFiles(file())
    await page.getByRole('button', { name: 'Check files', exact: true }).click()
    await expect(page.getByText('release.json · Replaces existing')).toBeVisible()
    const replace = page.getByRole('checkbox', { name: 'Replace all 1 listed' })
    await expect(replace).not.toBeChecked()
    await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
    await expect(page.getByText(/Changes Official from version 1.0.0 to 2.0.0/)).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('release-confirmation.png'), fullPage: true })
    await replace.check()
    const password = page.getByLabel('Enter your current password to replace files')
    const importButton = page.getByRole('button', { name: 'Import', exact: true })
    await expect(importButton).toBeDisabled()
    await password.fill('wrong password')
    await importButton.click()
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(
      'That password is not correct.',
    )
    await expect(replace).toBeChecked()
    await expect(importButton).toBeDisabled()
    await password.fill(fx.password)
    await importButton.click()
    await expect(page.getByText('Imported 1 file.', { exact: true })).toBeVisible()
    await expect(page.getByText('release.json · Imported')).toBeVisible()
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
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByText('Imported 1 file.', { exact: true })).toBeVisible()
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
    await expect(newSubject).not.toBeChecked()
    await expect(newGrade).toBeChecked()
    await expect(confirm.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('confirm-taxonomy.png'), fullPage: true })
    await newSubject.check()
    await confirm.getByRole('button', { name: 'Check these choices' }).click()
    await page.getByRole('checkbox', { name: 'Replace all 1 listed' }).check()
    await page.getByLabel('Enter your current password to replace files').fill(fx.password)
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByText('Imported 4 files.', { exact: true })).toBeVisible()
    await expect(page.getByText('new.zip/geo-a.json · Imported')).toBeVisible()
    await expect(page.getByText('new.zip/bio.json · Imported')).toBeVisible()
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
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByText('Imported 1 file.', { exact: true })).toBeVisible()

    const folder = testInfo.outputPath('worksheets')
    await mkdir(folder, { recursive: true })
    const pdf = new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url)
    const unmatched = `${filePrefix}_unknown_L1_QuickCheck.pdf`
    const names = [`${filePrefix}_L1_QuickCheck.pdf`, `${filePrefix}_L1_AnswerKey.pdf`, unmatched]
    for (const name of names) {
      await copyFile(pdf, join(folder, name))
    }
    await page.goto(`${BASE}/ares-upload`)
    const folderInput = page.getByLabel('Folder', { exact: true })
    await expect(folderInput).toHaveAttribute('webkitdirectory', '')
    await folderInput.setInputFiles(folder)
    const check = page.getByRole('button', { name: 'Check files' })
    await check.click()
    await expect(page.getByText(/_L1_(QuickCheck|AnswerKey)\.pdf · New/)).toHaveCount(2)
    await expect(page.getByText(unmatched, { exact: false })).toBeVisible()

    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByText('Imported 2 files.', { exact: true })).toBeVisible()
    await check.click()
    await expect(page.getByText(/_L1_(QuickCheck|AnswerKey)\.pdf · Unchanged/)).toHaveCount(2)
    await expect(page.getByText(unmatched, { exact: false })).toBeVisible()
  })
})
