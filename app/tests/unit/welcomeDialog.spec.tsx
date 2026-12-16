// @vitest-environment jsdom
/**
 * The teacher welcome tour (issue 634): its steps in order, with the owner's wording, the Discuss step
 * left out while discussions are off, the last step's buttons, every way of closing it, focus on the
 * step heading after Next and Back, and "shown once" (recorded as seen only when it is finished, skipped
 * or left with Escape, issue 671). Issue 640 adds the introduction on step 1. Issue 644 draws the diagrams
 * in the real controls' own classes: the top menu in the real order with Discuss and Manage as the header
 * decides, the lesson bar, PDF / Word / Share, a catalogue row, and the open account menu.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import WelcomeDialog from '@/components/WelcomeDialog'
import type { AdminWelcome } from '@/lib/gettingStarted'
import { welcomeDismissedKey } from '@/lib/welcomeDismissal'

// The page the browser shows, as the app router reports it: a new page or query under the same layout.
vi.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}))

const user = { id: 7, name: 'Amina Odhiambo' }

const INTRO_HEADING = 'Guided Tour:'
const INTRO =
  "Here's a quick tour of the main things you can do. It takes about a minute, and you can skip it at any time."

const STEPS = [
  [
    'Find a lesson plan',
    'Every lesson plan is under Lessons. Search by topic, or narrow the list by subject and grade.',
  ],
  [
    'Open a lesson plan',
    'A lesson plan holds a whole unit. Each part starts closed, so tap a part to open it, or jump straight to a lesson by its number.',
  ],
  [
    'Download to print or share',
    'PDF gives you a ready-to-print copy of the Official version. More has the other documents, and sends the lesson plan to a colleague.',
  ],
  [
    'Show it in class',
    'Lessons with a presentation say Presentation on their row. Open the lesson, then download PowerPoint to present, or PDF to print.',
  ],
  [
    'Keep your favorites close',
    'On the Lessons page, open a strand. Tap the star beside a lesson plan to keep it under My favorites.',
  ],
  [
    'Join group discussions',
    'Discuss is where teachers take part in group discussions about a lesson. Everyone can read and reply.',
  ],
  [
    'Message someone directly',
    'Messages are to contact one person directly. A blue number on your initials shows you have unread messages. Tap your initials, then Messages.',
  ],
  [
    'Want to adapt a lesson?',
    'Tap your initials, then What I teach, to ask for editing access. You can also choose Ask for editing access at the foot of a lesson plan. Your administrator decides. The Guide explains everything else.',
  ],
]

const dialog = () => screen.queryByRole('dialog')
/** The step on screen. Every step is drawn, stacked, so the others are inert (hidden and out of reach). */
const shown = () => document.querySelector<HTMLElement>('.tour-step:not([inert])')!
/** The step's own heading: the last one, after step 1's "Guided Tour:". */
const heading = () => screen.getAllByRole('heading', { level: 3 }).at(-1)!
const line = () => screen.getByRole('heading', { level: 2 }).textContent
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }))

const NOTHING_SEEN = { teacher: false, subjectGradeIds: [] }
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }))
/** The bodies of the account saves (issue 730), in order. */
const saves = () =>
  fetchMock.mock.calls.map(([url, init]) => {
    expect(url).toBe(`/api/users/${user.id}/tour-seen`)
    expect(init?.method).toBe('POST')
    return JSON.parse(String(init?.body))
  })

function tourElement(
  forumEnabled = true,
  canEdit = false,
  showManage = false,
  toursSeen = NOTHING_SEEN,
) {
  return (
    <WelcomeDialog
      user={user}
      forumEnabled={forumEnabled}
      showManage={showManage}
      typeLabel={showManage ? 'Site administrator' : 'Teacher'}
      editingGrants={[]}
      canEdit={canEdit}
      checklist={null}
      toursSeen={toursSeen}
    />
  )
}

function renderTour(
  forumEnabled = true,
  canEdit = false,
  showManage = false,
  toursSeen = NOTHING_SEEN,
) {
  return render(tourElement(forumEnabled, canEdit, showManage, toursSeen))
}

function renderEditingTour() {
  return render(
    <WelcomeDialog
      user={user}
      forumEnabled
      showManage={false}
      typeLabel="Teacher"
      editingGrants={[{ id: 12, subject: 'Biology', grade: 10 }]}
      canEdit
      checklist={null}
      toursSeen={{ teacher: true, subjectGradeIds: [] }}
    />,
  )
}

/**
 * Walks the tour to its end, collecting per step: the step line, the introduction (or null), the
 * heading, the body and its bold words, the lesson-number boxes, the buttons its diagram draws (in
 * order), the drawn top menu's items (or null), and whether that menu ends with the initials.
 */
function walk() {
  const seen: {
    line: string
    intro: string | null
    heading: string
    body: string
    bold: string[]
    numbers: string[]
    buttons: string[]
    menu: string[] | null
    initialsAtEnd: boolean | null
  }[] = []
  for (;;) {
    const body = shown().querySelector('.welcome-body')!
    const nav = shown().querySelector('.tour-diagram .tour-band .tour-app-nav')
    seen.push({
      line: screen.getByRole('heading', { level: 2 }).textContent!,
      intro: shown().querySelector('.tour-intro')?.textContent ?? null,
      heading: heading().textContent!,
      body: body.textContent!,
      bold: Array.from(body.querySelectorAll('strong'), (b) => b.textContent!),
      numbers: Array.from(
        shown().querySelectorAll('.tour-diagram .tour-doc-nav__lesson'),
        (el) => el.textContent!,
      ),
      buttons: Array.from(shown().querySelectorAll('.tour-diagram .btn'), (el) => el.textContent!),
      menu: nav
        ? Array.from(nav.querySelectorAll('.tour-app-nav__link'), (el) => el.textContent!)
        : null,
      initialsAtEnd: nav
        ? nav.lastElementChild!.classList.contains('tour-user-menu') &&
          nav
            .lastElementChild!.querySelector('.tour-user-menu__avatar')!
            .textContent!.startsWith('AO')
        : null,
    })
    if (!screen.queryByRole('button', { name: 'Next' })) return seen
    next()
  }
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockClear()
  localStorage.clear()
  window.history.replaceState({}, '', '/')
})
afterEach(cleanup)

describe('teacher welcome tour', () => {
  it('walks the eight steps in order with the agreed wording and step line', () => {
    renderTour()
    const seen = walk()
    expect(seen.map(({ heading, body }) => [heading, body])).toEqual(STEPS)
    expect(seen.map(({ line }) => line)).toEqual(
      STEPS.map((_, i) => `Welcome to Maandalio, Amina Odhiambo! · Step ${i + 1} of 8`),
    )
    expect(seen.map(({ bold }) => bold)).toEqual([
      ['Lessons'],
      [],
      ['PDF', 'More'],
      ['Presentation'],
      ['My favorites'],
      ['Discuss'],
      ['Messages'],
      ['What I teach', 'Ask for editing access', 'Guide'],
    ])
  })

  it('opens with a short introduction on step 1 only, in body text above the heading', () => {
    renderTour()
    const seen = walk()
    expect(seen.map(({ intro }) => intro)).toEqual([
      INTRO,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ])
  })

  it('heads the introduction "Guided Tour:" in the step heading style, then the paragraph, then the step', () => {
    renderTour()
    const [guided, step] = screen.getAllByRole('heading', { level: 3 })
    expect(guided.textContent).toBe(INTRO_HEADING)
    expect(step.textContent).toBe('Find a lesson plan')
    expect(guided.className).toBe(step.className)
    const intro = shown().querySelector('.tour-intro')!
    expect(intro.textContent).toBe(INTRO)
    expect(intro.closest('.modal__title')).toBeNull()
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(guided, intro)).toBe(true)
    expect(follows(intro, step)).toBe(true)
    // Only step 1 has it.
    next()
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Open a lesson plan',
    ])
  })

  it('draws the real lesson bar: Overview, Lessons, then 1 to 4, with 1 highlighted', () => {
    renderTour()
    next()
    const bar = shown().querySelector('.tour-diagram .tour-doc-nav')!
    expect(bar.textContent).toBe('OverviewLessons1↑Or jump to it234')
    expect(bar.querySelector('.tour-doc-nav__label')!.textContent).toBe('Lessons')
    const boxes = Array.from(bar.querySelectorAll('.tour-doc-nav__lesson'))
    expect(boxes.map((el) => el.textContent)).toEqual(['1', '2', '3', '4'])
    expect(boxes[0].classList.contains('tour-ctl--hi')).toBe(true)
    expect(boxes[0].parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe(
      '↑Or jump to it',
    )
    for (const box of boxes.slice(1)) expect(box.classList.contains('tour-faded')).toBe(true)
    // The box that drops out on the narrowest phones.
    expect(boxes[3].classList.contains('tour-lesson-last')).toBe(true)
    // Drawn, not live: no addresses, nothing to follow or tab to.
    expect(bar.querySelector('[href]')).toBeNull()
    // The two section rows stay.
    expect(shown().querySelector('.tour-diagram')!.textContent).toContain('▸ Unit overview')
  })

  it('draws the buttons in the lesson page order: PDF, Word, More, and no row button', () => {
    renderTour()
    const seen = walk()
    expect(seen.map(({ buttons }) => buttons)).toEqual([
      [],
      [],
      ['PDF', 'Word', 'More ▾'],
      [],
      ['PDF', 'Word'],
      [],
      [],
      [],
    ])
    expect(seen.map(({ numbers }) => numbers)).toEqual([
      [],
      ['1', '2', '3', '4'],
      [],
      [],
      [],
      [],
      [],
      [],
    ])
  })

  it('draws PDF filled and highlighted, Word and Share faded, with the phone note for Word', () => {
    renderTour()
    for (let i = 0; i < 2; i++) next()
    expect(heading().textContent).toBe('Download to print or share')
    const [pdf, word, share] = Array.from(shown().querySelectorAll('.tour-diagram .btn'))
    expect(pdf.className).toBe('btn btn--primary tour-ctl--hi')
    expect(pdf.parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe('↑Download')
    // Word carries the class the page's own phone rule hides it by; the note shows only then.
    expect(word.className).toBe('btn doc-buttons__word tour-faded')
    expect(word.closest('.tour-doc-buttons--toolbar')).toBe(
      pdf.closest('.tour-doc-buttons--toolbar'),
    )
    expect(share.closest('.share-wrap')!.classList.contains('tour-faded')).toBe(true)
    expect(shown().querySelector('.tour-word-note')!.textContent).toBe(
      "On a computer you'll also see a Word download.",
    )
  })

  it('shows the highlighted Presentation marker, not a button, to a Teacher who cannot edit', () => {
    renderTour()
    for (let i = 0; i < 3; i++) next()
    expect(heading().textContent).toBe('Show it in class')
    const diagram = shown().querySelector('.tour-diagram')!
    expect(diagram.querySelector('.btn')).toBeNull()
    const marker = diagram.querySelector('.doc-disclosure__title .lesson-presentation-marker')!
    expect(marker.textContent).toBe('Presentation')
    expect(marker.querySelector('svg')).not.toBeNull()
    expect(marker.classList.contains('tour-ctl--hi')).toBe(true)
    expect(marker.parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe('↑Present')
  })

  it('keeps Share and the Presentation button for someone who can edit', () => {
    renderTour(true, true)
    const seen = walk()
    expect(seen.slice(2, 4).map(({ body, buttons }) => [body, buttons])).toEqual([
      [
        'PDF gives you a ready-to-print copy of the Official version. Share sends a link or a QR code to a colleague.',
        ['PDF', 'Word', 'Share ▾'],
      ],
      [
        'Lessons with a presentation have a Presentation button on their row. Download PowerPoint to present, or PDF to print.',
        ['Presentation ▾'],
      ],
    ])
  })

  it('shows a highlighted Presentation button after the print and share step', () => {
    renderTour(true, true)
    for (let i = 0; i < 3; i++) next()
    expect(heading().textContent).toBe('Show it in class')
    const diagram = shown().querySelector('.tour-diagram')!
    expect(
      diagram.querySelector('.doc-disclosure__title .presentation-list__title')!.textContent,
    ).toBe('Lesson 1 · Cell Structure')
    const button = diagram.querySelector('.btn.btn--quiet.btn--compact')!
    expect(button.textContent).toContain('Presentation ▾')
    expect(button.classList.contains('tour-ctl--hi')).toBe(true)
    expect(button.parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe('↑Present')
    expect(line()).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 4 of 7')
  })

  it('draws a catalogue row with the star highlighted, and no favorites tabs', () => {
    renderTour()
    for (let i = 0; i < 4; i++) next()
    expect(heading().textContent).toBe('Keep your favorites close')
    const diagram = shown().querySelector('.tour-diagram')!
    expect(diagram.querySelector('.strand-head')!.textContent).toBe(
      'Strand 1: Cell Biology and Biodiversity',
    )
    const row = diagram.querySelector('.substrand-row')!
    expect(row.querySelector('.substrand-num')!.textContent).toBe('1.2')
    expect(row.querySelector('.substrand-link .substrand-name')!.textContent).toBe(
      'Chemicals of Life',
    )
    expect(row.querySelector('.substrand-count')!.textContent).toBe('9 lessons')
    const star = row.querySelector('.fav-toggle')!
    expect(star.classList.contains('tour-ctl--hi')).toBe(true)
    expect(star.querySelector('.fav-toggle__star')!.textContent).toBe('☆')
    expect(star.parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe(
      '↑Tap the star',
    )
    expect(row.querySelector('.substrand-actions .doc-buttons .doc-buttons__word')).not.toBeNull()
    expect(diagram.textContent).not.toContain('All lesson plans')
    expect(diagram.textContent).not.toContain('My favorites')
  })

  it.each([
    [true, false, ['Lessons', 'Discuss', 'Guide']],
    [true, true, ['Lessons', 'Discuss', 'Manage', 'Guide']],
    [false, true, ['Lessons', 'Manage', 'Guide']],
    [false, false, ['Lessons', 'Guide']],
  ])(
    'draws the top menu in the header order (discussions on: %s, sees Manage: %s), initials last',
    (forumEnabled, showManage, items) => {
      renderTour(forumEnabled, true, showManage)
      const seen = walk().filter(({ menu }) => menu !== null)
      // Find a lesson plan, Discuss (while on) and Messages draw the top menu.
      expect(seen.map(({ heading }) => heading)).toEqual(
        forumEnabled
          ? ['Find a lesson plan', 'Join group discussions', 'Message someone directly']
          : ['Find a lesson plan', 'Message someone directly'],
      )
      for (const step of seen) {
        expect(step.menu).toEqual(items)
        expect(step.initialsAtEnd).toBe(true)
      }
    },
  )

  it('draws the menu in the grey header band, the items in one menu row', () => {
    renderTour(true, true, true)
    const band = shown().querySelector('.tour-diagram > .tour-band')!
    expect(band.children).toHaveLength(1)
    // The page's one header is found by `.app-header` (the login helper, the catalogue specs); the
    // drawing must not be a second match while the tour is open.
    expect(document.querySelectorAll('.app-header')).toHaveLength(0)
    expect(band.firstElementChild!.className).toBe('tour-app-nav tour-mini')
  })

  it('highlights Discuss on the discussions step, the rest faded', () => {
    renderTour(true, true, true)
    for (let i = 0; i < 5; i++) next()
    expect(heading().textContent).toBe('Join group discussions')
    const nav = shown().querySelector('.tour-diagram .tour-app-nav')!
    const discuss = Array.from(nav.querySelectorAll('.tour-app-nav__link')).find(
      (el) => el.textContent === 'Discuss',
    )!
    expect(discuss.classList.contains('tour-ctl--hi')).toBe(true)
    expect(discuss.parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe(
      '↑Group discussions',
    )
    const others = nav.querySelectorAll('.tour-app-nav__link:not(.tour-ctl--hi)')
    expect(others).toHaveLength(3)
    for (const el of others) expect(el.classList.contains('tour-faded')).toBe(true)
    expect(nav.querySelector('.tour-user-menu')!.classList.contains('tour-faded')).toBe(true)
  })

  it.each([
    [false, 'Teacher'],
    [true, 'Site administrator'],
  ])('draws the open account menu on the Messages step (sees Manage: %s)', (showManage, type) => {
    renderTour(true, true, showManage)
    for (let i = 0; i < 6; i++) next()
    expect(heading().textContent).toBe('Message someone directly')
    const diagram = shown().querySelector('.tour-diagram')!
    const avatar = diagram.querySelector('.tour-app-nav .tour-user-menu__avatar')!
    expect(avatar.classList.contains('tour-ctl--hi')).toBe(true)
    expect(avatar.querySelector('.tour-user-menu__avatar-badge')!.textContent).toBe('2')
    const menu = diagram.querySelector('.tour-menu .tour-user-menu__dropdown')!
    expect(Array.from(menu.children, (el) => [el.className, el.textContent])).toEqual([
      ['tour-user-menu__type', type],
      ['tour-user-menu__item', 'Messages2'],
      ['tour-user-menu__logout tour-faded', 'Log Out'],
    ])
    const messages = menu.querySelector('.tour-user-menu__item .tour-ctl--hi')!
    expect(messages.querySelector('.tour-user-menu__badge')!.textContent).toBe('2')
    // No email address and no display-name form.
    expect(
      menu.querySelector('[class*="user-menu__name"], [class*="user-menu__edit"], input'),
    ).toBeNull()
    // The captions sit beside, on the menu's left, pointing right; none above or below.
    expect(diagram.querySelector('.tour-band .tour-lead')!.textContent).toBe('Tap your initials →')
    expect(menu.previousElementSibling!.textContent).toBe('2 new messages →')
    expect(diagram.querySelector('.welcome-nav-arrow')).toBeNull()
  })

  it('draws the open account menu with What I teach highlighted on the last step (issue 729)', () => {
    renderTour()
    walk()
    expect(heading().textContent).toBe('Want to adapt a lesson?')
    const diagram = shown().querySelector('.tour-diagram')!
    const avatar = diagram.querySelector('.tour-app-nav .tour-user-menu__avatar')!
    expect(avatar.classList.contains('tour-ctl--hi')).toBe(true)
    const menu = diagram.querySelector('.tour-menu .tour-user-menu__dropdown')!
    expect(Array.from(menu.children, (el) => [el.className, el.textContent])).toEqual([
      ['tour-user-menu__type', 'Teacher'],
      ['tour-user-menu__item', 'What I teach'],
      ['tour-user-menu__logout tour-faded', 'Log Out'],
    ])
    expect(menu.querySelector('.tour-ctl--hi')!.textContent).toBe('What I teach')
    expect(diagram.querySelector('.tour-band .tour-lead')!.textContent).toBe('Tap your initials →')
    expect(menu.previousElementSibling!.textContent).toBe('Ask here →')
    // No lesson page action row any more: the drawing is the account menu.
    expect(diagram.querySelector('.tour-export-bar')).toBeNull()
  })

  it('leaves out the Discuss step when discussions are off, and counts seven', () => {
    renderTour(false)
    const seen = walk()
    expect(seen.map(({ heading }) => heading)).toEqual(
      STEPS.filter(([title]) => title !== 'Join group discussions').map(([title]) => title),
    )
    expect(seen[0].line).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 1 of 7')
    expect(seen[6].line).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 7 of 7')
    // The drawn menu follows the real one: no Discuss either.
    expect(seen.map(({ menu }) => menu)).toEqual([
      ['Lessons', 'Guide'],
      null,
      null,
      null,
      null,
      ['Lessons', 'Guide'],
      ['Lessons', 'Guide'],
    ])
  })

  it('offers Skip tour and Next on step 1, adds Back from step 2, and ends with Start browsing', () => {
    renderTour()
    expect(screen.getByRole('button', { name: 'Skip tour' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    next()
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    walk()
    expect(screen.queryByRole('button', { name: 'Skip tour' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start browsing' }))
    expect(dialog()).toBeNull()
  })

  it('draws the diagrams for sighted users only, highlighting the control the step is about', () => {
    renderTour()
    const diagram = shown().querySelector('.tour-diagram')!
    expect(diagram.getAttribute('aria-hidden')).toBe('true')
    expect(diagram.querySelector('.tour-ctl--hi')!.textContent).toBe('Lessons')
    expect(diagram.textContent).toContain('Start here')
    expect(diagram.textContent).toContain('Search lesson plans')
  })

  it.each([
    ['Skip tour', () => fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ])('closes with %s, records it as seen, and stays away on the next load', (_label, close) => {
    const first = renderTour()
    next()
    close()
    expect(dialog()).toBeNull()
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBe('1')
    first.unmount()
    renderTour()
    expect(dialog()).toBeNull()
  })

  it('closes when a link inside it is followed, and records it as seen', () => {
    renderTour()
    walk()
    // jsdom cannot follow the link; the dialog closes on the click either way.
    document.addEventListener('click', (event) => event.preventDefault(), { once: true })
    fireEvent.click(screen.getByRole('link', { name: 'Guide' }))
    expect(dialog()).toBeNull()
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBe('1')
  })

  it('has no × button', () => {
    renderTour()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    expect(document.querySelector('.welcome-close')).toBeNull()
  })

  it('stays open on the same step when the backdrop is clicked or tapped', () => {
    renderTour()
    next()
    const backdrop = document.querySelector('.modal-backdrop')!
    fireEvent.mouseDown(backdrop)
    fireEvent.click(backdrop)
    fireEvent.touchStart(backdrop)
    fireEvent.touchEnd(backdrop)
    expect(dialog()).toBeTruthy()
    expect(line()).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 2 of 8')
    expect(heading().textContent).toBe('Open a lesson plan')
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBeNull()
  })

  it('draws Skip tour as a button in the same classes as Back, on the left of the footer', () => {
    renderTour()
    next()
    const skip = screen.getByRole('button', { name: 'Skip tour' })
    const back = screen.getByRole('button', { name: 'Back' })
    expect(skip.className).toBe('btn')
    expect(skip.className).toBe(back.className)
    expect(skip.parentElement!.className).toBe('tour-footer')
    expect(back.closest('.tour-footer__nav')).not.toBeNull()
  })

  it('moves focus to the step heading on Next and Back', () => {
    renderTour()
    next()
    expect(document.activeElement).toBe(heading())
    expect(heading().textContent).toBe('Open a lesson plan')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(document.activeElement).toBe(heading())
    expect(heading().textContent).toBe('Find a lesson plan')
  })

  it('draws every step stacked but shows one: the others are inert and hidden from screen readers', () => {
    renderTour()
    const steps = Array.from(document.querySelectorAll<HTMLElement>('.tour-step'))
    expect(steps).toHaveLength(STEPS.length)
    const shownSteps = () => steps.filter((s) => !s.hasAttribute('inert'))
    expect(shownSteps()).toEqual([steps[0]])
    expect(steps[1].getAttribute('aria-hidden')).toBe('true')
    next()
    expect(shownSteps()).toEqual([steps[1]])
    expect(steps[1].getAttribute('aria-hidden')).toBeNull()
    expect(steps[0].getAttribute('aria-hidden')).toBe('true')
  })

  it('announces the step line to screen readers', () => {
    renderTour()
    next()
    const live = document.querySelector('[aria-live="polite"]')!
    expect(live.textContent).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 2 of 8')
  })

  it('is not counted as seen when it appears, so a reload part-way through brings it back from step 1', () => {
    const first = renderTour()
    expect(dialog()).toBeTruthy()
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBeNull()
    next()
    next()
    expect(line()).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 3 of 8')
    first.unmount()
    renderTour()
    expect(dialog()).toBeTruthy()
    expect(line()).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 1 of 8')
  })

  it.each([
    ['another page', '/guide'],
    ['the same page with another query', '/?presentation=2'],
  ])(
    'starts again from step 1 when browser navigation shows %s with the tour open',
    (_label, to) => {
      const { rerender } = renderTour()
      next()
      next()
      expect(line()).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 3 of 8')
      // The layout re-renders on the same page: the tour keeps its step.
      rerender(tourElement())
      expect(line()).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 3 of 8')
      // Browser Back or Forward: the layout stays mounted, but the page under it has changed.
      window.history.pushState({}, '', to)
      rerender(tourElement())
      expect(line()).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 1 of 8')
      expect(heading().textContent).toBe('Find a lesson plan')
      expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBeNull()
    },
  )

  it('is counted as seen once it is finished, so it stays away', () => {
    const first = renderTour()
    walk()
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start browsing' }))
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBe('1')
    first.unmount()
    renderTour()
    expect(dialog()).toBeNull()
  })
})

describe('remembered on the account (issue 730)', () => {
  const ACCOUNT_SEEN = { teacher: true, subjectGradeIds: [] }

  it.each([
    ['Skip tour', () => fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
    [
      'Start browsing',
      () => {
        walk()
        fireEvent.click(screen.getByRole('button', { name: 'Start browsing' }))
      },
    ],
  ])('saves it to the account when closed with %s', (_label, close) => {
    renderTour()
    expect(fetchMock).not.toHaveBeenCalled()
    close()
    expect(dialog()).toBeNull()
    expect(saves()).toEqual([{ teacher: true, subjectGradeIds: [] }])
  })

  it('does not save it when it appears or moves between steps', () => {
    renderTour()
    next()
    next()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stays away on a browser that has never stored it when the account remembers it', () => {
    renderTour(true, false, false, ACCOUNT_SEEN)
    expect(dialog()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('saves to the account, once, a tour this browser remembers from before', () => {
    localStorage.setItem(welcomeDismissedKey(user.id), '1')
    const { rerender } = renderTour()
    expect(dialog()).toBeNull()
    expect(saves()).toEqual([{ teacher: true, subjectGradeIds: [] }])
    // Client navigation: the layout's account props are stale, and nothing is saved again.
    window.history.pushState({}, '', '/guide')
    rerender(tourElement())
    expect(dialog()).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('saves nothing when the browser and the account both remember it', () => {
    localStorage.setItem(welcomeDismissedKey(user.id), '1')
    renderTour(true, false, false, ACCOUNT_SEEN)
    expect(dialog()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stays away on the next page after it was skipped, even where this browser cannot store it', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked')
    })
    try {
      const { rerender } = renderTour()
      fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
      expect(saves()).toEqual([{ teacher: true, subjectGradeIds: [] }])
      window.history.pushState({}, '', '/guide')
      rerender(tourElement())
      expect(dialog()).toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      setItem.mockRestore()
    }
  })

  it('still shows when a save fails, until the browser copy is saved on a later page load', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const first = renderTour()
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    await Promise.resolve()
    first.unmount()
    // The next page load: the account still lacks it, the browser has it, and saves it again.
    renderTour()
    expect(dialog()).toBeNull()
    expect(saves()).toEqual([
      { teacher: true, subjectGradeIds: [] },
      { teacher: true, subjectGradeIds: [] },
    ])
  })
})

const ADAPT = 'Want to adapt a lesson?'
const site: AdminWelcome = { kind: 'site', facts: {} }
const checklistDialog = () =>
  screen.queryByRole('dialog', { name: 'Welcome to Maandalio, Amina Odhiambo!' })

function renderAdmin(checklist: AdminWelcome | null = site) {
  return render(
    <WelcomeDialog
      user={user}
      forumEnabled
      showManage
      typeLabel="Site administrator"
      editingGrants={[]}
      canEdit
      checklist={checklist}
      toursSeen={NOTHING_SEEN}
    />,
  )
}

describe('the adapt step of the teacher tour', () => {
  it('is kept for a Teacher without editing access', () => {
    renderTour(true, false)
    expect(walk().at(-1)!.heading).toBe(ADAPT)
  })

  it('is left out for someone who can already edit, so the tour ends on Messages', () => {
    renderTour(true, true)
    const seen = walk()
    expect(seen.map(({ heading }) => heading)).toEqual(
      STEPS.map(([title]) => title).filter((title) => title !== ADAPT),
    )
    expect(seen.at(-1)!.line).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 7 of 7')
    expect(screen.getByRole('button', { name: 'Start browsing' })).toBeTruthy()
  })

  it('counts six steps without the final step when discussions are off', () => {
    renderTour(false, true)
    expect(walk().at(-1)!.line).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 6 of 6')
  })
})

describe('editing-access tour', () => {
  it('explains how to edit a presentation from the lesson row', () => {
    renderEditingTour()
    expect(heading().textContent).toBe('Start editing')
    expect(shown().querySelector('.welcome-body')!.textContent).toContain(
      "For a presentation, choose Presentation → Edit presentation on the lesson's row.",
    )
  })
})

describe('administrators', () => {
  it('shows the teacher tour first, then the checklist once the tour closes, in the same visit', () => {
    renderAdmin()
    expect(line()).toBe('Welcome to Maandalio, Amina Odhiambo! · Step 1 of 7')
    expect(checklistDialog()).toBeNull()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    expect(checklistDialog()).not.toBeNull()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Go to Manage' })).toBeTruthy()
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBe('1')
  })

  it('walks to the end of the tour before the checklist, which follows Start browsing', () => {
    renderAdmin()
    const seen = walk()
    expect(seen.map(({ heading }) => heading)).not.toContain(ADAPT)
    expect(checklistDialog()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start browsing' }))
    expect(checklistDialog()).not.toBeNull()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  it('shows the checklist straight away once the tour has been seen', () => {
    localStorage.setItem(welcomeDismissedKey(user.id), '1')
    renderAdmin()
    expect(screen.queryByRole('dialog', { name: /· Step / })).toBeNull()
    expect(checklistDialog()).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Go to Manage' })).toBeTruthy()
  })

  it('shows neither dialog when the tour has been seen and no checklist is due', () => {
    localStorage.setItem(welcomeDismissedKey(user.id), '1')
    renderAdmin(null)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
