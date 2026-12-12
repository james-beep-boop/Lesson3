/**
 * Issue 770: after a plan is replaced, a teacher's version from before the replace is kept and reads
 * "Based on an older plan" wherever its number appears; the replaced ARES versions are not offered.
 */
import { test, expect } from '@playwright/test'
import { commitTransaction, createLocalReq, initTransaction, killTransaction } from 'payload'

import { RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { replaceSeries } from '../../src/lib/replaceSeries'
import { planSeries } from '../../src/lib/versionSeries'
import { formDoc, recoveryHarness } from '../helpers/editRecovery'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

const OLDER = 'Based on an older plan'
let fx: RoleFixture
let ownId: number
let newOfficialId: number
const { startFor, captureFor } = recoveryHarness(() => fx)

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const fingerprint = `ares-content-v1:sha256:${MARK}e2e`.padEnd(80, '0')
  const release = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    overrideAccess: true,
    data: {
      ...minimalBundleContent(),
      title: fx.version.title,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '2.0.0',
      sourceVersion: fx.version.id,
    } as never,
    context: { [RELEASE_FINGERPRINT_CONTEXT]: fingerprint },
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: release.id },
    overrideAccess: true,
  })

  // The teacher has typed work on the Official before it is replaced. The lesson page must still
  // hide that version even though the editor can read it to continue this draft.
  const draft = await startFor(release.id, { userId: fx.users.editor.id })
  const captured = await captureFor(
    release.id,
    draft.generation,
    draft.revision,
    formDoc(`${MARK}work on the replaced Official`),
    fx.users.editor.id,
  )
  expect(captured.ok, 'fixture: the draft on the replaced Official must be saved').toBe(true)

  // A Teacher with editing access saved their own 2.0.1 from the release.
  ownId = (
    await fx.payload.create({
      collection: 'lesson-bundle-versions',
      overrideAccess: true,
      data: {
        ...minimalBundleContent(),
        title: fx.version.title,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '2.0.1',
        sourceVersion: release.id,
        author: fx.users.editor.id,
      } as never,
    })
  ).id

  const req = await createLocalReq(
    { user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
  expect(await initTransaction(req)).toBe(true)
  try {
    const result = await replaceSeries(req, planSeries, fx.plan.id, {
      data: { ...minimalBundleContent(), title: fx.version.title },
      context: { [RELEASE_FINGERPRINT_CONTEXT]: `${fingerprint.slice(0, -1)}1` },
    })
    await commitTransaction(req)
    expect(result.replaced).toEqual([release.id])
    newOfficialId = result.versionId
  } catch (error) {
    await killTransaction(req)
    throw error
  }
})

test.afterAll(async () => {
  await fx?.teardown()
})

test('a teacher’s version from before a replace reads “Based on an older plan”', async ({
  page,
}) => {
  await loginAs(page, fx, 'editor')

  // The lesson page header, on the teacher's version and not on the new Official.
  await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${ownId}`)
  await expect(page.locator('.lesson-context')).toContainText(`2.0.1 · ${OLDER}`)
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await expect(page.locator('.lesson-context')).toContainText('1.0.0')
  await expect(page.locator('.lesson-context')).not.toContainText(OLDER)
  // The teacher's 2.0.1 is based on the replaced release, which they cannot read, and the page
  // still offers to bring it onto the new Official.
  await expect(page.getByRole('complementary', { name: 'Newer ARES release' })).toContainText(
    'Your version 2.0.1',
  )

  // The version list: the fixture's first 1.0.0 (not an ARES release, so kept and visible), the
  // teacher's 2.0.1 and the new 1.0.0. The replaced release 2.0.0 is not there.
  await page.locator('.lesson-details summary').click()
  await page.getByRole('button', { name: '3 versions ▾', exact: true }).click()
  const panel = page.getByRole('dialog')
  await expect(panel.locator('.vp-line').filter({ hasText: '2.0.1' })).toContainText(OLDER)
  await expect(panel.locator('.vp-line').filter({ hasText: 'Official' })).not.toContainText(OLDER)
  await expect(panel.locator('.vp-line').filter({ hasText: OLDER })).toHaveCount(2)
  await expect(panel.locator('.vp-line').filter({ hasText: '2.0.0' })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Close', exact: true }).click()

  // Compare: the pickers tell an older plan's number apart.
  await page.goto(`${BASE}/lessons/${fx.plan.id}/compare`)
  await expect(
    page.getByLabel('Compare from version').locator('option').filter({ hasText: '2.0.1' }),
  ).toHaveText(`2.0.1 · ${OLDER}`)

  // Manage → Your saved versions.
  await page.goto(`${BASE}/admin?open=plans,plans.mine`)
  await expect(
    page.locator('.lp-manage__row').filter({ hasText: 'Version 2.0.1' }).first(),
  ).toContainText(`Version 2.0.1 · ${OLDER}`)

  // A link to the replaced release says it is no longer available, as for a deleted version.
  const replaced = await fx.payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: fx.plan.id }, replacedAt: { exists: true } },
    depth: 0,
    overrideAccess: true,
  })
  expect(replaced.docs.map((doc) => doc.semver)).toEqual(['2.0.0'])
  await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${replaced.docs[0]!.id}`)
  await expect(page.getByText('This version is no longer available.')).toBeVisible()
  await expect(page.locator('.lesson-context')).not.toContainText('2.0.0')
  await expect(page.getByRole('link', { name: /Download/ })).toHaveCount(0)
  expect(newOfficialId).toBeGreaterThan(0)
})
