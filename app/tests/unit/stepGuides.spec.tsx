/**
 * The step-by-step Guide pages (issue 1449): one content file per page feeds the app page and its section
 * of `USER_GUIDE.md`. `USER_GUIDE.md` is one read-only mount in the deps container, as for
 * `guideParity.spec.ts`; a missing file fails here.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const state = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/lib/session', () => ({ getSession: async () => ({ payload: {}, user: state.user }) }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`)
  },
}))

import EditLessonPlanGuidePage from '@/app/(frontend)/guide/edit-lesson-plan/page'
import { STEP_PAGES } from '@/components/GuideMenu/stepPages'
import { STEP_GUIDES } from '@/components/Guide/steps'
import { editLessonPlan } from '@/components/Guide/steps/editLessonPlan'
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
      [{ ...part, picture: { ...part.picture, file: 'other.png' } }],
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

  it('point every picture link at a real PNG in public/, not only the ones the page makes', () => {
    // A link typed by hand is not checked by the staleness test above, so check each target here.
    const targets = [...userGuide.matchAll(/\]\((app\/public\/[^)]+)\)/g)].map((m) => m[1])
    expect(targets.length).toBeGreaterThan(0)
    for (const target of new Set(targets)) {
      // `app/public` is inside `app/`, the folder this spec runs in, so read it from there.
      expectRealPng(join(process.cwd(), target.replace(/^app\//, '')))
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

  it.each(pictureFiles(guide))('has %s in public/, as a real PNG', (file) => {
    expectRealPng(join(process.cwd(), 'public', pictureSrc(guide, file)))
  })

  it('never says "Editor"', () => {
    expect(JSON.stringify(guide)).not.toMatch(/\bEditors?\b/)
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

  // David, 2026-12-31.
  it('does not describe asking for a version to be made Official', () => {
    expect(JSON.stringify(editLessonPlan)).not.toMatch(/(ask|request|make|mark)[^.]*\bOfficial/i)
  })
})
