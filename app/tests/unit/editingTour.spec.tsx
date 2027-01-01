// @vitest-environment jsdom
/**
 * The editing-access tour (issue 634): shown once per subject-grade to a Teacher newly given editing
 * access, several new grants named in one tour, never to an administrator, never in the same page load
 * as the teacher tour, and the Guide menu's replay item, which runs both and stores nothing.
 * Issue 642: an administrator gets the teacher tour too (checked in welcomeDialog.spec.tsx).
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}))

import GuideMenu from '@/components/GuideMenu'
import WelcomeDialog from '@/components/WelcomeDialog'
import { editingSteps, teacherSteps, type TourHeader } from '@/components/WelcomeDialog/tours'
import {
  canEditSomewhere,
  editingTourScopeIds,
  loadEditingTourGrantsOrNone,
  replayTourScopeIds,
} from '@/lib/editingTour'
import { editingTourSeenKey, welcomeDismissedKey } from '@/lib/welcomeDismissal'
import type { User } from '@/payload-types'

const user = { id: 9, name: 'Brian Otieno' }
const biology = { id: 21, subject: 'Biology', grade: 10 }
const chemistry = { id: 22, subject: 'Chemistry', grade: 11 }
const physics = { id: 23, subject: 'Physics', grade: 12 }

/** What the header shows a Teacher: no Manage. */
const nav = { classroomManager: false, showManage: false, typeLabel: 'Teacher' as const }
const header = (forumEnabled: boolean) => ({ forumEnabled, ...nav })

/** The Guide menu on a frontend page, for someone with these editing-access grants. */
const guideMenu = (tourHeader: TourHeader, editingGrants: (typeof biology)[] = []) => (
  <GuideMenu
    steps={[]}
    showTechnicianGuide={false}
    tour={{ name: user.name, header: tourHeader, editingGrants }}
  />
)
function replay() {
  fireEvent.click(screen.getByRole('button', { name: 'Guide' }))
  fireEvent.click(screen.getByRole('button', { name: 'Take the guided tour again' }))
}

const line = () => screen.getByRole('heading', { level: 2 }).textContent
const heading = () => screen.getByRole('heading', { level: 3 }).textContent
/** The step on screen. Every step is drawn, stacked, so the others are inert (hidden and out of reach). */
const shown = () => document.querySelector<HTMLElement>('.tour-step:not([inert])')!
const body = () => shown().querySelector('.welcome-body')!.textContent
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }))

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }))
/** The bodies of the account saves (issue 730), in order. */
const saves = () =>
  fetchMock.mock.calls.map(([url, init]) => {
    expect(url).toBe(`/api/users/${user.id}/tour-seen`)
    return JSON.parse(String(init?.body))
  })

function show(
  editingGrants: (typeof biology)[],
  forumEnabled = true,
  toursSeen = { teacher: false, subjectGradeIds: [] as number[] },
) {
  return render(
    <WelcomeDialog
      user={user}
      forumEnabled={forumEnabled}
      {...nav}
      editingGrants={editingGrants}

      checklist={null}
      toursSeen={toursSeen}
    />,
  )
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockClear()
  localStorage.clear()
  // This browser has already shown the teacher tour.
  localStorage.setItem(welcomeDismissedKey(user.id), '1')
})
afterEach(cleanup)

describe('editing-access tour', () => {
  it('walks its four steps for one subject-grade and ends with Got it', () => {
    show([biology])
    const seen: string[][] = []
    for (;;) {
      seen.push([line()!, heading()!, body()!])
      if (!screen.queryByRole('button', { name: 'Next' })) break
      next()
    }
    const title = 'You can now edit Biology · Grade 10'
    expect(seen).toEqual([
      [
        `${title} · Step 1 of 4`,
        'Start editing',
        "Open any Biology Grade 10 lesson plan and choose Edit. Edit lesson plans on a computer. For a presentation, choose Presentation → Edit presentation on the lesson's row. You can edit presentations on a phone too, but a computer is easier.",
      ],
      [
        `${title} · Step 2 of 4`,
        'Save a version, or a draft',
        'Save as new version gives your work a version number. Other teachers with editing access for that subject and grade can open the saved version. Save as draft puts unfinished work aside, just for you.',
      ],
      [
        `${title} · Step 3 of 4`,
        'Pick up where you left off',
        'A lesson plan with your draft shows Continue editing. The Lessons page also reminds you.',
      ],
      [
        `${title} · Step 4 of 4`,
        'Who decides what teachers download',
        'In the subjects and grades you can now edit, lesson pages show version numbers. When there is more than one version, open Versions & details for the versions chip and Compare. The chip opens the list of saved versions. You’ll also see it beside plans in Lessons. Use Compare to see what changed. Teachers download the Official version. Your Subject-grade administrator can make a saved version Official.',
      ],
    ])
    expect(screen.queryByRole('button', { name: 'Skip tour' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is shown once per subject-grade, and a later grant gets its own tour', () => {
    const first = show([biology])
    expect(line()).toBe('You can now edit Biology · Grade 10 · Step 1 of 4')
    expect(localStorage.getItem(editingTourSeenKey(user.id, biology.id))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    expect(localStorage.getItem(editingTourSeenKey(user.id, biology.id))).toBe('1')
    first.unmount()

    const again = show([biology])
    expect(screen.queryByRole('dialog')).toBeNull()
    again.unmount()

    show([biology, chemistry])
    expect(line()).toBe('You can now edit Chemistry · Grade 11 · Step 1 of 4')
    expect(body()).toContain('Open any Chemistry Grade 11 lesson plan')
  })

  it('names several new subject-grades together and marks them all seen', () => {
    const first = show([biology, chemistry, physics])
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(line()).toBe(
      'You can now edit Biology · Grade 10 and Chemistry · Grade 11 and Physics · Grade 12 · Step 1 of 4',
    )
    expect(body()).toBe(
      "Open any of these lesson plans and choose Edit. Edit lesson plans on a computer. For a presentation, choose Presentation → Edit presentation on the lesson's row. You can edit presentations on a phone too, but a computer is easier.",
    )
    for (const grant of [biology, chemistry, physics]) {
      expect(localStorage.getItem(editingTourSeenKey(user.id, grant.id))).toBeNull()
    }
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    for (const grant of [biology, chemistry, physics]) {
      expect(localStorage.getItem(editingTourSeenKey(user.id, grant.id))).toBe('1')
    }
    first.unmount()
    show([biology, chemistry, physics])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('waits for a later page load when the teacher tour is due too', () => {
    localStorage.clear()
    const first = show([biology])
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 1 of 6')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.getItem(editingTourSeenKey(user.id, biology.id))).toBeNull()
    first.unmount()

    show([biology])
    expect(line()).toBe('You can now edit Biology · Grade 10 · Step 1 of 4')
  })

  it('is remembered on the account, so another browser does not show it again (issue 730)', () => {
    const first = show([biology, chemistry], true, { teacher: true, subjectGradeIds: [] })
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    expect(saves()).toEqual([{ subjectGradeIds: [biology.id, chemistry.id] }])
    first.unmount()

    // A new browser: nothing stored here, and the account remembers both tours.
    localStorage.clear()
    fetchMock.mockClear()
    show([biology, chemistry], true, { teacher: true, subjectGradeIds: [biology.id, chemistry.id] })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('shows only the subject-grades the account does not remember', () => {
    show([biology, chemistry], true, { teacher: true, subjectGradeIds: [biology.id] })
    expect(line()).toBe('You can now edit Chemistry · Grade 11 · Step 1 of 4')
  })

  it('saves to the account, once, the subject-grades this browser remembers from before', () => {
    localStorage.setItem(editingTourSeenKey(user.id, biology.id), '1')
    const { rerender } = show([biology], true, { teacher: true, subjectGradeIds: [] })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(saves()).toEqual([{ subjectGradeIds: [biology.id] }])
    // The layout draws again with the same (stale) account props: no second save.
    rerender(
      <WelcomeDialog
        user={user}
        forumEnabled
        {...nav}
        editingGrants={[biology]}

        checklist={null}
        toursSeen={{ teacher: true, subjectGradeIds: [] }}
      />,
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('counts a user who can edit anywhere as able to edit, and an administrator too', () => {
    const editor = { assignments: [{ subjectGrade: 21, role: 'editor' }] } as User
    const subjectAdmin = { assignments: [{ subjectGrade: 22, role: 'subjectAdmin' }] } as User
    const siteAdmin = { roles: ['siteAdmin'], assignments: [] } as unknown as User
    const teacher = { assignments: [] } as unknown as User
    expect(canEditSomewhere(editor)).toBe(true)
    expect(canEditSomewhere(subjectAdmin)).toBe(true)
    expect(canEditSomewhere(siteAdmin)).toBe(true)
    expect(canEditSomewhere(teacher)).toBe(false)
  })

  it('is not offered to administrators', () => {
    const editor = { assignments: [{ subjectGrade: 21, role: 'editor' }] } as User
    const subjectAdmin = {
      assignments: [
        { subjectGrade: 21, role: 'editor' },
        { subjectGrade: 22, role: 'subjectAdmin' },
      ],
    } as User
    const siteAdmin = {
      roles: ['siteAdmin'],
      assignments: [{ subjectGrade: 21, role: 'editor' }],
    } as User
    expect(editingTourScopeIds(editor)).toEqual([21])
    expect(editingTourScopeIds(subjectAdmin)).toEqual([])
    expect(editingTourScopeIds(siteAdmin)).toEqual([])
    expect(editingTourScopeIds({ assignments: [] } as unknown as User)).toEqual([])
    // Replaying from the Guide counts where an administrator may edit too.
    expect(replayTourScopeIds(subjectAdmin)).toEqual([21, 22])
  })
})

describe('Guide tour replay', () => {
  it('runs the teacher tour then the editing-access tour as one sequence, storing nothing', () => {
    localStorage.clear()
    render(guideMenu({ ...header(false), showManage: true }, [biology]))
    expect(screen.queryByRole('dialog')).toBeNull()
    replay()
    // Six teacher steps (Discuss has one with Discussions off too), then the four editing steps.
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 1 of 10')
    next()
    next()
    expect(body()).toContain('Open Share')
    next()
    next()
    expect(heading()).toBe('See what teachers change most')
    next()
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 6 of 10')
    expect(heading()).toBe('Message someone directly')
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy()
    next()
    expect(line()).toBe('You can now edit Biology · Grade 10 · Step 7 of 10')
    expect(heading()).toBe('Start editing')
    next()
    next()
    next()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.length).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('runs the teacher tour alone for someone without editing access', () => {
    render(guideMenu(header(true)))
    replay()
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 1 of 6')
    for (let i = 0; i < 5; i++) next()
    expect(screen.getByRole('button', { name: 'Start browsing' })).toBeTruthy()
  })

  it('replays the teacher tour for a Site administrator without editing grants', () => {
    render(
      guideMenu({
        forumEnabled: true,
        classroomManager: false,
        showManage: true,
        typeLabel: 'Site administrator',
      }),
    )
    replay()
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 1 of 6')
    for (let i = 0; i < 5; i++) next()
    expect(heading()).toBe('Message someone directly')
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 6 of 6')
    fireEvent.click(screen.getByRole('button', { name: 'Start browsing' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('diagrams', () => {
  it.each([
    ['teacher', header(true)],
    [
      'user with Manage access',
      {
        forumEnabled: false,
        classroomManager: true,
        showManage: true,
        typeLabel: 'Teacher' as const,
      },
    ],
  ])('lists the visible later steps for a %s', (_label, tourHeader) => {
    const steps = teacherSteps({ name: user.name, header: tourHeader })
    const first = steps[0]
    expect(first.body).toBe('A quick tour of the main things you can do.')
    expect(first.afterDiagram).toBeTruthy()

    const { getByRole, getAllByRole } = render(<>{first.afterDiagram}</>)
    expect(getByRole('list').tagName).toBe('OL')
    expect(getAllByRole('listitem').map((item) => item.textContent)).toEqual(
      steps.slice(1).map((step) => step.heading),
    )
    expect(getByRole('list').previousElementSibling?.textContent).toBe('In this tour')
  })

  it.each([
    ['teacher tour, discussions on', teacherSteps({ name: user.name, header: header(true) })],
    ['teacher tour, discussions off', teacherSteps({ name: user.name, header: header(false) })],
    [
      'teacher tour, Classroom Navigator on',
      teacherSteps({ name: user.name, header: { ...header(true), classroomManager: true } }),
    ],
    ['editing-access tour, one subject-grade', editingSteps([biology])],
    ['editing-access tour, several', editingSteps([biology, chemistry, physics])],
  ])('gives every highlighted control a caption: %s', (_label, steps) => {
    for (const step of steps) {
      const { container, unmount } = render(<div>{step.diagram}</div>)
      const highlights = [...container.querySelectorAll('.tour-ctl--hi')]
      expect(highlights.length, step.heading).toBeGreaterThan(0)
      // The Messages and Classroom Navigator steps point up to the initials and right to the
      // account menu.
      const beside = [...container.querySelectorAll('.tour-lead')].map((el) => el.textContent)
      const leads: Record<string, string> = {
        'Message someone directly': '2 new messages →',
        'Go to Classroom Navigator': 'Opens in a new tab →',
      }
      if (step.heading in leads) {
        expect(beside).toEqual([leads[step.heading]])
        expect(container.querySelector('.tour-user-menu .welcome-nav-arrow')?.textContent).toBe(
          '↑Tap your initials',
        )
      } else {
        expect(beside, step.heading).toEqual([])
        for (const hi of highlights) {
          const arrow = hi.parentElement!.querySelector(':scope > .welcome-nav-arrow')
          expect(arrow?.textContent ?? '', `${step.heading}: ${hi.textContent}`).toMatch(/^↑\S/)
        }
      }
      unmount()
    }
  })
})

/**
 * The page draws its header, nav, account menu, lesson bar and action row once, and page-wide lookups
 * (`page.locator('.user-menu__dropdown')`, the login helper's `.app-header`) rely on that. The drawings
 * take those controls' rules through `tour-` twin classes instead, so no step adds a second match.
 */
const PAGE_ONCE =
  /^(app-header|app-nav|user-menu|doc-nav|export-bar|doc-buttons--toolbar)(__|$)|^lp-views$/

describe('one-per-page controls', () => {
  it.each([
    [
      'teacher tour, administrator',
      teacherSteps({
        name: user.name,

        header: {
          forumEnabled: true,
          classroomManager: false,
          showManage: true,
          typeLabel: 'Site administrator',
        },
      }),
    ],
    ['teacher tour, teacher', teacherSteps({ name: user.name, header: header(true) })],
    ['editing-access tour', editingSteps([biology, chemistry])],
  ])('are drawn with twin classes, never the real ones: %s', (_label, steps) => {
    for (const step of steps) {
      const { container, unmount } = render(<div>{step.diagram}</div>)
      const real = [...container.querySelectorAll('*')].flatMap((el) =>
        [...el.classList].filter((c) => PAGE_ONCE.test(c)),
      )
      expect(real, step.heading).toEqual([])
      unmount()
    }
  })
})

describe('button order', () => {
  // The lesson page's action row: Edit at the left, then PDF (filled), Word and Share ▾ at the right.
  it('draws Edit, then PDF, Word and Share on the first step, in the real classes, Edit highlighted', () => {
    const { container } = render(<div>{editingSteps([biology])[0].diagram}</div>)
    const buttons = [...container.querySelectorAll('.tour-export-bar .btn')]
    expect(buttons.map((el) => el.textContent)).toEqual(['Edit', 'PDF', 'Word', 'Share ▾'])
    expect(buttons[0].classList.contains('tour-ctl--hi')).toBe(true)
    expect(buttons[1].classList.contains('btn--primary')).toBe(true)
    // Word carries the class the page's phone rule hides it by.
    expect(buttons[2].classList.contains('doc-buttons__word')).toBe(true)
    expect(buttons[2].closest('.tour-doc-buttons--toolbar')).not.toBeNull()
    expect(container.querySelector('.tour-ctl--btn')).toBeNull()
  })
})

describe('when the steps change under an open tour', () => {
  it('stays on the last step when a refresh drops the Classroom Navigator step mid-replay', () => {
    const { rerender } = render(guideMenu({ ...header(true), classroomManager: true }))
    replay()
    for (let i = 0; i < 6; i++) next()
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 7 of 7')
    rerender(guideMenu(header(true)))
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 6 of 6')
    expect(heading()).toBe('Message someone directly')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(line()).toBe('Welcome to Content Manager, Brian Otieno! · Step 5 of 6')
  })
})

describe('reading the subject-grades for the tour', () => {
  const payloadWith = (find: () => Promise<unknown>) => ({ find }) as unknown as Payload

  it('names the subject-grades in the order given', async () => {
    const docs = [
      { id: 22, grade: 11, subject: { name: 'Chemistry' } },
      { id: 21, grade: 10, subject: { name: 'Biology' } },
    ]
    const payload = payloadWith(async () => ({ docs }))
    expect(await loadEditingTourGrantsOrNone(payload, [21, 22])).toEqual([biology, chemistry])
  })

  it('names none, rather than failing the page, when the read fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const payload = payloadWith(async () => {
      throw new Error('database unavailable')
    })
    await expect(loadEditingTourGrantsOrNone(payload, [21])).resolves.toEqual([])
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})
