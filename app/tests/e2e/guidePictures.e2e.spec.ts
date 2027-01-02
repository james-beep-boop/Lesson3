/**
 * The pictures in the step-by-step Guide pages (issue 1449), taken from the running app with made-up
 * lesson plans. Each test opens the screen its step describes and draws the arrows on the real controls;
 * `takeGuidePicture` fails when one is missing or falls outside the picture.
 *
 * The pictures go to `test-results/guide-pictures/`, which CI uploads. With `GUIDE_PICTURES_WRITE=1` they
 * replace the ones the Guide shows, in `public/guide/steps/` (`docs/RELEASING.md` has the command), and
 * so they do when agentd runs this spec between coder rounds (`writesGuidePictures`).
 *
 * A picture that was not in `public/guide/steps/` fails its own test here, after it is taken, unless a
 * person asked for the pictures with `GUIDE_PICTURES_WRITE=1` (`takeCommittedPicture`). agentd then
 * saves CI's files under `.agentd/ci/<run>/`, where the next coder round finds the picture to commit
 * (issue 1450).
 */
import { join } from 'node:path'

import { expect, test, type Locator, type Page } from '@playwright/test'
import { createLocalReq } from 'payload'

import { addTeachers } from '../../src/components/Guide/steps/addTeachers'
import { classroomNavigator } from '../../src/components/Guide/steps/classroomNavigator'
import { discuss } from '../../src/components/Guide/steps/discuss'
import { manageColleagues } from '../../src/components/Guide/steps/manageColleagues'
import { manageServer } from '../../src/components/Guide/steps/manageServer'
import { updateContentManager } from '../../src/components/Guide/steps/updateContentManager'
import { editLessonPlan } from '../../src/components/Guide/steps/editLessonPlan'
import { editPresentation } from '../../src/components/Guide/steps/editPresentation'
import {
  pictureFiles,
  pictureSrc,
  type StepGuide,
} from '../../src/components/Guide/steps/stepGuide'
import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { retireAllActiveFor } from '../helpers/editRecovery'
import {
  awaitCaptured,
  indicator,
  openEditor,
  OVERVIEW,
  typeProse,
} from '../helpers/editRecoveryUi'
import { createTopicAs, testSubmissionKey } from '../helpers/discussions'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  minimalBundleContent,
  setClassroomManager,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { takeCommittedPicture, type takeGuidePicture } from '../helpers/guidePictures'
import { openPanel, panelRegion, panelTrigger } from '../helpers/manageUi'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { saveBox, saveBoxButton } from '../helpers/saveBox'

test.use({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 })
test.setTimeout(120_000)

const PUBLIC = join(process.cwd(), 'public')

const TITLE = 'Cell structure and function'
const OLD_OVERVIEW = 'Learners read about cells and answer questions.'
const NEW_OVERVIEW =
  'Learners look at onion skin under a microscope.\n- Each pair draws one cell.\n- Each pair labels three parts.'

/** The lesson plan whose lesson 1 has a presentation, and the slide that is changed in it. */
const HEALING_TITLE = 'How the body heals'
const SLIDE = 3
const NEW_SLIDE_TITLE = 'Tell your partner your idea'

let fx: RoleFixture
/** The sample lesson plan: its Official 1.0.0, and 1.0.1, saved by the teacher with editing access. */
let sample: { planId: number; official: number; mine: number }
/** The sample presentation, on a plan of its own: its Official 1.0.0, and the same teacher's 1.0.1. */
let slides: { planId: number; planVersion: number; official: number; mine: number }

const CELLS = {
  title: TITLE,
  substrandId: '1.2',
  lessons: ['Looking at onion cells', 'The parts of a cell', 'Plant and animal cells'],
}
const HEALING = {
  title: HEALING_TITLE,
  substrandId: '1.3',
  lessons: ['The healing cut', 'Cells that repair skin', 'Keeping a cut clean'],
}

function sampleContent(overview: string, { title: name, substrandId, lessons } = CELLS) {
  const base = minimalBundleContent()
  return {
    ...base,
    title: `${MARK}${name}`,
    meta: { ...base.meta, substrand_id: substrandId, substrand_name: name, titleDoc: name },
    unit: { strand: 'Cell biology' },
    lessons: lessons.map((title, i) => ({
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
  slides = await samplePresentation()
})

async function samplePresentation() {
  const { payload } = fx
  const plan = await payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}${HEALING_TITLE}`, subjectGrade: fx.subjectGrade.id },
    overrideAccess: true,
  })
  const planVersion = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...sampleContent('Learners talk about a cut that heals.', HEALING),
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
    overrideAccess: true,
  })
  await payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
    overrideAccess: true,
  })
  const deck = await payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}${HEALING.lessons[0]}`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: HEALING.substrandId,
      lessonNumber: 1,
      importFingerprint: 'guide-pictures',
    },
    overrideAccess: true,
  })
  const spec = pilotDeckSpec()
  const version = async (semver: string, title: string, extra = {}) =>
    (
      await payload.create({
        collection: 'deck-versions',
        data: {
          deck: deck.id,
          subjectGrade: fx.subjectGrade.id,
          semver,
          spec: storeDeckSpec({
            ...spec,
            slides: spec.slides.map((slide, i) => (i === SLIDE - 1 ? { ...slide, title } : slide)),
          }) as DeckVersion['spec'],
          ...extra,
        },
        overrideAccess: true,
      })
    ).id
  const official = await version('1.0.0', spec.slides[SLIDE - 1]!.title)
  await payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: official },
    overrideAccess: true,
  })
  const mine = await version('1.0.1', NEW_SLIDE_TITLE, {
    author: fx.users.editor.id,
    sourceVersion: official,
  })
  return { planId: plan.id, planVersion: planVersion.id, official, mine }
}

test.afterAll(async () => {
  if (fx) await restoreNames()
  if (fx) await removeSamplePeople()
  if (fx) await putAddressBack()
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

/** The box *Save as new version* opens, with a reason and this note. The same for a presentation. */
async function saveBoxShot(page: Page, words: string): Promise<Shot> {
  await page.getByRole('button', { name: 'Save as new version' }).click()
  const box = saveBox(page)
  await expect(box.getByText('Why did you change it?')).toBeVisible()
  // The number arrives a moment after the box, and makes its first line longer.
  await expect(box.getByText('This should make version 1.0.2.')).toBeVisible()
  for (const reason of ['Mistake', 'Unclear', 'Too long', 'Idea']) {
    await expect(box.getByRole('button', { name: reason })).toBeVisible()
  }
  await box.getByRole('button', { name: 'Unclear' }).click()
  const note = box.getByLabel('Note (optional)')
  await note.fill(words)
  return {
    area: [box],
    arrows: [
      { line: 2, to: box.getByRole('group', { name: /Why did you change it/ }), from: 'right' },
      { line: 3, to: note, from: 'right' },
      { line: 4, to: saveBoxButton(page), from: 'right' },
    ],
  }
}

/** Opens the menu on the row of the lesson that has the presentation. */
async function openPresentationMenu(page: Page) {
  await page.goto(`${BASE}/lessons/${slides.planId}`)
  await expect(page.getByRole('heading', { level: 1, name: HEALING_TITLE })).toBeVisible()
  const button = page.getByRole('button', { name: 'Lesson 1 presentation' })
  await button.click()
  const menu = page.locator('.presentation-menu .share-menu')
  await expect(menu).toBeVisible()
  return { button, menu }
}

const quickPreview = (page: Page) => page.getByTestId('quick-preview')
const slideList = (page: Page) => page.getByRole('navigation', { name: 'Slide list' })

/** Opens the Official presentation for editing, as *Edit presentation* does, on the sample slide. */
async function openSlide(page: Page) {
  await page.goto(
    `${BASE}/admin/collections/deck-versions/${slides.official}?edit=1&planVersion=${slides.planVersion}`,
  )
  await expect(indicator(page)).toBeVisible()
  const entry = slideList(page).getByRole('button', { name: new RegExp(`^${SLIDE} · `) })
  await entry.click()
  await expect(page.getByRole('heading', { name: new RegExp(`^Slide ${SLIDE} of `) })).toBeVisible()
  return entry
}

/** Changes the sample slide's title, as in step 3. */
async function changeSlide(page: Page) {
  await openSlide(page)
  await page.getByRole('tab', { name: 'Words on the slide' }).click()
  const title = page.getByLabel('Title', { exact: true })
  await title.fill(NEW_SLIDE_TITLE)
  await expect(quickPreview(page)).toContainText(NEW_SLIDE_TITLE)
  await awaitCaptured(page)
  return title
}

/** Opens the teacher's own version of the presentation and gives it their star. */
async function favouriteSlides(page: Page) {
  await page.goto(
    `${BASE}/admin/collections/deck-versions/${slides.mine}?planVersion=${slides.planVersion}`,
  )
  await expect(page.locator('.lesson-controls__semver')).toHaveText('v1.0.1')
  await page.getByRole('button', { name: 'Add to favourites' }).click()
  const star = page.getByRole('button', { name: 'Remove from favourites' })
  await expect(star).toBeEnabled()
  return star
}

/** How each picture's screen is reached, by the file name in the page's source. */
const EDIT_LESSON_PLAN: Record<string, (page: Page) => Promise<Shot>> = {
  'open.png': async (page) => {
    await openLesson(page)
    return {
      area: [page.locator('.page-heading'), page.locator('.lesson-toolbar')],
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
      arrows: [{ line: 1, to: save, from: 'below' }],
    }
  },

  'save-version.png': async (page) => {
    await changeOverview(page)
    return saveBoxShot(page, 'Learners understand cells better when they see them.')
  },

  'drafts.png': async (page) => {
    // Saved in the app, as in step 4: a draft written straight to the database counts as out of date,
    // and its row then says "Open to copy".
    await changeOverview(page)
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await expect(page.locator('.lesson-controls__notice')).toContainText(
      'Your draft is saved until',
      { timeout: 30_000 },
    )
    await page.goto(`${BASE}/manage`)
    await openPanel(page, 'Your drafts')
    const drafts = await panelRegion(page, 'Your drafts')
    // The opened list ends below the window's edge, which would cut the picture and arrow 3 off.
    // `instant`: the page scrolls smoothly by default, and the picture must not be taken on the way.
    await drafts.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    return {
      area: [panelTrigger(page, 'Your drafts'), drafts],
      arrows: [
        {
          line: 2,
          // The heading's button is as wide as the page: the words are at its left end.
          to: panelTrigger(page, 'Your drafts'),
          from: 'left',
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
      arrows: [
        { line: 2, to: pdf, from: 'above' },
        { line: 3, to: share, from: 'above' },
        { line: 4, to: page.getByRole('link', { name: 'Message a colleague' }), from: 'right' },
      ],
    }
  },
}

const EDIT_PRESENTATION: typeof EDIT_LESSON_PLAN = {
  'open.png': async (page) => {
    const { button, menu } = await openPresentationMenu(page)
    const edit = menu.getByRole('link', { name: 'Edit presentation' })
    return {
      area: [page.locator('#lesson-1 > summary'), menu.locator('.share-menu__heading'), edit],
      arrows: [
        { line: 2, to: button, from: 'left' },
        { line: 3, to: edit, from: 'left' },
      ],
    }
  },

  'pick.png': async (page) => {
    const entry = await openSlide(page)
    const next = page.getByRole('button', { name: 'Next slide' })
    return {
      area: [slideList(page), page.locator('.slide-editor__steps'), quickPreview(page)],
      arrows: [
        { line: 1, to: entry, from: 'right' },
        { line: 3, to: next, from: 'right' },
      ],
    }
  },

  'pick-phone.png': async (page) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const entry = await openSlide(page)
    // The buttons above the list are taller than on a computer: bring the list to the top.
    await slideList(page).evaluate((el) =>
      window.scrollBy({ top: el.getBoundingClientRect().top - 40, behavior: 'instant' }),
    )
    return {
      area: [slideList(page), page.locator('.slide-editor__steps'), quickPreview(page)],
      arrows: [{ line: 1, to: entry, from: 'right' }],
    }
  },

  'words.png': async (page) => {
    const title = await changeSlide(page)
    const tabs = page.getByRole('tablist', { name: 'Parts of the slide' })
    for (const name of ['Teacher notes', 'Words on the slide', 'Details']) {
      await expect(tabs.getByRole('tab', { name })).toBeVisible()
    }
    return {
      area: [quickPreview(page), tabs, title],
      arrows: [
        { line: 1, to: tabs, from: 'left' },
        { line: 2, to: title, from: 'left' },
      ],
    }
  },

  // Before the button is pressed: the build needs the slides' font and the PDF converter, which agentd
  // may not have. `deckEditing.e2e.spec.ts` checks what the page shows afterwards.
  'real-slide.png': async (page) => {
    await changeSlide(page)
    return {
      area: [quickPreview(page), page.locator('.slide-editor__preview-bar')],
      arrows: [
        { line: 1, to: page.getByRole('button', { name: 'Show real slide' }), from: 'below' },
      ],
    }
  },

  'save-draft.png': async (page) => {
    await changeSlide(page)
    const save = page.getByRole('button', { name: 'Save as draft' })
    await expect(save).toBeEnabled()
    return {
      area: [editingButtons(page)],
      arrows: [{ line: 1, to: save, from: 'below' }],
    }
  },

  'save-version.png': async (page) => {
    await changeSlide(page)
    return saveBoxShot(page, 'Learners did not know what to share.')
  },

  'favourite.png': async (page) => {
    const star = await favouriteSlides(page)
    return {
      // Not `.lesson-controls__info`, which is as wide as the window. The row of buttons starts just
      // below the version line, and must stay out of the picture.
      area: [
        page.locator('.lesson-controls__heading .title-accent'),
        star,
        page.locator('.lesson-controls__official'),
      ],
      arrows: [{ line: 1, to: star, from: 'right' }],
      margin: 4,
    }
  },

  'present.png': async (page) => {
    await favouriteSlides(page)
    const { button, menu } = await openPresentationMenu(page)
    const favourite = menu
      .locator('.share-menu__row')
      .filter({ hasText: 'Your favourite: version 1.0.1' })
    await expect(favourite.getByRole('button', { name: /PowerPoint$/ })).toBeVisible()
    // The menu can end below the window's edge. The row's button stays well below the bar at the top.
    await favourite.evaluate((el) => {
      const below = el.getBoundingClientRect().bottom + 40 - window.innerHeight
      if (below > 0) window.scrollBy({ top: below, behavior: 'instant' })
    })
    return {
      area: [button, menu.locator('.share-menu__heading'), favourite],
      arrows: [
        { line: 2, to: button, from: 'left' },
        { line: 3, to: favourite, from: 'left' },
      ],
    }
  },
}

/**
 * Made-up names for the two colleagues in the Discuss pictures. The fixture's own names carry the
 * test tag, which would show as odd initials, so they are changed for these pictures only and put
 * back before the fixture is cleared away (it finds its users by the tag).
 */
const NAMES = { editor: 'Grace Wanjiru', teacher: 'Peter Otieno' } as const

async function useNames() {
  for (const key of ['editor', 'teacher'] as const) {
    await fx.payload.update({
      collection: 'users',
      id: fx.users[key].id,
      data: { name: NAMES[key] },
      overrideAccess: true,
    })
  }
}

async function restoreNames() {
  for (const key of ['editor', 'teacher', 'subjectAdmin', 'siteAdmin'] as const) {
    await fx.payload.update({
      collection: 'users',
      id: fx.users[key].id,
      data: { name: fx.users[key].name },
      overrideAccess: true,
    })
  }
}

const MESSAGE = 'Could you lend me your onion cell drawing sheet for Lesson 1?'
const TOPIC = 'Sharing microscopes in Lesson 1'
const NOTE = 'Learners needed more time to focus the microscope.'

/** The messages, discussion, note and saved changes the Discuss pictures show, made once. */
let discussData: Promise<{ topicId: number }> | undefined
function discussFixture() {
  discussData ??= (async () => {
    const { payload, users } = fx
    await useNames()
    await setForumEnabled(payload, true)
    const topic = await createTopicAs(payload, users.editor, {
      title: TOPIC,
      body: 'We have four microscopes for 40 learners.\nHow do you share them so every pair has a turn?',
      refVersion: sample.official,
    })
    await payload.create({
      collection: 'feedback-notes',
      data: {
        owner: users.editor.id,
        clientNoteId: `guide-pictures-${testSubmissionKey()}`,
        refPlan: sample.planId,
        refVersion: sample.official,
        refLesson: 1,
        // What the note's endpoint keeps beside the link (lib/discussions.ts `refLabel`).
        refLabel: `${TITLE} · v1.0.0`,
        text: NOTE,
        writtenAt: new Date().toISOString(),
        source: 'maandalio',
      } as never,
      overrideAccess: true,
    })
    // Saved versions with a reason, as *Save as new version* writes them, so Most edited has rows.
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...sampleContent(NEW_OVERVIEW),
        lessonPlan: sample.planId,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.9',
        author: users.teacher.id,
        sourceVersion: sample.official,
        releaseBase: sample.official,
        changeTags: ['unclear'],
        changedParts: [{ lessonKey: null, lessonNumber: 1, part: 'overview' }],
      } as never,
      overrideAccess: true,
    })
    await payload.create({
      collection: 'deck-versions',
      data: {
        deck: (
          await payload.findByID({ collection: 'deck-versions', id: slides.official, depth: 0 })
        ).deck as number,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.9',
        spec: storeDeckSpec({
          ...pilotDeckSpec(),
          slides: pilotDeckSpec().slides.map((slide, i) =>
            i === SLIDE - 1 ? { ...slide, title: NEW_SLIDE_TITLE } : slide,
          ),
        }) as DeckVersion['spec'],
        author: users.teacher.id,
        sourceVersion: slides.official,
        releaseBase: slides.official,
        changeTags: ['idea'],
        changedSlides: [SLIDE],
      } as never,
      overrideAccess: true,
    })
    return { topicId: topic.id }
  })()
  return discussData
}

const composer = (page: Page) => page.locator('.msg-compose')

/** One unread message from the colleague, as if it had just arrived. */
async function freshMessage() {
  const { payload, users } = fx
  await payload.delete({
    collection: 'messages',
    where: { recipient: { equals: users.editor.id } },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'messages',
    data: { sender: users.teacher.id, recipient: users.editor.id, body: MESSAGE },
    overrideAccess: true,
  })
}

const DISCUSS: Record<string, (page: Page) => Promise<Shot>> = {
  'send-message.png': async (page) => {
    await discussFixture()
    await page.goto(`${BASE}/messages`)
    await page.getByRole('button', { name: 'New message' }).click()
    const to = page.getByRole('combobox', { name: 'To', exact: true })
    await to.selectOption(String(fx.users.teacher.id))
    await page
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill('Thank you. I will bring it to the staff room at break.')
    const send = page.getByRole('button', { name: 'Send', exact: true })
    return {
      area: [composer(page)],
      arrows: [
        { line: 2, to, from: 'right' },
        { line: 2, to: send, from: 'below' },
      ],
    }
  },

  'reply-message.png': async (page) => {
    await discussFixture()
    await freshMessage()
    // Any page but Messages itself, which marks the messages it shows as read.
    await page.goto(`${BASE}/discuss`)
    const avatar = page.getByRole('button', { name: 'Account menu, 1 unread messages' })
    await avatar.click()
    const messages = page.locator('.user-menu').getByRole('link', { name: /Messages/ })
    await expect(messages).toBeVisible()
    // The menu shows the sign-in address, which the fixture makes from the test tag. Show a made-up one.
    await page
      .locator('.user-menu__name')
      .evaluate((el) => (el.textContent = 'grace.wanjiru@example.com'))
    return {
      area: [avatar, page.locator('.user-menu__dropdown')],
      arrows: [
        { line: 1, to: messages, from: 'left' },
        { line: 3, to: avatar, from: 'left' },
      ],
    }
  },

  'start-discussion.png': async (page) => {
    await discussFixture()
    await page.goto(`${BASE}/discuss/new`)
    await page.getByLabel('Title').fill('Good questions for the start of Lesson 2')
    await page
      .getByLabel('Post', { exact: true })
      .fill('What question do you ask first, to find out what learners already know about cells?')
    const title = page.getByLabel('Title')
    const post = page.getByRole('button', { name: 'Post', exact: true })
    return {
      area: [page.locator('form').filter({ has: post })],
      arrows: [
        { line: 3, to: title, from: 'right' },
        { line: 3, to: post, from: 'right' },
      ],
    }
  },

  'reply-discussion.png': async (page) => {
    const { topicId } = await discussFixture()
    await page.goto(`${BASE}/discuss/${topicId}`)
    const box = page.getByLabel('Reply', { exact: true })
    await box.fill('We put the microscopes on one table and pairs take turns of five minutes.')
    const post = page.getByRole('button', { name: 'Post reply' })
    const edit = page.getByRole('button', { name: 'Edit your post' })
    // The post and the reply box fit in the window together once the post is near its top.
    await page
      .locator('.disc-post')
      .first()
      .evaluate((el) =>
        window.scrollBy({ top: el.getBoundingClientRect().top - 90, behavior: 'instant' }),
      )
    return {
      area: [page.locator('.disc-post').first(), box, post],
      arrows: [
        { line: 2, to: box, from: 'right' },
        { line: 2, to: post, from: 'right' },
        { line: 3, to: edit, from: 'below' },
      ],
    }
  },

  'add-reference.png': async (page) => {
    await discussFixture()
    await page.goto(`${BASE}/discuss/new`)
    await page.getByRole('button', { name: 'Add lesson reference' }).click()
    const group = page.getByRole('group', { name: 'Add lesson reference' })
    await group.getByLabel('Find a lesson by its title').fill(TITLE)
    await group.getByRole('button', { name: new RegExp(TITLE, 'i') }).click()
    const add = group.getByRole('button', { name: 'Add reference: v1.0.0', exact: true })
    await add.click()
    const which = page.getByText('Which lesson?')
    const reference = page.getByText('Lesson reference:', { exact: false }).first()
    const tags = page.getByText('Tags (optional, up to 3):').locator('..')
    return {
      area: [reference, which, tags],
      // The hint above and the Post button below stand close.
      margin: 6,
      arrows: [
        { line: 2, to: reference, from: 'left' },
        { line: 3, to: which, from: 'left' },
        { line: 3, to: tags.getByRole('button', { name: 'Idea' }), from: 'right' },
      ],
    }
  },

  'note-for-later.png': async (page) => {
    await discussFixture()
    await page.goto(`${BASE}/discuss`)
    const notes = page.locator('#notes-for-later')
    const note = notes.locator('.disc-note', { hasText: NOTE })
    const post = note.getByRole('link', { name: 'Post to forum' })
    return {
      area: [notes.locator('summary'), note],
      arrows: [{ line: 4, to: post, from: 'left' }],
    }
  },

  'most-edited.png': async (page) => {
    await discussFixture()
    await page.goto(`${BASE}/discuss/most-edited`)
    const show = page.getByRole('button', { name: 'Show', exact: true })
    const tab = page.getByRole('link', { name: 'Most edited' })
    return {
      area: [tab, show, page.locator('table').first()],
      arrows: [
        { line: 2, to: tab, from: 'below' },
        { line: 3, to: show, from: 'right' },
      ],
    }
  },
}

/*
 * The administrators' pages (Add teachers, Manage colleagues, Manage lessons and the school server)
 * and Classroom Navigator. Every person in them has a made-up name and an example.com address.
 */
const ADMIN_NAMES = {
  ...NAMES,
  subjectAdmin: 'Mary Njeri',
  siteAdmin: 'Joseph Kamau',
} as const
const emailOf = (name: string) => `${name.toLowerCase().replace(' ', '.')}@example.com`
/** People the pictures create, who do not carry the test tag, so the fixture's clean-up misses them. */
const SAMPLE_PEOPLE = {
  newAccount: 'Amina Hassan',
  withCode: 'Faith Achieng',
  withPassword: 'Samuel Mutua',
} as const

async function removeSamplePeople(names: string[] = Object.values(SAMPLE_PEOPLE)) {
  const { docs } = await fx.payload.find({
    collection: 'users',
    where: { email: { in: names.map(emailOf) } },
    overrideAccess: true,
    limit: 10,
  })
  for (const { id } of docs) await deleteUserFixture(fx.payload, id)
}

/** A made-up school address, so sheets and reset codes show no real one. Put back afterwards. */
const SCHOOL_ADDRESS = 'http://school.example'
let addressWas: string | null | undefined
async function putAddressBack() {
  if (addressWas === undefined) return
  await fx.payload.updateGlobal({
    slug: 'system-settings',
    data: { schoolAddress: addressWas } as never,
    overrideAccess: true,
  })
}

let castReady: Promise<void> | undefined
/** Names everyone, and leaves a new account and an editing request waiting. Once per run. */
function adminCast() {
  castReady ??= (async () => {
    for (const key of ['editor', 'teacher', 'subjectAdmin', 'siteAdmin'] as const) {
      await fx.payload.update({
        collection: 'users',
        id: fx.users[key].id,
        data: { name: ADMIN_NAMES[key] },
        overrideAccess: true,
      })
    }
    await removeSamplePeople()
    const settings = await fx.payload.findGlobal({ slug: 'system-settings', overrideAccess: true })
    addressWas = (settings as { schoolAddress?: string | null }).schoolAddress ?? null
    await fx.payload.updateGlobal({
      slug: 'system-settings',
      data: { schoolAddress: SCHOOL_ADDRESS } as never,
      overrideAccess: true,
    })
    await createUserVerified(fx.payload, {
      name: SAMPLE_PEOPLE.newAccount,
      email: emailOf(SAMPLE_PEOPLE.newAccount),
      password: fx.password,
      _verified: false,
    } as never)
    await fx.payload.create({
      collection: 'editing-access-requests',
      data: { requester: fx.users.teacher.id, subjectGrade: fx.subjectGrade.id, status: 'pending' },
      overrideAccess: true,
    })
  })()
  return castReady
}

/** Shows each fixture person's made-up address, where the page shows the tagged one. */
const showSampleEmails = (page: Page) =>
  page.evaluate(
    ({ mark, emails }) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        const value = node.nodeValue ?? ''
        // Only addresses: names carry the tag in capitals, and the picture takes that out itself.
        if (!value.includes(mark)) continue
        const key = Object.keys(emails).find((k) => value.includes(`_${k}@`))
        node.nodeValue = key ? emails[key] : ''
      }
    },
    {
      mark: MARK.toLowerCase(),
      emails: Object.fromEntries(
        (['editor', 'teacher', 'subjectAdmin', 'siteAdmin'] as const).map((key) => [
          key.toLowerCase(),
          emailOf(ADMIN_NAMES[key]),
        ]),
      ),
    },
  )

/** Brings the top of what a picture shows just under the app's header, which stays at the top. */
const toTop = (target: Locator) =>
  target.evaluate((el) => {
    // Instant: the app scrolls smoothly, and a second scroll would stop the first.
    el.scrollIntoView({ block: 'start', behavior: 'instant' })
    window.scrollBy({ top: -90, behavior: 'instant' })
  })

async function signInAs(page: Page, key: 'siteAdmin' | 'subjectAdmin' | 'editor') {
  await adminCast()
  await page.context().clearCookies()
  await loginAs(page, fx, key)
}

async function openManage(page: Page, panel: string) {
  await page.goto(`${BASE}/manage`)
  await openPanel(page, panel)
  return panelRegion(page, panel)
}

/** Peter's row in People, open. */
async function openPersonRow(page: Page) {
  const people = await openManage(page, 'People')
  const row = people.locator('.lp-users__row').filter({ hasText: NAMES.teacher })
  await row.locator('.lp-users__summary').click()
  return row
}

const ADD_TEACHERS: Record<string, (page: Page) => Promise<Shot>> = {
  'school-address.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const panel = await openManage(page, 'School name and features')
    const address = panel.getByLabel('School address for teachers')
    return {
      area: [panel.getByText('School address for teachers', { exact: true }), address],
      arrows: [{ line: 2, to: address, from: 'right' }],
    }
  },

  'add-people.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const panel = await openManage(page, 'Add people')
    const fill = async (row: number, name: string, password = '') => {
      const [first, last] = name.split(' ')
      await panel.getByLabel('First name').nth(row).fill(first)
      await panel.getByLabel('Last name').nth(row).fill(last)
      await panel.getByLabel('Email').nth(row).fill(emailOf(name))
      if (password)
        await panel
          .getByLabel(/^Password/)
          .nth(row)
          .fill(password)
    }
    await fill(0, SAMPLE_PEOPLE.withCode)
    await fill(1, SAMPLE_PEOPLE.withPassword, 'Chalkboard27')
    const add = panel.getByRole('button', { name: 'Add people', exact: true })
    return {
      area: [panel.getByText('Type them in').first(), panel.getByLabel(/^Password/).nth(1), add],
      arrows: [
        // The box is empty, so the arrow points to its name.
        { line: 3, to: panel.getByText('Password (optional)').first(), from: 'above' },
        { line: 5, to: add, from: 'right' },
      ],
    }
  },

  'sign-in-sheet.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    await removeSamplePeople([SAMPLE_PEOPLE.withCode])
    const panel = await openManage(page, 'Add people')
    const [first, last] = SAMPLE_PEOPLE.withCode.split(' ')
    await panel.getByLabel('First name').first().fill(first)
    await panel.getByLabel('Last name').first().fill(last)
    await panel.getByLabel('Email').first().fill(emailOf(SAMPLE_PEOPLE.withCode))
    await panel.getByRole('button', { name: 'Add people', exact: true }).click()
    const sheet = page.getByRole('dialog')
    const print = sheet.getByRole('button', { name: 'Print sign-in sheet' })
    await expect(print).toBeVisible()
    return {
      area: [sheet.getByRole('heading', { name: 'Teacher sign-in sheet' }), print],
      arrows: [{ line: 2, to: print, from: 'below' }],
      margin: 4,
    }
  },

  'approve-accounts.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const panel = await openManage(page, 'Waiting for you')
    const tick = panel.getByRole('checkbox', { name: new RegExp(SAMPLE_PEOPLE.newAccount) })
    await tick.check()
    await showSampleEmails(page)
    const approve = panel.getByRole('button', { name: 'Approve selected' })
    return {
      area: [panelTrigger(page, 'Waiting for you'), panel],
      arrows: [
        { line: 2, to: tick, from: 'left' },
        { line: 3, to: approve, from: 'left' },
      ],
    }
  },
}

/** The Roles & Access details for the fixture's subject and grade. */
async function openRolesBox(page: Page) {
  const panel = await openManage(page, 'Roles & Access')
  await panel.getByRole('button', { name: /Biology, Grade 12/ }).click()
  return panel
}

const MANAGE_COLLEAGUES: Record<string, (page: Page) => Promise<Shot>> = {
  'editing-access.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const panel = await openRolesBox(page)
    await showSampleEmails(page)
    const give = panel.getByLabel('Give editing access to')
    const remove = panel.getByRole('button', {
      name: new RegExp(`Remove editing access for ${NAMES.editor}`),
    })
    return {
      area: [panel.getByRole('list', { name: 'Can edit' }), give],
      arrows: [
        { line: 6, to: give, from: 'right' },
        { line: 7, to: remove, from: 'right' },
      ],
    }
  },

  'hand-over.png': async (page) => {
    await signInAs(page, 'subjectAdmin')
    const panel = await openRolesBox(page)
    await panel.getByRole('button', { name: 'Change administrator' }).click()
    const pick = panel.getByLabel(/^New administrator of/)
    await pick.selectOption({ label: new RegExp(NAMES.editor) as never }).catch(async () => {
      await pick.selectOption({ index: 1 })
    })
    await showSampleEmails(page)
    const handOver = panel.getByRole('button', { name: 'Hand over' })
    return {
      area: [pick.locator('xpath=ancestor::form[1]')],
      arrows: [
        { line: 4, to: pick, from: 'left' },
        { line: 5, to: handOver, from: 'above' },
      ],
    }
  },

  'password-reset.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const row = await openPersonRow(page)
    await row.getByRole('button', { name: 'Make a password reset' }).click()
    const reset = row.locator('.lp-users__reset')
    await expect(reset).toBeVisible()
    await showSampleEmails(page)
    return {
      area: [reset],
      arrows: [
        { line: 4, to: reset.getByRole('img').first(), from: 'right' },
        { line: 5, to: reset.getByLabel('Reset code'), from: 'right' },
        { line: 6, to: reset.getByRole('button', { name: 'Copy link' }), from: 'right' },
      ],
    }
  },

  'save-access.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const row = await openPersonRow(page)
    await showSampleEmails(page)
    const site = row.getByRole('checkbox', { name: /Site administrator/ })
    const choice = row.getByRole('combobox').first()
    const save = row.getByRole('button', { name: 'Save access' })
    return {
      area: [site.locator('xpath=ancestor::form[1]')],
      arrows: [
        { line: 3, to: site, from: 'left' },
        { line: 4, to: choice, from: 'right' },
        { line: 5, to: save, from: 'right' },
      ],
    }
  },
}

const MANAGE_SERVER: Record<string, (page: Page) => Promise<Shot>> = {
  'upload.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const name = 'Upload lesson plans, presentations and documents'
    const panel = await openManage(page, name)
    return {
      area: [panelTrigger(page, name), panel],
      arrows: [{ line: 1, to: panelTrigger(page, name), from: 'right' }],
    }
  },

  'make-official.png': async (page) => {
    await signInAs(page, 'subjectAdmin')
    await openLesson(page, sample.mine)
    const make = page.getByRole('button', { name: 'Make Official' })
    await expect(make).toBeVisible()
    return {
      area: [page.getByRole('heading', { level: 1 }), make],
      arrows: [{ line: 3, to: make, from: 'right' }],
    }
  },

  'recently-deleted.png': async (page) => {
    // Named first, so the list says who deleted it by name.
    await adminCast()
    const plan = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Forces and motion`, subjectGrade: fx.subjectGrade.id },
      overrideAccess: true,
    })
    const req = await createLocalReq(
      { user: { ...fx.users.siteAdmin, collection: 'users' } },
      fx.payload,
    )
    await fx.payload.delete({
      collection: 'lesson-plans',
      id: plan.id,
      req: { ...req, user: { ...req.user!, name: ADMIN_NAMES.siteAdmin } } as typeof req,
    })
    await signInAs(page, 'siteAdmin')
    const panel = await openManage(page, 'Recently deleted')
    await panel.getByRole('searchbox').fill('Forces and motion')
    const tick = panel.getByLabel(/Select deleted .*Forces and motion/)
    await tick.check()
    await showSampleEmails(page)
    const restore = panel.getByRole('button', { name: /Restore selected/ })
    return {
      area: [panelTrigger(page, 'Recently deleted'), panel],
      arrows: [
        { line: 2, to: tick, from: 'left' },
        { line: 3, to: restore, from: 'right' },
      ],
    }
  },

  'backups.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const panel = await openManage(page, 'Backups')
    // The list loads after the panel opens. Wait for it, so nothing moves after the page is scrolled.
    const disk = panel.getByText('Disk backup', { exact: true })
    await expect(panel.getByText('School recovery key', { exact: true })).toBeVisible()
    await page.waitForLoadState('networkidle')
    return {
      // Only the top of the list: a server with backups set up shows a longer one.
      area: [panelTrigger(page, 'Backups'), disk],
      arrows: [
        { line: 1, to: panelTrigger(page, 'Backups'), from: 'right' },
        { line: 2, to: disk, from: 'left' },
      ],
    }
  },

  'features.png': async (page) => {
    await signInAs(page, 'siteAdmin')
    const panel = await openManage(page, 'School name and features')
    const forum = panel.getByRole('checkbox', { name: 'Discussions enabled' })
    return {
      area: [
        panel.getByText('Features', { exact: true }),
        panel.getByRole('button', { name: 'Save changes' }),
      ],
      arrows: [{ line: 2, to: forum, from: 'left' }],
    }
  },
}

const CLASSROOM_NAVIGATOR: Record<string, (page: Page) => Promise<Shot>> = {
  'go-to-navigator.png': async (page) => {
    const was = await setClassroomManager(fx.payload, true)
    try {
      await signInAs(page, 'editor')
      await page.goto(`${BASE}/lessons`)
      const avatar = page.getByRole('button', { name: /^Account menu/ })
      await avatar.click()
      const go = page.getByRole('link', { name: 'Go to Classroom Navigator' })
      await expect(go).toBeVisible()
      await page
        .locator('.user-menu__name')
        .evaluate((el) => (el.textContent = 'grace.wanjiru@example.com'))
      return {
        area: [avatar, page.locator('.user-menu__dropdown')],
        arrows: [
          { line: 1, to: avatar, from: 'left' },
          { line: 2, to: go, from: 'left' },
        ],
      }
    } finally {
      await setClassroomManager(fx.payload, was)
    }
  },
}

/** The update page on a phone, with the server's answers made up: no test may update a server. */
async function openUpdate(page: Page, more: object = {}) {
  const candidate = (source: 'usb' | 'phone') => ({
    id: (source === 'usb' ? 'a' : 'b').repeat(64),
    source,
    version: 'v1.36',
    at: '2027-02-01T09:00:00Z',
    bytes: 1_400_000_000,
  })
  const verified = '11111111-1111-1111-1111-111111111111'
  let activity: object | undefined
  await page.route('**/api/update-control/status', (route) =>
    route.fulfill({
      json: {
        installed: 'v1.35',
        freeBytes: 80_000_000_000,
        backupsOK: true,
        busy: false,
        activity,
        past: [],
        ...more,
      },
    }),
  )
  await page.route('**/api/update-control/run', (route) => {
    const { job } = route.request().postDataJSON()
    if (job === 'find') return route.fulfill({ json: { candidates: [candidate('usb')] } })
    const { id: target, at } = candidate('usb')
    activity = {
      ...{ id: verified, job: 'verify', phase: 'checking', source: 'usb', result: 'verified' },
      ...{ from: 'v1.35', to: 'v1.36', target, at, actor: 'Grace Wanjiru' },
    }
    return route.fulfill({ status: 202, json: { id: verified } })
  })
  await page.setViewportSize({ width: 412, height: 860 })
  await signInAs(page, 'siteAdmin')
  await page.goto(`${BASE}/update`)
  await expect(page.getByText('Recent backup recorded.')).toBeVisible()
}

const UPDATE: Record<string, (page: Page) => Promise<Shot>> = {
  'ready.png': async (page) => {
    await openUpdate(page)
    const backup = page.getByText('Recent backup recorded.')
    const free = page.getByText('80.0 GB free on the update disk.')
    return {
      area: [page.getByText('Installed version v1.35'), backup, free],
      arrows: [{ line: 4, to: free, from: 'below' }],
    }
  },
  'send.png': async (page) => {
    await openUpdate(page)
    const files = page.getByLabel('Update files')
    await files.setInputFiles(
      ['', '.sha256', '.sig'].map((end) => ({
        name: `lesson3-offline-update-v1.36-amd64.tar${end}`,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('sample'),
      })),
    )
    // No wider than its words, so arrow 1 stands beside them.
    await files.evaluate((el) => (el.style.width = '170px'))
    const send = page.getByRole('button', { name: 'Send files' })
    return {
      area: [
        page.getByRole('heading', { name: 'Send update files from this phone or computer' }),
        files,
        send,
      ],
      arrows: [
        { line: 1, to: files, from: 'right' },
        { line: 3, to: send, from: 'right' },
      ],
    }
  },
  'usb.png': async (page) => {
    await openUpdate(page)
    const look = page.getByRole('button', { name: 'Look for updates' })
    await look.click()
    const update = page.getByRole('button', { name: 'Update to v1.36…' })
    await expect(update).toBeVisible()
    return {
      area: [page.getByRole('heading', { name: 'Find an update' }), look, update],
      arrows: [{ line: 3, to: look, from: 'right' }],
    }
  },
  'start.png': async (page) => {
    await openUpdate(page)
    await page.getByRole('button', { name: 'Look for updates' }).click()
    await page.getByRole('button', { name: 'Update to v1.36…' }).click()
    const password = page.locator('label').filter({ hasText: 'Sign-in password' })
    const begin = page.getByRole('button', { name: 'Start update' })
    await expect(begin).toBeEnabled()
    return {
      area: [page.getByRole('heading', { name: 'Update to v1.36?' }), password, begin],
      arrows: [
        { line: 2, to: password, from: 'right' },
        { line: 3, to: begin, from: 'right' },
      ],
    }
  },
  'go-back.png': async (page) => {
    await openUpdate(page, {
      installed: 'v1.36',
      previous: { version: 'v1.35', at: '2027-02-01T09:00:00Z', confirmation: 'c'.repeat(64) },
    })
    await page.getByRole('button', { name: 'Go back to version v1.35' }).click()
    const typed = page.locator('label').filter({ hasText: 'Type GO BACK' })
    const back = page.getByRole('button', { name: 'Go back', exact: true })
    return {
      area: [page.getByRole('heading', { name: 'Go back to version v1.35?' }), typed, back],
      arrows: [{ line: 3, to: typed, from: 'right' }],
    }
  },
}

const SCROLLED = new Set([
  addTeachers,
  manageColleagues,
  manageServer,
  updateContentManager,
  classroomNavigator,
])
const PAGES: [StepGuide, typeof EDIT_LESSON_PLAN][] = [
  [editLessonPlan, EDIT_LESSON_PLAN],
  [editPresentation, EDIT_PRESENTATION],
  [discuss, DISCUSS],
  [addTeachers, ADD_TEACHERS],
  [manageColleagues, MANAGE_COLLEAGUES],
  [manageServer, MANAGE_SERVER],
  [updateContentManager, UPDATE],
  [classroomNavigator, CLASSROOM_NAVIGATOR],
]
for (const [guide, shots] of PAGES) {
  for (const file of pictureFiles(guide)) {
    test(`${guide.title}: ${file}`, async ({ page }, testInfo) => {
      const shot = await shots[file](page)
      await showSampleEmails(page)
      // The pages made before these scroll for themselves.
      if (SCROLLED.has(guide)) await toTop(shot.area[0])
      await takeCommittedPicture(
        page,
        {
          src: pictureSrc(guide, file),
          publicFolder: PUBLIC,
          // One fixed folder, so all the pictures are together in the uploaded results.
          resultsFolder: join(testInfo.project.outputDir, 'guide-pictures'),
          env: process.env,
        },
        { ...shot, testTag: MARK },
      )
    })
  }
}
