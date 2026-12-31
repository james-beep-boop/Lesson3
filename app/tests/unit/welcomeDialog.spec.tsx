// @vitest-environment jsdom
/**
 * The teacher welcome tour (issue 634): its steps in order, with the owner's wording, the Discuss step
 * for discussions on and off, the last step's buttons, every way of closing it, focus on the
 * step heading after Next and Back, and "shown once" (recorded as seen only when it is finished, skipped
 * or left with Escape, issue 671). Issue 925 updates the steps and the drawings to match the simpler teacher pages.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import WelcomeDialog from '@/components/WelcomeDialog'
import type { TourHeader } from '@/components/WelcomeDialog/tours'
import type { AdminWelcome } from '@/lib/gettingStarted'
import { welcomeDismissedKey } from '@/lib/welcomeDismissal'

// The page the browser shows, as the app router reports it: a new page or query under the same layout.
vi.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}))

const user = { id: 7, name: 'Amina Odhiambo' }

const STEPS = [
  ['Guided Tour', 'A quick tour of the main things you can do.'],
  [
    'Find your lesson plans',
    'Use My subjects for the subjects and grades you teach, or All subjects to see everything. Choose the star beside a plan to keep it under My favourites.',
  ],
  [
    'Open a plan and download it',
    'Choose a plan’s name to open it. Beside Lesson plan, choose PDF to read or print, or Word on a computer. Open All presentations and choose PDF for the whole set. Open More for other documents or to send the plan to a colleague.',
  ],
  [
    'Show it in class',
    'Open a lesson with a Presentation marker. In the box at the top of the lesson, choose PowerPoint to present or PDF to print. Choose Teacher aids to get the teacher notes and any handouts.',
  ],
  [
    'Join group discussions',
    'Discuss is where teachers take part in group discussions about a lesson. Everyone can read and reply. Note for later on a lesson keeps a private note you can post later.',
  ],
  [
    'Message someone directly',
    'Messages are to contact one person directly. A number on your initials shows you have unread messages. Tap your initials, then Messages. Open the Guide for more help.',
  ],
]

const dialog = () => screen.queryByRole('dialog')
/** The step on screen. Every step is drawn, stacked, so the others are inert (hidden and out of reach). */
const shown = () => document.querySelector<HTMLElement>('.tour-step:not([inert])')!
const heading = () => screen.getByRole('heading', { level: 3 })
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

function tourElement(forumEnabled = true, showManage = false, toursSeen = NOTHING_SEEN) {
  return (
    <WelcomeDialog
      user={user}
      forumEnabled={forumEnabled}
      classroomManager={false}
      showManage={showManage}
      typeLabel={showManage ? 'Site administrator' : 'Teacher'}
      editingGrants={[]}
      checklist={null}
      toursSeen={toursSeen}
    />
  )
}

function renderTour(forumEnabled = true, showManage = false, toursSeen = NOTHING_SEEN) {
  return render(tourElement(forumEnabled, showManage, toursSeen))
}

function renderEditingTour() {
  return render(
    <WelcomeDialog
      user={user}
      forumEnabled
      classroomManager={false}
      showManage={false}
      typeLabel="Teacher"
      editingGrants={[{ id: 12, subject: 'Biology', grade: 10 }]}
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
    heading: string
    body: string
    bold: string[]
    menu: string[] | null
    initialsAtEnd: boolean | null
  }[] = []
  for (;;) {
    const body = shown().querySelector('.welcome-body')!
    const nav = shown().querySelector('.tour-diagram .tour-band .tour-app-nav')
    seen.push({
      line: screen.getByRole('heading', { level: 2 }).textContent!,
      heading: heading().textContent!,
      body: body.textContent!,
      bold: Array.from(body.querySelectorAll('strong'), (b) => b.textContent!),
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
  it('walks the six steps in order with the agreed wording and step line', () => {
    renderTour()
    const seen = walk()
    expect(seen.map(({ heading, body }) => [heading, body])).toEqual(STEPS)
    expect(seen.map(({ line }) => line)).toEqual(
      STEPS.map((_, i) => `Welcome to Content Manager, Amina Odhiambo! · Step ${i + 1} of 6`),
    )
    expect(seen.map(({ bold }) => bold)).toEqual([
      [],
      ['My subjects', 'All subjects', 'My favourites'],
      ['Lesson plan', 'PDF', 'Word', 'All presentations', 'More'],
      ['Presentation', 'PowerPoint', 'PDF', 'Teacher aids'],
      ['Discuss', 'Note for later'],
      ['Messages'],
    ])
  })

  it('draws the simpler downloads above the lesson jump bar in page order', () => {
    renderTour()
    next()
    next()
    const diagram = shown().querySelector('.tour-diagram')!
    const toolbar = diagram.querySelector('.tour-export-bar--simple')!
    const [pdf, word, all, more] = [...toolbar.querySelectorAll('.btn')]
    expect(toolbar.firstElementChild?.textContent).toBe('Lesson plan')
    expect(pdf.className).toBe('btn btn--primary tour-ctl--hi')
    expect(pdf.parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe('↑Download')
    expect(word.className).toBe('btn doc-buttons__word tour-faded')
    expect(all.querySelector('.all-presentations__desktop')?.textContent).toBe(
      'All presentations ▾',
    )
    expect(all.querySelector('.all-presentations__phone')?.textContent).toBe('Presentations ▾')
    expect(more.textContent).toBe('More ▾')
    expect(diagram.querySelector('.tour-word-note')?.textContent).toContain('Word download')
    const jumpBar = toolbar.nextElementSibling!
    expect(jumpBar.classList).toContain('tour-doc-nav')
    expect(jumpBar.textContent).toBe('OverviewLessons1234')
    expect(jumpBar.querySelector('[href]')).toBeNull()
  })

  it.each<[TourHeader['typeLabel'], boolean]>([
    ['Site administrator', false],
    ['Subject-grade administrator', true],
    ['Teacher', true],
  ])('draws the controls for a plan a %s can edit', (typeLabel, scoped) => {
    render(
      <WelcomeDialog
        user={user}
        forumEnabled
        classroomManager={false}
        showManage
        typeLabel={typeLabel}
        editingGrants={typeLabel === 'Teacher' ? [{ id: 12, subject: 'Biology', grade: 10 }] : []}
        checklist={null}
        toursSeen={NOTHING_SEEN}
      />,
    )
    next()
    next()
    const toolbar = shown().querySelector('.tour-export-bar')!
    expect([...toolbar.querySelectorAll('.btn')].map((button) => button.textContent)).toEqual([
      'Edit',
      'PDF',
      'Word',
      'Share ▾',
    ])
    expect(toolbar.querySelector('.tour-ctl--hi')?.textContent).toBe('PDF')
    const body = () => shown().querySelector('.welcome-body')!.textContent!
    expect(body()).toContain('Open Share')
    expect(body().includes('All presentations')).toBe(scoped)
    expect(body().includes('More')).toBe(scoped)

    next()
    expect(shown().querySelector('.presentation-menu__word')?.textContent).toBe('Presentation ▾')
    expect(shown().querySelector('.lesson-presentation')).toBeNull()
    expect(body()).toContain('PPTX')
    expect(body().includes('open the lesson')).toBe(scoped)
  })

  it('draws the presentation marker and the open lesson’s downloads and favorite control', () => {
    renderTour()
    for (let i = 0; i < 3; i++) next()
    expect(heading().textContent).toBe('Show it in class')
    const diagram = shown().querySelector('.tour-diagram')!
    const marker = diagram.querySelector('.doc-disclosure__title .lesson-presentation-marker')!
    expect(marker.textContent).toBe('Presentation')
    expect(marker.querySelector('svg')).not.toBeNull()
    expect(marker.parentElement!.querySelector('.btn')).toBeNull()
    const box = marker.parentElement!.nextElementSibling!
    expect(box.classList).toContain('lesson-presentation')
    expect(box.querySelector('strong')?.textContent).toBe('Lesson 1 presentation')
    expect([...box.querySelectorAll('.btn')].map((btn) => btn.textContent)).toEqual([
      'PDF',
      'PowerPoint',
      'Teacher aids',
      '☆Favourite',
    ])
    expect(box.querySelector('.fav-toggle--labeled')?.tagName).toBe('SPAN')
    expect(box.querySelector('.tour-ctl--hi')?.textContent).toBe('PowerPoint')
    expect(box.querySelector('a')?.textContent).toBe('Message a colleague about it')
  })

  it('draws the library tabs and a lighter catalogue row with the star highlighted', () => {
    renderTour()
    next()
    expect(heading().textContent).toBe('Find your lesson plans')
    const diagram = shown().querySelector('.tour-diagram')!
    expect(diagram.querySelector('.lp-views__option[aria-pressed="true"]')?.textContent).toBe(
      'My subjects',
    )
    expect(diagram.querySelectorAll('.lp-views__option')[1].textContent).toBe('All subjects')
    expect(
      diagram.querySelectorAll('.lp-views__option')[2].querySelector('.lp-views__wide')
        ?.textContent,
    ).toBe('My favourites')
    expect(diagram.querySelector('.lp-teaching')?.textContent).toBe(
      'Your subjects: Biology Grade 10 · Change',
    )
    expect(diagram.querySelector('.strand-head')!.textContent).toBe(
      'Strand 1: Cell Biology and Biodiversity',
    )
    const row = diagram.querySelector('.substrand-row')!
    expect(row.querySelector('.substrand-num')!.textContent).toBe('1.2')
    expect(row.querySelector('.substrand-link .substrand-name')!.textContent).toBe(
      'Chemicals of Life',
    )
    expect(row.querySelector('.substrand-count')!.textContent).toBe('9 lessons · 2 presentations')
    const star = row.querySelector('.fav-toggle')!
    expect(star.classList.contains('tour-ctl--hi')).toBe(true)
    expect(star.querySelector('.fav-toggle__star')!.textContent).toBe('☆')
    expect(star.parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe(
      '↑Tap the star',
    )
    expect(row.querySelector('.substrand-actions .doc-buttons .doc-buttons__word')).not.toBeNull()
    expect([...row.querySelectorAll('.btn')].map((btn) => btn.textContent)).toEqual(['PDF', 'Word'])
  })

  it('draws the two library tabs a Site administrator sees', () => {
    renderTour(true, true)
    next()
    expect(
      [...shown().querySelectorAll('.lp-views__option')].map((tab) => tab.textContent),
    ).toEqual(['All lesson plans', 'My favourites'])
    expect(shown().querySelector('.lp-teaching')).toBeNull()
  })

  it.each([
    [true, false, ['Lessons', 'Discuss', 'Guide ▾']],
    [true, true, ['Lessons', 'Discuss', 'Manage', 'Guide ▾']],
    [false, true, ['Lessons', 'Discuss', 'Manage', 'Guide ▾']],
    [false, false, ['Lessons', 'Discuss', 'Guide ▾']],
  ])(
    'draws the top menu in the header order (discussions on: %s, sees Manage: %s), initials last',
    (forumEnabled, showManage, items) => {
      renderTour(forumEnabled, showManage)
      const seen = walk().filter(({ menu }) => menu !== null)
      // Guided Tour, the Discuss step and Messages draw the top menu.
      expect(seen.map(({ heading }) => heading)).toEqual([
        'Guided Tour',
        forumEnabled ? 'Join group discussions' : 'See what teachers change most',
        'Message someone directly',
      ])
      for (const step of seen) {
        expect(step.menu).toEqual(items)
        expect(step.initialsAtEnd).toBe(true)
      }
    },
  )

  it('draws the menu in the grey header band, the items in one menu row', () => {
    renderTour(true, true)
    const band = shown().querySelector('.tour-diagram > .tour-band')!
    expect(band.children).toHaveLength(2)
    // The page's one header is found by `.app-header` (the login helper, the catalogue specs); the
    // drawing must not be a second match while the tour is open.
    expect(document.querySelectorAll('.app-header')).toHaveLength(0)
    expect(band.lastElementChild!.className).toBe('tour-app-nav tour-mini')
  })

  it.each([
    [true, 'Join group discussions', '↑Group discussions'],
    [false, 'See what teachers change most', '↑Most edited'],
  ])(
    'highlights Discuss on its step, the rest faded (discussions on: %s)',
    (on, title, caption) => {
      renderTour(on, true)
      for (let i = 0; i < 4; i++) next()
      expect(heading().textContent).toBe(title)
      const nav = shown().querySelector('.tour-diagram .tour-app-nav')!
      const discuss = Array.from(nav.querySelectorAll('.tour-app-nav__link')).find(
        (el) => el.textContent === 'Discuss',
      )!
      expect(discuss.classList.contains('tour-ctl--hi')).toBe(true)
      expect(discuss.parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe(caption)
      const others = nav.querySelectorAll('.tour-app-nav__link:not(.tour-ctl--hi)')
      expect(others).toHaveLength(3)
      for (const el of others) expect(el.classList.contains('tour-faded')).toBe(true)
      expect(nav.querySelector('.tour-user-menu')!.classList.contains('tour-faded')).toBe(true)
    },
  )

  it.each([
    [false, 'Teacher'],
    [true, 'Site administrator'],
  ])('draws the open account menu on the Messages step (sees Manage: %s)', (showManage, type) => {
    renderTour(true, showManage)
    for (let i = 0; i < 5; i++) next()
    expect(heading().textContent).toBe('Message someone directly')
    const diagram = shown().querySelector('.tour-diagram')!
    const avatar = diagram.querySelector('.tour-app-nav .tour-user-menu__avatar')!
    expect(avatar.classList.contains('tour-ctl--hi')).toBe(true)
    expect(avatar.querySelector('.tour-user-menu__avatar-badge')!.textContent).toBe('2')
    const menu = diagram.querySelector('.tour-menu .tour-user-menu__dropdown')!
    expect(Array.from(menu.children, (el) => [el.className, el.textContent])).toEqual([
      ['tour-user-menu__type', type],
      ['tour-user-menu__item', 'Messages2'],
      ...(showManage ? [] : [['tour-user-menu__item tour-faded', 'What I teach']]),
      ['tour-user-menu__logout tour-faded', 'Log out'],
    ])
    const messages = menu.querySelector('.tour-user-menu__item .tour-ctl--hi')!
    expect(messages.querySelector('.tour-user-menu__badge')!.textContent).toBe('2')
    // No email address and no display-name form.
    expect(
      menu.querySelector('[class*="user-menu__name"], [class*="user-menu__edit"], input'),
    ).toBeNull()
    const avatarCaption = avatar.parentElement!.querySelector('.welcome-nav-arrow')
    expect(avatarCaption?.textContent).toBe('↑Tap your initials')
    expect(menu.previousElementSibling!.textContent).toBe('2 new messages →')
  })

  it('says Discuss shows what teachers change most when discussions are off, and still counts six', () => {
    renderTour(false)
    const overview = Array.from(
      shown().querySelectorAll('.tour-overview li'),
      (el) => el.textContent,
    )
    const seen = walk()
    const steps = STEPS.map((step) =>
      step[0] === 'Join group discussions'
        ? [
            'See what teachers change most',
            'Discuss shows the parts of lessons teachers change most, and why.',
          ]
        : step,
    )
    expect(seen.map(({ heading, body }) => [heading, body])).toEqual(steps)
    expect(overview).toEqual(steps.slice(1).map(([title]) => title))
    expect(seen[0].line).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 1 of 6')
    expect(seen[5].line).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 6 of 6')
    expect(seen.map(({ menu }) => menu)).toEqual([
      ['Lessons', 'Discuss', 'Guide ▾'],
      null,
      null,
      null,
      ['Lessons', 'Discuss', 'Guide ▾'],
      ['Lessons', 'Discuss', 'Guide ▾'],
    ])
  })

  it('adds a Classroom Navigator step before Messages while it is installed, drawing the blue button', () => {
    render(
      <WelcomeDialog
        user={user}
        forumEnabled
        classroomManager
        showManage={false}
        typeLabel="Teacher"
        editingGrants={[]}
        checklist={null}
        toursSeen={NOTHING_SEEN}
      />,
    )
    for (let i = 0; i < 5; i++) next()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(
      'Welcome to Content Manager, Amina Odhiambo! · Step 6 of 7',
    )
    expect(heading().textContent).toBe('Go to Classroom Navigator')
    const diagram = shown().querySelector('.tour-diagram')!
    expect(
      diagram
        .querySelector('.tour-app-nav .tour-user-menu__avatar')!
        .classList.contains('tour-ctl--hi'),
    ).toBe(true)
    const menu = diagram.querySelector('.tour-menu .tour-user-menu__dropdown')!
    expect(Array.from(menu.children, (el) => [el.className, el.textContent])).toEqual([
      ['tour-user-menu__type', 'Teacher'],
      ['btn btn--primary tour-user-menu__classroom tour-ctl--hi', 'Go to Classroom Navigator'],
      ['tour-user-menu__item tour-faded', 'Messages'],
      ['tour-user-menu__logout tour-faded', 'Log out'],
    ])
    // The button takes the real one's rule (`.user-menu .user-menu__classroom`) through its twins.
    expect(menu.closest('.tour-user-menu')).not.toBeNull()
    expect(menu.parentElement!.previousElementSibling!.textContent).toBe('Opens in a new tab →')
    next()
    expect(heading().textContent).toBe('Message someone directly')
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
    expect(line()).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 2 of 6')
    expect(heading().textContent).toBe('Find your lesson plans')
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
    expect(heading().textContent).toBe('Find your lesson plans')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(document.activeElement).toBe(heading())
    expect(heading().textContent).toBe('Guided Tour')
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
    expect(live.textContent).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 2 of 6')
  })

  it('is not counted as seen when it appears, so a reload part-way through brings it back from step 1', () => {
    const first = renderTour()
    expect(dialog()).toBeTruthy()
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBeNull()
    next()
    next()
    expect(line()).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 3 of 6')
    first.unmount()
    renderTour()
    expect(dialog()).toBeTruthy()
    expect(line()).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 1 of 6')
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
      expect(line()).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 3 of 6')
      // The layout re-renders on the same page: the tour keeps its step.
      rerender(tourElement())
      expect(line()).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 3 of 6')
      // Browser Back or Forward: the layout stays mounted, but the page under it has changed.
      window.history.pushState({}, '', to)
      rerender(tourElement())
      expect(line()).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 1 of 6')
      expect(heading().textContent).toBe('Guided Tour')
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
    renderTour(true, false, ACCOUNT_SEEN)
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
    renderTour(true, false, ACCOUNT_SEEN)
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

const site: AdminWelcome = { kind: 'site', facts: {} }
const checklistDialog = () =>
  screen.queryByRole('dialog', { name: 'Welcome to Content Manager, Amina Odhiambo!' })

function adminElement(checklist: AdminWelcome | null) {
  return (
    <WelcomeDialog
      user={user}
      forumEnabled
      classroomManager={false}
      showManage
      typeLabel="Site administrator"
      editingGrants={[]}
      checklist={checklist}
      toursSeen={NOTHING_SEEN}
    />
  )
}

const renderAdmin = (checklist: AdminWelcome | null = site) => render(adminElement(checklist))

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
  it('shows the checklist first, then the tour once it is put off, in the same visit', async () => {
    renderAdmin()
    expect(checklistDialog()).not.toBeNull()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Go to Manage' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remind me next time' }))
    await waitFor(() => expect(checklistDialog()).toBeNull())
    expect(line()).toBe('Welcome to Content Manager, Amina Odhiambo! · Step 1 of 6')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    // Putting off the checklist does not count the tour as seen.
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBe('1')
  })

  it('shows the whole tour once the checklist has been read', () => {
    renderAdmin(null)
    expect(walk().map(({ heading }) => heading)).toEqual(STEPS.map(([title]) => title))
    fireEvent.click(screen.getByRole('button', { name: 'Start browsing' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows the checklist straight away once the tour has been seen', () => {
    localStorage.setItem(welcomeDismissedKey(user.id), '1')
    renderAdmin()
    expect(screen.queryByRole('dialog', { name: /· Step / })).toBeNull()
    expect(checklistDialog()).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Go to Manage' })).toBeTruthy()
  })

  it('keeps a put-off checklist away when a box on Manage changes the address (issue 1116)', async () => {
    localStorage.setItem(welcomeDismissedKey(user.id), '1')
    const { rerender } = renderAdmin()
    fireEvent.click(screen.getByRole('button', { name: 'Remind me next time' }))
    await waitFor(() => expect(checklistDialog()).toBeNull())

    window.history.replaceState(null, '', '/manage?open=users')
    rerender(adminElement(site))
    expect(checklistDialog()).toBeNull()
  })

  it('shows neither dialog when the tour has been seen and no checklist is due', () => {
    localStorage.setItem(welcomeDismissedKey(user.id), '1')
    renderAdmin(null)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
