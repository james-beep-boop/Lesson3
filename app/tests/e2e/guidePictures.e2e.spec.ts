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

import { expect, test, type Page } from '@playwright/test'

import { discuss } from '../../src/components/Guide/steps/discuss'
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
  MARK,
  minimalBundleContent,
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
  for (const key of ['editor', 'teacher'] as const) {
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

const PAGES: [StepGuide, typeof EDIT_LESSON_PLAN][] = [
  [editLessonPlan, EDIT_LESSON_PLAN],
  [editPresentation, EDIT_PRESENTATION],
  [discuss, DISCUSS],
]
for (const [guide, shots] of PAGES) {
  for (const file of pictureFiles(guide)) {
    test(`${guide.title}: ${file}`, async ({ page }, testInfo) => {
      const shot = await shots[file](page)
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
