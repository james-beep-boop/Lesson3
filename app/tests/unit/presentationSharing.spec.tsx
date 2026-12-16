// @vitest-environment jsdom
/**
 * Issue 654: a presentation is emailed, messaged and discussed like a lesson plan. Each lesson's
 * Presentation menu offers the Share menu's items under the Share menu's conditions, the Share menu
 * emails every presentation as one .zip, and a presentation reference reads "Presentation:" and lands
 * with that lesson's menu open. The assertions on emails are on the REQUEST: a wrong endpoint or
 * format would still open the form and still queue a mail (see emailFormat.spec.tsx).
 */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

import PresentationMenu, {
  PresentationList,
  type PresentationSharing,
  type SlideDeck,
} from '@/app/(frontend)/lessons/[id]/PresentationMenu'
import ShareMenu from '@/app/(frontend)/lessons/[id]/ShareMenu'
import LessonReference from '@/components/LessonReference'
import Modal from '@/components/Modal'
import { referenceData } from '@/components/Discussions/ReferencePicker'
import { presentationHref, presentationReferenceLabel } from '@/lib/lessonReference'

const deck: SlideDeck = { id: 101, lessonNumber: 2, officialVersion: 202, semver: '1.0.2' }
const sent: { url: string; body: unknown }[] = []

beforeEach(() => {
  sent.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? 'null')) })
      return new Response(JSON.stringify({ state: 'queued' }), { status: 202 })
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function openMenu(sharing: PresentationSharing) {
  render(
    <PresentationMenu
      subStrandName="Cells and Tissues"
      planVersionId={7}
      deck={deck}
      sharing={sharing}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Lesson 2 presentation' }))
  return document.querySelector('.share-menu') as HTMLElement
}

async function sendTo(address: string) {
  fireEvent.change(screen.getByLabelText(/Recipient email/i), { target: { value: address } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  })
}

describe('Presentation menu: email, message and discuss', () => {
  it('offers the Share menu items below the downloads, under the Share menu conditions', () => {
    const panel = openMenu({ smtpEnabled: true, mode: 'advanced', canDiscuss: true })
    const menu = within(panel)
    expect(menu.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
      'Download',
      'Email',
      'Discuss',
    ])
    const email = within(menu.getByRole('group', { name: 'Email' }))
    expect(email.getByRole('button', { name: 'Email this presentation as PDF' }).textContent).toBe(
      'PDF',
    )
    expect(email.getByRole('button', { name: 'Email this presentation as PPTX' }).textContent).toBe(
      'PPTX',
    )
    expect(
      within(panel).getByRole('link', { name: 'Start a forum discussion…' }).getAttribute('href'),
    ).toBe('/discuss/new?deckVersion=202')
    expect(
      within(panel).getByRole('link', { name: 'Message a colleague' }).getAttribute('href'),
    ).toBe('/messages?deckVersion=202')
    // The heading names the version; the menu has no footer.
    expect(panel.querySelector('.share-menu__heading-meta')?.textContent).toContain('v1.0.2')
    expect(panel.textContent).not.toContain('Everything here acts')
  })

  it.each([
    ['email is not set up', { smtpEnabled: false, mode: 'advanced' as const }],
    ['Standard tools', { smtpEnabled: true, mode: 'standard' as const }],
  ])('has no Email items when %s, and no forum item while the forum is off', (_, sharing) => {
    const panel = openMenu(sharing)
    expect(within(panel).queryByRole('group', { name: 'Email' })).toBeNull()
    const discuss = within(panel).getByRole('group', { name: 'Discuss' })
    expect(
      within(discuss)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Message a colleague'])
  })

  it.each([
    ['Email this presentation as PDF', 'pdf', 'PDF'],
    ['Email this presentation as PPTX', 'pptx', 'PowerPoint'],
  ])('%s sends that presentation version in that format', async (item, as, label) => {
    openMenu({ smtpEnabled: true, mode: 'advanced' })
    fireEvent.click(screen.getByRole('button', { name: item }))
    expect(screen.getByRole('dialog').textContent).toContain('10 MB or more')
    await sendTo('colleague@example.com')
    expect(sent).toEqual([
      {
        url: `/api/decks/101/email?planVersion=7&deckVersion=202&as=${as}`,
        body: { to: 'colleague@example.com' },
      },
    ])
    // The menu has no status line of its own, so the form says it is sending.
    expect(screen.getByRole('status').textContent).toBe(
      `Sending ${label} to colleague@example.com…`,
    )
  })

  it('makes its files with the plan version an emailed link names, not the one on screen', async () => {
    // The Official version (7) is on screen; the email was made with retained version 11.
    render(
      <PresentationMenu
        subStrandName="Cells and Tissues"
        planVersionId={7}
        deck={{ ...deck, planVersionId: 11 }}
        sharing={{ smtpEnabled: true, mode: 'advanced' }}
        initiallyOpen
      />,
    )
    const fetch = vi.mocked(globalThis.fetch)
    for (const [label, format] of [
      ['Download this presentation as PDF', 'pdf'],
      ['Download this presentation as PPTX', 'pptx'],
    ]) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: label }))
      })
      expect(fetch).toHaveBeenLastCalledWith(
        `/api/decks/101/download?planVersion=11&deckVersion=202&as=${format}`,
        { credentials: 'same-origin' },
      )
    }
    fireEvent.click(screen.getByRole('button', { name: 'Email this presentation as PDF' }))
    await sendTo('colleague@example.com')
    expect(sent.at(-1)!.url).toBe('/api/decks/101/email?planVersion=11&deckVersion=202&as=pdf')
  })

  it('emailed links name the plan version the file was made with; references do not', () => {
    expect(presentationHref(5, 2, 202, 11)).toBe(
      '/lessons/5?presentation=202&planVersion=11#lesson-2',
    )
    expect(presentationHref(5, 2, 202)).toBe('/lessons/5?presentation=202#lesson-2')
  })

  it('opens on arrival when a presentation reference asked for it, and only that lesson’s', () => {
    render(
      <PresentationList
        subStrandName="Cells and Tissues"
        planVersionId={7}
        decks={[deck, { id: 103, lessonNumber: 4, officialVersion: 204, semver: '2.0.0' }]}
        openDeckId={103}
        canEdit
      />,
    )
    expect(
      screen.getByRole('button', { name: 'Lesson 4 presentation' }).getAttribute('aria-expanded'),
    ).toBe('true')
    expect(
      screen.getByRole('button', { name: 'Lesson 2 presentation' }).getAttribute('aria-expanded'),
    ).toBe('false')
    expect(document.querySelectorAll('.share-menu')).toHaveLength(1)
  })

  it('stays open under a dialog that opens over it on arrival, as the Welcome tour does', () => {
    function WithTour() {
      const [tour, setTour] = React.useState(true)
      return (
        <>
          <PresentationMenu
            subStrandName="Cells and Tissues"
            planVersionId={7}
            deck={deck}
            initiallyOpen
          />
          {tour && (
            <Modal title="Welcome" onClose={() => setTour(false)}>
              <button onClick={() => setTour(false)} aria-label="Dismiss">
                ×
              </button>
              <button>Next</button>
            </Modal>
          )}
        </>
      )
    }
    render(<WithTour />)
    const button = screen.getByRole('button', { name: 'Lesson 2 presentation' })
    const isOpen = () => button.getAttribute('aria-expanded') === 'true'
    // The dialog took focus on opening; moving within it, Escape and its × are the reader's dealings
    // with the dialog, not with the menu.
    const dismiss = screen.getByRole('button', { name: 'Dismiss' })
    expect(document.activeElement).toBe(dismiss)
    fireEvent.focusIn(screen.getByRole('button', { name: 'Next' }))
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Next' }))
    expect(isOpen()).toBe(true)
    fireEvent.keyDown(dismiss, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(isOpen()).toBe(true)
    // Leaving the menu itself still closes it.
    fireEvent.mouseDown(document.body)
    expect(isOpen()).toBe(false)
  })

  it('stays open when the dialog over it is closed with its × or backdrop', () => {
    for (const close of ['×', 'backdrop'] as const) {
      function WithTour() {
        const [tour, setTour] = React.useState(true)
        return (
          <>
            <PresentationMenu
              subStrandName="Cells and Tissues"
              planVersionId={7}
              deck={deck}
              initiallyOpen
            />
            {tour && (
              <Modal title="Welcome" onClose={() => setTour(false)}>
                <button onClick={() => setTour(false)} aria-label="Dismiss">
                  ×
                </button>
              </Modal>
            )}
          </>
        )
      }
      render(<WithTour />)
      const target =
        close === '×'
          ? screen.getByRole('button', { name: 'Dismiss' })
          : (document.querySelector('.modal-backdrop') as HTMLElement)
      fireEvent.mouseDown(target)
      fireEvent.click(target)
      expect(screen.queryByRole('dialog'), close).toBeNull()
      expect(
        screen.getByRole('button', { name: 'Lesson 2 presentation' }).getAttribute('aria-expanded'),
        close,
      ).toBe('true')
      cleanup()
    }
  })
})

describe('Share menu: Email all presentations', () => {
  const open = (hasPresentations: boolean) => {
    render(
      <ShareMenu
        subStrandName="Cells and Tissues"
        planId={1}
        versionId={2}
        mode="advanced"
        smtpEnabled
        hasPresentations={hasPresentations}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
  }

  it('only offers to email presentations when the plan has them', () => {
    open(false)
    const email = within(screen.getByRole('group', { name: 'Email' }))
    expect(email.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(
      ['Email all documents as PDF', 'Email all documents as Word'],
    )
  })

  it.each([
    ['Email all presentations as PDF', 'pdf', 'PDF'],
    ['Email all presentations as PPTX', 'pptx', 'PowerPoint'],
  ])('%s sends every presentation of this version as one ZIP', async (name, as, format) => {
    open(true)
    const email = within(screen.getByRole('group', { name: 'Email' }))
    fireEvent.click(email.getByRole('button', { name }))
    expect(screen.getByRole('dialog').textContent).toContain(`a .zip of ${format} files`)
    await sendTo('colleague@example.com')
    expect(sent.map(({ url }) => url)).toEqual([`/api/lesson-plan-presentations/2/email?as=${as}`])
    expect(screen.getByRole('status').textContent).toBe(
      `Sending the presentations (${format}) to colleague@example.com…`,
    )
  })

  it.each([
    ['Email all documents as PDF', 'pdf'],
    ['Email all documents as Word', 'docx'],
  ])('%s emails the lesson plan documents in that format', async (name, as) => {
    open(true)
    fireEvent.click(screen.getByRole('button', { name }))
    await sendTo('colleague@example.com')
    expect(sent.map(({ url }) => url)).toEqual([`/api/lesson-bundle-versions/2/email?as=${as}`])
  })
})

describe('presentation references', () => {
  it('label the plan, the lesson and the version, and land on the lesson row', () => {
    expect(
      presentationReferenceLabel({
        planName: 'Chemicals of Life',
        lessonNumber: 1,
        semver: '1.0.2',
      }),
    ).toBe('Chemicals of Life · Lesson 1 presentation (1.0.2)')
    expect(presentationHref(5, 3, 44)).toBe('/lessons/5?presentation=44#lesson-3')
  })

  it('read “Presentation:”, link to the lesson page and offer no Compare changes', () => {
    render(
      <LessonReference
        reference={{
          label: 'Cells · Lesson 3 presentation (1.0.2)',
          lessonHref: '/lessons/5?presentation=44#lesson-3',
          compareHref: null,
          presentation: true,
        }}
      />,
    )
    const reference = document.querySelector('.lesson-reference') as HTMLElement
    expect(reference.textContent).toMatch(
      /^Presentation: Cells · Lesson 3 presentation \(1\.0\.2\)/,
    )
    expect(
      within(reference)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/lessons/5?presentation=44#lesson-3'])
  })

  it('open the menu when a link changes only what the lesson row is opened on', () => {
    // Following a reference link that changes only the query keeps the page's client state: the
    // same lesson row is rendered again with new props, not mounted afresh.
    // The reader closed the menu a link opened, then follows another link to the same lesson.
    const button = () => screen.getByRole('button', { name: 'Lesson 2 presentation' })
    for (const [planVersionId, next] of [
      [8, deck], // another version of the lesson plan
      [7, { ...deck, officialVersion: 203 }], // another version of the presentation
      [7, { ...deck, planVersionId: 11 }], // an emailed link: the version its file was made with
    ] as const) {
      const { rerender, unmount } = render(
        <PresentationList
          subStrandName="Cells and Tissues"
          planVersionId={7}
          decks={[deck]}
          openDeckId={101}
          canEdit
        />,
      )
      fireEvent.click(button())
      expect(button().getAttribute('aria-expanded')).toBe('false')
      rerender(
        <PresentationList
          subStrandName="Cells and Tissues"
          planVersionId={planVersionId}
          decks={[next]}
          openDeckId={101}
          canEdit
        />,
      )
      expect(button().getAttribute('aria-expanded')).toBe('true')
      unmount()
    }
  })

  it('post one reference field: the lesson version or the presentation version', () => {
    expect(referenceData(null)).toEqual({})
    expect(referenceData({ versionId: 9, label: 'x' })).toEqual({ refVersion: 9 })
    expect(referenceData({ versionId: 9, label: 'x', presentation: true })).toEqual({
      refDeckVersion: 9,
    })
  })
})
