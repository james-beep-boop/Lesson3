/**
 * The step-by-step Guide pages (issue 1449): one content file per page feeds the app page and its section
 * of `USER_GUIDE.md`. `USER_GUIDE.md` is one read-only mount in the deps container, as for
 * `guideParity.spec.ts`; a missing file fails here.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const state = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/lib/session', () => ({ getSession: async () => ({ payload: {}, user: state.user }) }))
vi.mock('@/lib/systemFlags', () => ({ systemFlagsForRender: async () => ({ forumEnabled: true }) }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`)
  },
  notFound: () => {
    throw new Error('not found')
  },
}))

import EditLessonPlanGuidePage from '@/app/(frontend)/guide/edit-lesson-plan/page'
import EditPresentationGuidePage from '@/app/(frontend)/guide/edit-presentation/page'
import DiscussGuidePage from '@/app/(frontend)/guide/discuss/page'
import ManageColleaguesGuidePage from '@/app/(frontend)/guide/manage-colleagues/page'
import { OTHER_NOTES } from '@/decks/buildMessages'
import { STEP_PAGES } from '@/components/GuideMenu/stepPages'
import { STEP_GUIDES } from '@/components/Guide/steps'
import { editLessonPlan } from '@/components/Guide/steps/editLessonPlan'
import { editPresentation } from '@/components/Guide/steps/editPresentation'
import { discuss, discussGuideForForumState } from '@/components/Guide/steps/discuss'
import { manageColleagues } from '@/components/Guide/steps/manageColleagues'
import { pictureFiles, pictureSrc, stepGuidePath } from '@/components/Guide/steps/stepGuide'
import { withStepGuides } from '@/components/Guide/steps/userGuide'

import { REPO_ROOT } from '../helpers/repoRoot'

const userGuide = readFileSync(join(REPO_ROOT, 'USER_GUIDE.md'), 'utf8')

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Fails unless the file is a PNG with a width and a height above zero, under 100 KB (the limit for the
 * pictures committed for offline schools). A picture that is not a PNG, or is 0 pixels wide, shows nothing.
 */
function expectRealPng(path: string) {
  const png = readFileSync(path)
  expect(png.subarray(0, 8).equals(PNG_SIGNATURE), `${path} is not a PNG`).toBe(true)
  // The IHDR chunk holds the width and the height, as 4-byte big-endian numbers, at bytes 16 to 23.
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  expect(width > 0 && height > 0, `${path} is ${width} × ${height} pixels`).toBe(true)
  expect(png.length, `${path} is over 100 KB`).toBeLessThan(100_000)
}

const user = (overrides: Partial<User> = {}) =>
  ({ id: 1, roles: [], assignments: [], ...overrides }) as User
const users: [string, User, boolean][] = [
  ['Teacher', user(), false],
  [
    'Teacher with editing access',
    user({ assignments: [{ subjectGrade: 7, role: 'editor' }] }),
    true,
  ],
  [
    'Subject-grade administrator',
    user({ assignments: [{ subjectGrade: 7, role: 'subjectAdmin' }] }),
    true,
  ],
  ['Site administrator', user({ roles: ['siteAdmin'] }), true],
]

beforeEach(() => {
  state.user = null
})

describe('the USER_GUIDE.md sections', () => {
  it('are up to date (otherwise run `npm run generate:step-guides` in app/ and commit)', () => {
    expect(
      withStepGuides(userGuide, STEP_GUIDES) === userGuide,
      'USER_GUIDE.md is out of date with src/components/Guide/steps/. Run `npm run generate:step-guides` in app/ and commit the result.',
    ).toBe(true)
  })

  it('go stale when a word or a picture changes in the page, or in the section', () => {
    const [first, ...rest] = editLessonPlan.steps
    const part = first.parts[0]
    for (const parts of [
      [{ ...part, worked: 'Something else.' }],
      [{ ...part, picture: { ...part.picture!, file: 'other.png' } }],
    ]) {
      const changed = { ...editLessonPlan, steps: [{ ...first, parts }, ...rest] }
      expect(withStepGuides(userGuide, [changed])).not.toBe(userGuide)
    }
    const edited = userGuide.replace(first.why, 'Edited by hand.')
    expect(edited).not.toBe(userGuide)
    expect(withStepGuides(edited, STEP_GUIDES)).toBe(userGuide)
  })

  it.each(STEP_GUIDES)('link every picture of $title to itself, to open it full size', (guide) => {
    const images = [...userGuide.matchAll(/!\[[^\]]*\]\((app\/public[^)]+)\)/g)].map((m) => m[1])
    const linked = [...userGuide.matchAll(/\[!\[[^\]]+\]\((app\/public[^)]+)\)\]\(([^)]+)\)/g)]
    for (const file of pictureFiles(guide)) {
      const src = `app/public${pictureSrc(guide, file)}`
      expect(images.filter((image) => image === src)).toHaveLength(1)
      expect(linked.filter(([, image, target]) => image === src && target === src)).toHaveLength(1)
    }
  })

  it('point every picture link that is in public/ at a real PNG, not only the ones the page makes', () => {
    // A link typed by hand is not checked by the staleness test above, so check each target here.
    // A missing file is left to the browser check, as for the page's own pictures (see above).
    const targets = [...userGuide.matchAll(/\]\((app\/public\/[^)]+)\)/g)].map((m) => m[1])
    expect(targets.length).toBeGreaterThan(0)
    for (const target of new Set(targets)) {
      // `app/public` is inside `app/`, the folder this spec runs in, so read it from there.
      const path = join(process.cwd(), target.replace(/^app\//, ''))
      if (existsSync(path)) expectRealPng(path)
    }
  })

  it('name the place when a page has no section yet', () => {
    expect(() => withStepGuides('# Guide', STEP_GUIDES)).toThrow(/START edit-lesson-plan/)
  })
})

describe.each(STEP_GUIDES)('$title', (guide) => {
  it('has one Guide menu entry and a picture of its own for every part of a step', () => {
    const entries = STEP_PAGES.filter(({ href }) => href === stepGuidePath(guide))
    expect(entries.map(({ label }) => label)).toEqual([guide.title])
    const files = pictureFiles(guide)
    expect(new Set(files).size).toBe(files.length)
    for (const { parts } of guide.steps) expect(parts.length).toBeGreaterThan(0)
  })

  // A picture that is missing fails the browser check in `guideStepPages.e2e.spec.ts`, and
  // `guidePictures.e2e.spec.ts` makes it. It must not fail here as well: agentd runs these tests first,
  // and would never reach those, so the picture would never be made. A picture that is there must be a real PNG.
  it.each(pictureFiles(guide))('%s is a real PNG, when it is in public/', (file) => {
    const path = join(process.cwd(), 'public', pictureSrc(guide, file))
    if (existsSync(path)) expectRealPng(path)
  })

  it('never says "Editor"', () => {
    expect(JSON.stringify(guide)).not.toMatch(/\bEditors?\b/)
  })

  // David, 2026-12-31.
  it('does not describe asking for a version to be made Official', () => {
    // Manage lessons and the school server is for administrators, who make a version Official themselves.
    const words =
      guide.slug === 'manage-server'
        ? /(ask|request)[^.]*\bOfficial/i
        : /(ask|request|make|mark)[^.]*\bOfficial/i
    expect(JSON.stringify(guide)).not.toMatch(words)
  })
})

describe('/guide/edit-lesson-plan', () => {
  it('sends a signed-out visitor to sign in, and back here afterwards', async () => {
    await expect(EditLessonPlanGuidePage()).rejects.toThrow(
      'redirect /login?next=%2Fguide%2Fedit-lesson-plan',
    )
  })

  it.each(users)('opens for a %s', async (_label, who, canEdit) => {
    state.user = who
    const html = renderToStaticMarkup(await EditLessonPlanGuidePage())
    expect(html).toContain('<h1 class="title-accent">Edit a lesson plan</h1>')
    expect(html).toContain('aria-label="Back to the Guide"')
    expect(html.includes('href="/guide?at=find.request-editing"')).toBe(!canEdit)
  })

  it('shows eight numbered steps, each picture a link to itself at full size', async () => {
    state.user = users[1][1]
    const html = renderToStaticMarkup(await EditLessonPlanGuidePage())
    expect([...html.matchAll(/<h2>(\d+)\. /g)].map((m) => Number(m[1]))).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ])
    const linked = [
      ...html.matchAll(
        /<a class="guide-step__picture" href="([^"]+)"[^>]*><img src="([^"]+)" alt="[^"]+"/g,
      ),
    ]
    expect(linked.map((m) => m[1])).toEqual(
      pictureFiles(editLessonPlan).map((file) => pictureSrc(editLessonPlan, file)),
    )
    for (const [, href, src] of linked) expect(src).toBe(href)
    // The marks are drawn, never shown; "More detail" starts closed.
    expect(html).not.toMatch(/[*`]/)
    expect(html).toContain('<em>Save as draft</em>')
    expect(html).toContain('<code>- </code>')
    expect(html).toContain('<details><summary>More detail</summary>')
  })

  it('names every choice the app makes a teacher take on the way', () => {
    const lines = (step: number) =>
      editLessonPlan.steps[step - 1].parts.flatMap((part) => part.do).join('\n')
    // A draft opens on a box that keeps the form locked until this is chosen.
    expect(lines(1)).toContain('*Edit my draft*')
    expect(lines(5)).toContain('*Edit my draft*')
    // A draft of a plan that has changed since can only be read and copied: no *Edit my draft*.
    expect(lines(1)).toContain('no such button, follow step 5')
    expect(lines(5)).toMatch(
      /\*Open to copy\*[^]*no such button[^]*Copy the words[^]*\*Discard draft and edit original\*[^]*\*Discard draft\*[^]*Paste your words/,
    )
    // An administrator's draft keeps wording only, and the app asks first.
    expect(lines(4)).toMatch(/administrator[^]*only your wording[^]*answer keys[^]*new version/)
    // A save that affects attached documents asks once more, and saves nothing until it is confirmed.
    expect(lines(4)).toMatch(
      /\*This save affects these documents\*[^]*\*Confirm and save version\*/,
    )
    // *Send* stays off until a colleague is chosen in *To*.
    expect(lines(8)).toMatch(/\*Message a colleague\*[^]*\*To\*[^]*\*Send\*/)
  })
})

describe('/guide/edit-presentation', () => {
  it('sends a signed-out visitor to sign in, and back here afterwards', async () => {
    await expect(EditPresentationGuidePage()).rejects.toThrow(
      'redirect /login?next=%2Fguide%2Fedit-presentation',
    )
  })

  it.each(users)('opens for a %s', async (_label, who, canEdit) => {
    state.user = who
    const html = renderToStaticMarkup(await EditPresentationGuidePage())
    expect(html).toContain('<h1 class="title-accent">Edit a presentation</h1>')
    expect(html.includes('href="/guide?at=find.request-editing"')).toBe(!canEdit)
  })

  it('shows seven numbered steps, and who can change what under "More detail"', async () => {
    state.user = users[1][1]
    const html = renderToStaticMarkup(await EditPresentationGuidePage())
    expect([...html.matchAll(/<h2>(\d+)\. /g)].map((m) => Number(m[1]))).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ])
    // The marks are drawn, never shown.
    expect(html).not.toMatch(/[*`]/)
    const table = html.match(/<details><summary>More detail<\/summary>(?:(?!<\/details>).)*<table/)
    expect(table).not.toBeNull()
    const rows = [...html.matchAll(/<tr>(<td>.*?)<\/tr>/g)].map((m) =>
      [...m[1].matchAll(/<td>(.*?)<\/td>/g)].map((cell) => cell[1]),
    )
    expect(rows).toEqual([
      ['Words on each slide and its speaker notes', 'Yes', 'Yes'],
      ['Answer notes (such as LOOK FOR), the summary answers and minutes', 'No', 'Yes'],
      ['A check’s question, options and correct answer', 'No', 'No, fixed by ARES'],
      ['Slide order, pictures and links', 'No', 'No, fixed by ARES'],
    ])
    expect(userGuide).toContain('| Slide order, pictures and links | No | No, fixed by ARES |')
  })

  it('has a phone picture for picking a slide', () => {
    expect(editPresentation.steps[1].parts.map(({ title }) => title)).toEqual([
      'On a computer',
      'On a phone',
    ])
  })

  it('says what a draft leaves out, what stops a save, and where the download is', () => {
    const [draft] = editPresentation.steps[4].parts
    // The fields only an administrator can change (`adminFields`): a draft keeps none of them.
    expect(draft.do.join('\n')).toContain(
      'Changes to answer notes, summary answers and minutes are lost.',
    )
    // `newBuilderErrors`: a save is refused only for what the edit adds; the rest stops the download.
    expect(editPresentation.steps[3].more!.join('\n')).toMatch(
      /if your changes add text[^]*already did not fit[^]*can still save[^]*nobody can download/,
    )
    // `PresentationMenu` leaves out *Your favourite* when the menu already shows the starred version.
    expect(editPresentation.steps[6].parts[0].do.join('\n')).toMatch(
      /\*Your favourite\*[^]*no \*Your favourite\*[^]*\*PPTX\*[^]*\*DOWNLOAD\*/,
    )
  })

  it('tells what must be fixed on the real slide from what is only worth checking', () => {
    const { parts, more } = editPresentation.steps[3]
    const [{ do: lines, worked }] = parts
    expect(lines.find((line) => line.includes('*Fix these before saving*'))).toMatch(/shorter/)
    expect(lines.find((line) => line.includes('*Worth checking*'))).toMatch(
      /do not stop you from saving/,
    )
    // `BuilderMessages`: *Everything fits* never shows beside a note, so it cannot be the only sign.
    expect(worked).toMatch(/does not say \*Fix these before saving\*[^]*If there are no notes/)
    expect(more!.join('\n')).toContain(`*${OTHER_NOTES}*`)
    // The editor shows these words.
    const editor = readFileSync('src/components/DeckEditor/index.tsx', 'utf8')
    for (const words of [
      'Fix these before saving',
      'Worth checking',
      'Everything fits. Nothing to fix.',
    ]) {
      expect(editor).toContain(words)
    }
  })

  it('sends a teacher to the star of their own version, not the one in the lesson’s menu', () => {
    // The star in the Presentation menu is for the version the menu shows, usually the Official one.
    const [part] = editPresentation.steps[5].parts
    expect(part.do.join('\n')).toMatch(/your new version is on the page[^]*\*Your saved versions\*/)
  })
})

describe('/guide/discuss', () => {
  it('shows all seven steps when Discussions are on and only messages and Most edited when off', () => {
    expect(discussGuideForForumState(true).steps).toEqual(discuss.steps)
    expect(discussGuideForForumState(false).steps.map(({ title }) => title)).toEqual([
      'Send a message',
      'Reply to a message and check unread messages',
      'See what teachers discuss and change most',
    ])
  })

  it('sends a signed-out visitor to sign in, and opens for every staff user', async () => {
    await expect(DiscussGuidePage()).rejects.toThrow('redirect /login?next=%2Fguide%2Fdiscuss')
    for (const [, who] of users) {
      state.user = who
      const html = renderToStaticMarkup(await DiscussGuidePage())
      expect(html).toContain('<h1 class="title-accent">Discuss with colleagues</h1>')
      expect(html).toContain('Do not write learners’ names or ID numbers')
    }
  })
})

describe('/guide/manage-colleagues', () => {
  it('sends a signed-out visitor to sign in, and back here afterwards', async () => {
    await expect(ManageColleaguesGuidePage()).rejects.toThrow(
      'redirect /login?next=%2Fguide%2Fmanage-colleagues',
    )
  })

  it.each(users.slice(0, 2))('refuses a %s', async (_label, who) => {
    state.user = who
    await expect(ManageColleaguesGuidePage()).rejects.toThrow('not found')
  })

  const editingAccess = 'Review editing requests and change editing access'
  const handover = 'Hand administration to another person'
  const siteSteps = [
    editingAccess,
    'Make a password reset without email',
    'Change a person’s access',
  ]

  it.each([
    ['Subject-grade administrator', users[2][1], [editingAccess, handover]],
    ['Site administrator', users[3][1], siteSteps],
    [
      'Site administrator with a subject-grade assignment',
      user({ roles: ['siteAdmin'], assignments: users[2][1].assignments }),
      siteSteps,
    ],
  ] as const)('shows the steps a %s can do', async (_label, who, titles) => {
    state.user = who
    const html = renderToStaticMarkup(await ManageColleaguesGuidePage())
    expect(html).toContain('<h1 class="title-accent">Manage colleagues</h1>')
    expect([...html.matchAll(/<h2>\d+\. (.*?)<\/h2>/g)].map((match) => match[1])).toEqual(titles)
    expect(html).not.toContain('You need editing access')
  })

  it.each([
    [editingAccess, /Site administrator.*\*New account\*.*\*Approve\* also approves their account/],
    [siteSteps[1], /\*Copy link\*.*select the link in the box and copy it/],
    [siteSteps[1], /\*Has not signed in\*.*\*New sign-in code\* under \*Access\*/],
    [siteSteps[1], /\*Sign-in disabled\*.*reset button is hidden/],
    [siteSteps[2], /\*Save access\*.*changed \*Site administrator\*.*check the person.*confirm/],
  ])('explains the extra instructions for %s (%s)', (title, instruction) => {
    const step = manageColleagues.steps.find((candidate) => candidate.title === title)
    expect(step?.parts.flatMap((part) => part.do).join('\n')).toMatch(instruction)
  })

  it('lists all four steps and their audiences in the manual', () => {
    const section = userGuide.match(
      /<!-- START manage-colleagues:.*?-->([\s\S]*?)<!-- END manage-colleagues -->/,
    )?.[1]
    expect(
      [...section!.matchAll(/#### \d+\. (.*?)\n\n\*Who: (.*?)\*/g)].map((match) => match.slice(1)),
    ).toEqual([
      [editingAccess, 'Subject-grade admin, Site admin'],
      [handover, 'Subject-grade admin'],
      [siteSteps[1], 'Site admin'],
      [siteSteps[2], 'Site admin'],
    ])
  })
})
