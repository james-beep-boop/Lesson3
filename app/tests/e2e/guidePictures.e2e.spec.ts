/**
 * The pictures in the step-by-step Guide pages (issue 1449), taken from the running app with one made-up
 * lesson plan. Each test opens the screen its step describes and draws the arrows on the real controls;
 * `takeGuidePicture` fails when one is missing or falls outside the picture.
 *
 * The pictures go to `test-results/guide-pictures/`, which CI uploads. With `GUIDE_PICTURES_WRITE=1` they
 * replace the ones the Guide shows, in `public/guide/steps/` (`docs/RELEASING.md` has the command).
 */
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { editLessonPlan } from '../../src/components/Guide/steps/editLessonPlan'
import { pictureFiles, pictureSrc } from '../../src/components/Guide/steps/stepGuide'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { recoveryHarness, retireAllActiveFor } from '../helpers/editRecovery'
import { awaitCaptured, openEditor, OVERVIEW, typeProse } from '../helpers/editRecoveryUi'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { takeGuidePicture } from '../helpers/guidePictures'
import { openPanel, panelRegion, panelTrigger } from '../helpers/manageUi'
import { saveBox, saveBoxButton } from '../helpers/saveBox'

test.use({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 })
test.setTimeout(120_000)

const PUBLIC = join(process.cwd(), 'public')
const WRITE = process.env.GUIDE_PICTURES_WRITE === '1'

const TITLE = 'Cell structure and function'
const OLD_OVERVIEW = 'Learners read about cells and answer questions.'
const NEW_OVERVIEW =
  'Learners look at onion skin under a microscope.\n- Each pair draws one cell.\n- Each pair labels three parts.'

let fx: RoleFixture
/** The sample lesson plan: its Official 1.0.0, and 1.0.1, saved by the teacher with editing access. */
let sample: { planId: number; official: number; mine: number }

function sampleContent(overview: string) {
  const base = minimalBundleContent()
  const titles = ['Looking at onion cells', 'The parts of a cell', 'Plant and animal cells']
  return {
    ...base,
    title: `${MARK}${TITLE}`,
    meta: { ...base.meta, substrand_id: '1.2', substrand_name: TITLE, titleDoc: TITLE },
    unit: { strand: 'Cell biology' },
    lessons: titles.map((title, i) => ({
      ...base.lessons[0],
      title,
      overview: i === 0 ? overview : `Learners study: ${title.toLowerCase()}.`,
    })),
  }
}

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const { payload } = fx
  const plan = await payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}${TITLE}`, subjectGrade: fx.subjectGrade.id },
    overrideAccess: true,
  })
  const version = async (semver: string, overview: string, extra = {}) =>
    (
      await payload.create({
        collection: 'lesson-bundle-versions',
        data: {
          ...sampleContent(overview),
          lessonPlan: plan.id,
          subjectGrade: fx.subjectGrade.id,
          semver,
          ...extra,
        } as never,
        overrideAccess: true,
      })
    ).id
  const official = await version('1.0.0', OLD_OVERVIEW)
  await payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: official },
    overrideAccess: true,
  })
  const mine = await version('1.0.1', NEW_OVERVIEW, {
    author: fx.users.editor.id,
    sourceVersion: official,
  })
  sample = { planId: plan.id, official, mine }
})

test.afterAll(async () => {
  await fx?.teardown()
})

test.beforeEach(async ({ page }) => {
  // A draft or a star left by another picture would change what these screens show.
  await retireAllActiveFor(fx.payload, fx.users.editor.id)
  await fx.payload.delete({
    collection: 'favorites',
    where: { user: { equals: fx.users.editor.id } },
    overrideAccess: true,
  })
  await loginAs(page, fx, 'editor')
})

const { startFor, captureFor } = recoveryHarness(() => fx)

type Shot = Omit<Parameters<typeof takeGuidePicture>[2], 'testTag'>

/** Opens the lesson plan's page, on the Official version or on the teacher's own. */
async function openLesson(page: Page, versionId?: number) {
  await page.goto(`${BASE}/lessons/${sample.planId}${versionId ? `?version=${versionId}` : ''}`)
  await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible()
}

/** Opens the Official version for editing and changes the first lesson's Overview, as in step 2. */
async function changeOverview(page: Page) {
  await openEditor(page, sample.official)
  const chip = page.getByRole('button', { name: 'Lesson 1: Looking at onion cells' })
  await chip.click()
  await expect(page.locator(OVERVIEW)).toBeVisible()
  await typeProse(page, NEW_OVERVIEW)
  await awaitCaptured(page)
  return chip
}

const editingButtons = (page: Page) =>
  page.locator('.lesson-controls-wrap--editing .lesson-controls__group--output')

/** How each picture's screen is reached, by the file name in the page's source. */
const EDIT_LESSON_PLAN: Record<string, (page: Page) => Promise<Shot>> = {
  'open.png': async (page) => {
    await openLesson(page)
    return {
      area: [page.locator('.page-heading'), page.locator('.lesson-toolbar')],
      room: { below: 48 },
      arrows: [
        { line: 2, to: page.getByRole('button', { name: 'Edit', exact: true }), from: 'below' },
      ],
    }
  },

  'change.png': async (page) => {
    const chip = await changeOverview(page)
    const field = page.locator(OVERVIEW)
    // The bar stays on screen while the form scrolls. Bring the box under it, with space for arrow 1,
    // and go on only once it has stayed there: choosing a lesson keeps scrolling for a moment.
    await expect
      .poll(
        () =>
          field.evaluate((el) => {
            const bar = document.querySelector('.doc-controls')!.getBoundingClientRect().bottom
            const off = el.getBoundingClientRect().top - bar - 120
            window.scrollBy({ top: off, behavior: 'instant' })
            return Math.abs(off)
          }),
        { intervals: [500], timeout: 20_000 },
      )
      .toBeLessThan(2)
    await expect(field).toHaveValue(NEW_OVERVIEW)
    return {
      area: [chip, field],
      room: { right: 80, left: 80 },
      arrows: [
        { line: 1, to: chip, from: 'below' },
        { line: 2, to: field, from: 'right' },
      ],
    }
  },

  'preview.png': async (page) => {
    await openEditor(page, sample.official)
    const preview = page.getByRole('button', { name: 'Preview ▾' })
    await preview.click()
    const quick = page.getByRole('button', { name: 'Quick preview, opens in a new tab' })
    const pdf = page.getByRole('button', { name: 'Formatted PDF, opens in a new tab' })
    return {
      area: [editingButtons(page), quick, pdf],
      room: { above: 72, below: 24 },
      arrows: [
        { line: 1, to: preview, from: 'above' },
        { line: 2, to: quick, from: 'left' },
        { line: 3, to: pdf, from: 'right' },
      ],
    }
  },

  'save-draft.png': async (page) => {
    await changeOverview(page)
    const save = page.getByRole('button', { name: 'Save as draft' })
    await expect(save).toBeEnabled()
    return {
      area: [editingButtons(page)],
      room: { below: 80 },
      arrows: [{ line: 1, to: save, from: 'below' }],
    }
  },

  'save-version.png': async (page) => {
    await changeOverview(page)
    await page.getByRole('button', { name: 'Save as new version' }).click()
    const box = saveBox(page)
    await expect(box.getByText('Why did you change it?')).toBeVisible()
    for (const reason of ['Mistake', 'Unclear', 'Too long', 'Idea']) {
      await expect(box.getByRole('button', { name: reason })).toBeVisible()
    }
    await box.getByRole('button', { name: 'Unclear' }).click()
    const note = box.getByLabel('Note (optional)')
    await note.fill('Learners understand cells better when they see them.')
    return {
      area: [box],
      room: { right: 80 },
      arrows: [
        { line: 2, to: box.getByRole('group', { name: /Why did you change it/ }), from: 'right' },
        { line: 3, to: note, from: 'right' },
        { line: 4, to: saveBoxButton(page), from: 'right' },
      ],
    }
  },

  'drafts.png': async (page) => {
    const source = await fx.payload.findByID({
      collection: 'lesson-bundle-versions',
      id: sample.official,
      depth: 0,
      overrideAccess: true,
    })
    const token = await startFor(sample.official, { userId: fx.users.editor.id })
    const saved = await captureFor(sample.official, token.generation, token.revision, {
      lessons: [{ id: source.lessons![0].id, overview: NEW_OVERVIEW }],
    })
    expect(saved.ok, 'the sample draft must be saved').toBe(true)
    await page.goto(`${BASE}/manage`)
    await openPanel(page, 'Your drafts')
    const drafts = await panelRegion(page, 'Your drafts')
    return {
      area: [panelTrigger(page, 'Your drafts'), drafts],
      room: { below: 72 },
      arrows: [
        {
          line: 2,
          to: panelTrigger(page, 'Your drafts').getByText('Your drafts'),
          from: 'right',
        },
        { line: 3, to: drafts.getByRole('link', { name: 'Continue editing' }), from: 'below' },
      ],
    }
  },

  'compare.png': async (page) => {
    // Its two steps before this screen: Versions & details, then Compare.
    await openLesson(page)
    await page.getByText('Versions & details').click()
    await page.getByRole('link', { name: 'Compare', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: `Compare: ${TITLE}` })).toBeVisible()
    // It opens on the oldest version and the newest one, which are the two wanted here.
    const to = page.getByRole('combobox', { name: 'Compare to version' })
    await expect(page.getByRole('combobox', { name: 'Compare from version' })).toHaveValue(
      String(sample.official),
    )
    await expect(to).toHaveValue(String(sample.mine))
    const change = page.locator('.compare-group[data-changed="true"]').first()
    await expect(change.locator('ins').first()).toBeVisible()
    await expect(change.locator('del').first()).toBeVisible()
    return {
      area: [page.locator('.page-heading'), page.locator('.compare-controls'), change],
      arrows: [
        { line: 3, to, from: 'right' },
        {
          line: 4,
          to: page.getByRole('navigation', { name: 'Changed areas' }).getByRole('link').first(),
          from: 'right',
        },
      ],
    }
  },

  'favourite.png': async (page) => {
    await openLesson(page, sample.mine)
    await page.getByRole('button', { name: 'Add to favourites' }).click()
    await expect(page.getByRole('button', { name: 'Remove from favourites' })).toBeVisible()
    await page.goto(`${BASE}/`)
    const tab = page.getByRole('button', { name: 'My favourites' })
    await tab.click()
    const row = page.locator('.substrand-row')
    await expect(row).toHaveCount(1)
    return {
      area: [page.locator('.lp-views'), row],
      room: { below: 72 },
      arrows: [
        { line: 3, to: tab, from: 'right' },
        { line: 4, to: row.getByText('v1.0.1 (pinned)'), from: 'below' },
      ],
    }
  },

  'share.png': async (page) => {
    await openLesson(page, sample.mine)
    const share = page.getByRole('button', { name: 'Share ▾' })
    await share.click()
    const pdf = page.locator('.doc-buttons--toolbar').getByRole('button', { name: 'PDF' })
    await expect(
      page.locator('.doc-buttons--toolbar').getByRole('button', { name: 'Word' }),
    ).toBeVisible()
    return {
      area: [page.locator('.export-bar'), page.locator('.share-menu')],
      // Arrow 4 stands outside the menu, whose right edge is also the toolbar's.
      room: { above: 72, right: 80 },
      arrows: [
        { line: 2, to: pdf, from: 'above' },
        { line: 3, to: share, from: 'above' },
        { line: 4, to: page.getByRole('link', { name: 'Message a colleague' }), from: 'right' },
      ],
    }
  },
}

for (const file of pictureFiles(editLessonPlan)) {
  test(`${editLessonPlan.title}: ${file}`, async ({ page }, testInfo) => {
    const shot = await EDIT_LESSON_PLAN[file](page)
    const folder = WRITE
      ? PUBLIC
      : // One fixed folder, so all the pictures are together in the uploaded results.
        join(testInfo.project.outputDir, 'guide-pictures')
    await takeGuidePicture(page, join(folder, pictureSrc(editLessonPlan, file)), {
      ...shot,
      testTag: MARK,
    })
  })
}
