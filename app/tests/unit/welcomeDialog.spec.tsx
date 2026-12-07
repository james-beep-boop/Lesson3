// @vitest-environment jsdom
/**
 * The teacher welcome tour (issue 634): its steps in order, with the owner's wording, the Discuss step
 * left out while discussions are off, the last step's buttons, every way of closing it, focus on the
 * step heading after Next and Back, and "shown once" (recorded as seen when it appears). Issue 640 adds
 * the introduction on step 1, the three lesson numbers, the initials at the right of the drawn nav, and
 * PDF drawn before Share.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import WelcomeDialog from '@/components/WelcomeDialog'
import type { AdminWelcome } from '@/lib/gettingStarted'
import { welcomeDismissedKey } from '@/lib/welcomeDismissal'

const user = { id: 7, name: 'Amina Odhiambo' }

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
    'PDF gives you a ready-to-print copy of the Official version. Share sends a link or a QR code to a colleague.',
  ],
  [
    'Keep your favorites close',
    'Tap Favorite on any lesson plan you use. They wait for you under My favorites on the Lessons page.',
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
    'Open the lesson plan on a computer and choose Request editing access. Your subject administrator decides. The Guide explains everything else.',
  ],
]

const dialog = () => screen.queryByRole('dialog')
const heading = () => screen.getByRole('heading', { level: 3 })
const line = () => screen.getByRole('heading', { level: 2 }).textContent
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }))

function renderTour(forumEnabled = true, canEdit = false) {
  return render(
    <WelcomeDialog
      user={user}
      forumEnabled={forumEnabled}
      editingGrants={[]}
      canEdit={canEdit}
      checklist={null}
    />,
  )
}

/**
 * Walks the tour to its end, collecting per step: the step line, the introduction (or null), the
 * heading, the body and its bold words, the lesson-number boxes, the buttons its diagram draws (in
 * order), and whether its top navigation ends with the initials.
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
    initialsAtEnd: boolean | null
  }[] = []
  for (;;) {
    const body = document.querySelector('.welcome-body')!
    const navRow = document.querySelector('.tour-diagram .tour-row')
    const avatarCol = navRow?.querySelector('.tour-ctl--avatar')?.closest('.tour-col') ?? null
    seen.push({
      line: screen.getByRole('heading', { level: 2 }).textContent!,
      intro: document.querySelector('.tour-intro')?.textContent ?? null,
      heading: heading().textContent!,
      body: body.textContent!,
      bold: Array.from(body.querySelectorAll('strong'), (b) => b.textContent!),
      numbers: Array.from(
        document.querySelectorAll('.tour-row--nowrap .tour-ctl'),
        (el) => el.textContent!,
      ),
      buttons: Array.from(
        document.querySelectorAll('.tour-diagram .tour-ctl--btn'),
        (el) => el.textContent!,
      ),
      initialsAtEnd: avatarCol
        ? navRow!.lastElementChild === avatarCol && avatarCol.classList.contains('tour-col--end')
        : null,
    })
    if (!screen.queryByRole('button', { name: 'Next' })) return seen
    next()
  }
}

beforeEach(() => localStorage.clear())
afterEach(cleanup)

describe('teacher welcome tour', () => {
  it('walks the seven steps in order with the agreed wording and step line', () => {
    renderTour()
    const seen = walk()
    expect(seen.map(({ heading, body }) => [heading, body])).toEqual(STEPS)
    expect(seen.map(({ line }) => line)).toEqual(
      STEPS.map((_, i) => `Welcome, Amina Odhiambo! · Step ${i + 1} of 7`),
    )
    expect(seen.map(({ bold }) => bold)).toEqual([
      ['Lessons'],
      [],
      ['PDF', 'Share'],
      ['Favorite', 'My favorites'],
      ['Discuss'],
      ['Messages'],
      ['Request editing access', 'Guide'],
    ])
  })

  it('opens with a short introduction on step 1 only, in body text above the heading', () => {
    renderTour()
    const seen = walk()
    expect(seen.map(({ intro }) => intro)).toEqual([INTRO, null, null, null, null, null, null])
  })

  it('keeps the introduction out of the grey step line and above the heading', () => {
    renderTour()
    const intro = document.querySelector('.tour-intro')!
    expect(intro.textContent).toBe(INTRO)
    expect(intro.closest('.modal__title')).toBeNull()
    expect(intro.compareDocumentPosition(heading()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('draws the three lesson numbers in one row: 1 highlighted with a caption, 2 and 3 faded', () => {
    renderTour()
    next()
    expect(document.querySelectorAll('.tour-row--nowrap')).toHaveLength(1)
    const boxes = Array.from(document.querySelectorAll('.tour-row--nowrap .tour-ctl'))
    expect(boxes.map((el) => el.textContent)).toEqual(['1', '2', '3'])
    expect(boxes.every((el) => el.classList.contains('tour-ctl--num'))).toBe(true)
    expect(boxes[0].classList.contains('tour-ctl--hi')).toBe(true)
    expect(boxes[0].parentElement!.querySelector('.welcome-nav-arrow')!.textContent).toBe(
      '↑Or jump to it',
    )
    expect(boxes[1].parentElement!.classList.contains('tour-faded')).toBe(true)
    expect(boxes[2].parentElement!.classList.contains('tour-faded')).toBe(true)
    // The old top row (Overview, Lessons) is gone.
    expect(document.querySelector('.tour-diagram')!.textContent).not.toContain('Overview')
  })

  it('draws the buttons in the lesson page order: PDF before Share, and Request editing access first', () => {
    renderTour()
    const seen = walk()
    expect(seen.map(({ buttons }) => buttons)).toEqual([
      [],
      [],
      ['⤓ PDF', 'Share ▾'],
      ['☆ Favorite'],
      [],
      [],
      ['Request editing access', '⤓ PDF', 'Share ▾'],
    ])
    expect(seen.map(({ numbers }) => numbers)).toEqual([[], ['1', '2', '3'], [], [], [], [], []])
  })

  it('puts the highlighted PDF first and faded Share after it on the download step', () => {
    renderTour()
    walk()
    // Back to step 3 (download), from the last step.
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(heading().textContent).toBe('Download to print or share')
    const [pdf, share] = Array.from(document.querySelectorAll('.tour-diagram .tour-ctl--btn'))
    expect(pdf.textContent).toBe('⤓ PDF')
    expect(pdf.classList.contains('tour-ctl--hi')).toBe(true)
    expect(share.textContent).toBe('Share ▾')
    expect(share.parentElement!.classList.contains('tour-faded')).toBe(true)
  })

  it('puts the initials at the right-hand end of each drawn navigation row', () => {
    renderTour()
    const seen = walk()
    // Find a lesson plan, Discuss and Messages draw the top navigation; the others draw no initials.
    expect(seen.map(({ initialsAtEnd }) => initialsAtEnd)).toEqual([
      true,
      null,
      null,
      null,
      true,
      true,
      null,
    ])
  })

  it('leaves out the Discuss step when discussions are off, and counts six', () => {
    renderTour(false)
    const seen = walk()
    expect(seen.map(({ heading }) => heading)).toEqual(
      STEPS.filter(([title]) => title !== 'Join group discussions').map(([title]) => title),
    )
    expect(seen[0].line).toBe('Welcome, Amina Odhiambo! · Step 1 of 6')
    expect(seen[5].line).toBe('Welcome, Amina Odhiambo! · Step 6 of 6')
    // The drawn nav follows the real one: no Discuss either.
    expect(document.querySelector('.tour-diagram')!.textContent).not.toContain('Discuss')
    expect(seen.map(({ initialsAtEnd }) => initialsAtEnd)).toEqual([
      true,
      null,
      null,
      null,
      true,
      null,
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
    const diagram = document.querySelector('.tour-diagram')!
    expect(diagram.getAttribute('aria-hidden')).toBe('true')
    expect(diagram.querySelector('.tour-ctl--hi')!.textContent).toBe('Lessons')
    expect(diagram.textContent).toContain('Start here')
    expect(diagram.textContent).toContain('Search lesson plans')
  })

  it.each([
    ['×', () => fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))],
    ['Skip tour', () => fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ])('closes with %s', (_label, close) => {
    renderTour()
    next()
    close()
    expect(dialog()).toBeNull()
  })

  it('closes when a link inside it is followed', () => {
    renderTour()
    walk()
    // jsdom cannot follow the link; the dialog closes on the click either way.
    document.addEventListener('click', (event) => event.preventDefault(), { once: true })
    fireEvent.click(screen.getByRole('link', { name: 'Guide' }))
    expect(dialog()).toBeNull()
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

  it('announces the step line to screen readers', () => {
    renderTour()
    next()
    const live = document.querySelector('[aria-live="polite"]')!
    expect(live.textContent).toBe('Welcome, Amina Odhiambo! · Step 2 of 7')
  })

  it('counts as seen when it appears, so it does not come back', () => {
    const first = renderTour()
    expect(dialog()).toBeTruthy()
    expect(localStorage.getItem(welcomeDismissedKey(user.id))).toBe('1')
    first.unmount()
    renderTour()
    expect(dialog()).toBeNull()
  })
})

const ADAPT = 'Want to adapt a lesson?'
const site: AdminWelcome = { kind: 'site', facts: {} }
const checklistDialog = () => screen.queryByRole('dialog', { name: 'Welcome, Amina Odhiambo!' })

function renderAdmin(checklist: AdminWelcome | null = site) {
  return render(
    <WelcomeDialog user={user} forumEnabled editingGrants={[]} canEdit checklist={checklist} />,
  )
}

describe('step 7 of the teacher tour', () => {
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
    expect(seen.at(-1)!.line).toBe('Welcome, Amina Odhiambo! · Step 6 of 6')
    expect(screen.getByRole('button', { name: 'Start browsing' })).toBeTruthy()
  })

  it('counts five steps when it is left out and discussions are off', () => {
    renderTour(false, true)
    expect(walk().at(-1)!.line).toBe('Welcome, Amina Odhiambo! · Step 5 of 5')
  })
})

describe('administrators', () => {
  it('shows the teacher tour first, then the checklist once the tour closes, in the same visit', () => {
    renderAdmin()
    expect(line()).toBe('Welcome, Amina Odhiambo! · Step 1 of 6')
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
