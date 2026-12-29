// @vitest-environment jsdom
/**
 * Presentations on the lesson plan page and in the catalogue (issue 652): each lesson row's
 * Presentation ▾ menu, the Share menu without presentation rows, and the catalogue's
 * "· N presentations". The browser half (layout, phone width, the real summary toggle) is
 * tests/e2e/presentationMenu.e2e.spec.ts.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}))

import PresentationMenu, {
  PresentationButtonSpace,
  PresentationList,
  type SlideDeck,
} from '@/app/(frontend)/lessons/[id]/PresentationMenu'
import ShareMenu from '@/app/(frontend)/lessons/[id]/ShareMenu'
import DisclosureLinks from '@/app/(frontend)/lessons/[id]/DisclosureLinks'
import LibraryBrowser from '@/app/(frontend)/LibraryBrowser'
import type { LessonRow } from '@/lib/substrand'
import { presentationsShown } from '@/lib/derivedLessonEffects'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

const deck: SlideDeck = { id: 101, lessonNumber: 2, officialVersion: 202, semver: '1.0.2' }

/** A lesson row with its menu beside the summary, as the lesson page renders it. */
function renderRow(props: { deck?: SlideDeck; canEdit?: boolean } = {}) {
  render(
    <div className="doc-disclosure-row">
      <PresentationMenu
        subStrandName="Cells and Tissues"
        planVersionId={7}
        deck={props.deck ?? deck}
        canEdit={props.canEdit}
      />
      <details className="doc-disclosure">
        <summary className="doc-disclosure__title">
          <span className="presentation-list__title">Lesson 2: Tissues</span>
          <PresentationButtonSpace />
        </summary>
        <div>
          Lesson body <a href="https://ares.example/resource">A resource link</a>
        </div>
      </details>
    </div>,
  )
  return document.querySelector('details') as HTMLDetailsElement
}

const openMenu = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Lesson 2 presentation' }))
  return document.querySelector('.share-menu') as HTMLElement
}
/** Each link's accessible name (its aria-label where it has one) and href. */
const items = (panel: HTMLElement) =>
  [...panel.querySelectorAll('a, button')].map(
    (item) => item.getAttribute('aria-label') ?? item.textContent,
  )
/** The group labels (DOWNLOAD, DISCUSS) in the order they appear. */
const groupLabels = (panel: HTMLElement) =>
  [...panel.querySelectorAll('.share-menu__group-label')].map((label) => label.textContent)

function stubBrowserSave() {
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:deck')
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() }),
  )
  const filenames: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    filenames.push(this.download)
  })
  return { createObjectURL, filenames }
}

describe('Presentation menu on a lesson row', () => {
  it('gives a teacher without editing access the downloads and no Edit presentation', () => {
    renderRow()
    const panel = openMenu()
    expect(items(panel)).toEqual([
      'Download this presentation as PDF',
      'Download this presentation as PPTX',
      'Download teacher aids (.zip)',
      'Message a colleague',
    ])
    expect(
      within(panel).getByRole('link', { name: 'Message a colleague' }).getAttribute('href'),
    ).toBe('/messages?deckVersion=202')
    expect(panel.textContent).not.toContain('This presentation was made for')
    expect(panel.textContent).not.toContain('Everything here acts')
    expect(groupLabels(panel)).toEqual(['DOWNLOAD', 'DISCUSS'])
  })

  it('stars a presentation version and keeps the favorite’s own downloads beside Official', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('%PDF'))
      .mockResolvedValueOnce(new Response('PK'))
      .mockResolvedValueOnce(Response.json({ doc: { id: 12 } }, { status: 201 }))
    vi.stubGlobal('fetch', fetch)
    stubBrowserSave()
    const officialHref = '/lessons/1?version=7&presentation=202#lesson-2'
    renderRow({
      canEdit: true,
      deck: {
        ...deck,
        canFavorite: true,
        favorite: { id: 201, favoriteId: 11, semver: '1.0.1', round: 1 },
        official: { id: 202, semver: '1.0.2', round: 1 },
        officialHref,
      },
    })
    const menu = within(openMenu())
    expect(menu.getByText('Your favourite: version 1.0.1')).toBeTruthy()
    expect(
      menu.getByText('A newer Official version (1.0.2) has come out since your favourite (1.0.1).'),
    ).toBeTruthy()
    expect(menu.getByRole('link', { name: 'Open the Official version' }).getAttribute('href')).toBe(
      officialHref,
    )
    expect(menu.getByRole('button', { name: 'Download this presentation as PDF' })).toBeTruthy()
    expect(
      menu.getByRole('button', { name: 'Remove from favourites' }).getAttribute('aria-pressed'),
    ).toBe('true')
    for (const [label, as] of [
      ['PDF', 'pdf'],
      ['PowerPoint', 'pptx'],
    ]) {
      await act(async () =>
        fireEvent.click(menu.getByRole('button', { name: `Download your favourite as ${label}` })),
      )
      expect(fetch).toHaveBeenLastCalledWith(
        `/api/decks/101/download?deckVersion=201&planVersion=7&as=${as}`,
        { credentials: 'same-origin' },
      )
    }
    await act(async () => fireEvent.click(menu.getByRole('button', { name: 'Add to favourites' })))
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/favorites?depth=0',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ deckVersion: 202 }),
      }),
    )
  })

  it('shows a follower’s star beside the inline Official downloads', () => {
    render(
      <PresentationMenu
        subStrandName="Cells and Tissues"
        planVersionId={7}
        deck={{
          ...deck,
          canFavorite: true,
          favorite: { id: 202, favoriteId: 12, semver: '1.0.2' },
        }}
        inline
      />,
    )
    expect(screen.getByRole('button', { name: 'Remove from favourites' })).toBeTruthy()
    expect(screen.queryByText(/Your favourite: version/)).toBeNull()
  })

  it('heads the menu with the sub-strand name, the lesson and the version', () => {
    renderRow()
    const panel = openMenu()
    expect(panel.firstElementChild?.className).toBe('share-menu__heading')
    expect(panel.querySelector('.share-menu__heading-title')?.textContent).toBe('Cells and Tissues')
    const meta = panel.querySelector('.share-menu__heading-meta')!
    expect([...meta.querySelectorAll('span')].map((span) => span.textContent)).toEqual([
      'Lesson 2',
      'v1.0.2',
    ])
    expect(panel.querySelector('.share-menu__heading')?.textContent).not.toMatch(/presentation/i)
  })

  it('leaves the version off the heading when there is none', () => {
    renderRow({ deck: { ...deck, semver: null } })
    const meta = openMenu().querySelector('.share-menu__heading-meta')!
    expect([...meta.querySelectorAll('span')].map((span) => span.textContent)).toEqual(['Lesson 2'])
  })

  it('names each download by its full meaning, and shows the item as its short name', () => {
    renderRow()
    const panel = openMenu()
    const pdf = within(panel).getByRole('button', { name: 'Download this presentation as PDF' })
    expect(pdf.textContent).toBe('PDF')
    expect(
      within(panel).getByRole('button', { name: 'Download this presentation as PPTX' }).textContent,
    ).toBe('PPTX')
    expect(
      within(panel).getByRole('button', { name: 'Download teacher aids (.zip)' }).textContent,
    ).toBe('.zip')
  })

  it('keeps the favorite star and the favorite’s downloads out of the DOWNLOAD group', () => {
    renderRow({
      deck: {
        ...deck,
        canFavorite: true,
        favorite: { id: 201, favoriteId: 11, semver: '1.0.1', round: 1 },
      },
    })
    const panel = openMenu()
    const download = panel.querySelector('[role="group"][aria-label="Download"]')!
    expect([...download.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'PDF',
      'PPTX',
      '.zip',
    ])
    const star = within(panel).getByRole('button', { name: 'Add to favourites' })
    expect(download.contains(star)).toBe(false)
    expect(download.textContent).not.toContain('Your favourite')
    expect(within(panel).getByText('Your favourite: version 1.0.1')).toBeTruthy()
  })

  it('keeps the made-for note inside the DOWNLOAD group', () => {
    renderRow({ deck: { ...deck, madeForTitle: 'Tissue' } })
    const download = openMenu().querySelector('[role="group"][aria-label="Download"]')!
    expect(download.querySelector('.share-menu__note')?.textContent).toBe(
      'This presentation was made for “Tissue”. The lesson plan has changed since.',
    )
  })

  it('puts Edit presentation in its own group, with no label, and DISCUSS only when it has an item', () => {
    renderRow({ canEdit: true })
    const panel = openMenu()
    const groups = [...panel.querySelectorAll('.share-menu__group')]
    expect(groups[0]!.querySelector('.share-menu__group-label')).toBeNull()
    expect(groups[0]!.textContent).toBe('Edit presentation')
    expect(groupLabels(panel)).toEqual(['DOWNLOAD', 'DISCUSS'])
  })

  it('offers Compare only when the viewer can read two or more versions', () => {
    renderRow({ canEdit: true })
    expect(within(openMenu()).queryByRole('link', { name: 'Compare' })).toBeNull()
    cleanup()
    renderRow({ canEdit: true, deck: { ...deck, canCompare: true } })
    const compare = within(openMenu()).getByRole('link', { name: 'Compare' })
    expect(compare.getAttribute('href')).toBe('/decks/101/compare')
  })

  it('offers Version history, which opens the viewer’s dialog and closes the menu', () => {
    const versions = [
      { id: 202, semver: '1.0.2', createdAt: '2026-12-20T08:00:00.000Z', savedBy: 'Ada Mwangi' },
      { id: 201, semver: '1.0.1', createdAt: '2026-12-10T08:00:00.000Z', savedBy: 'Alan Otieno' },
    ]
    renderRow({ canEdit: true, deck: { ...deck, history: { versions, officialId: 202 } } })
    fireEvent.click(within(openMenu()).getByRole('button', { name: 'Version history' }))

    const dialog = screen.getByRole('dialog', { name: 'Version history' })
    expect(dialog.textContent).toContain('Version 1.0.2 (viewing) · Official')
    expect(within(dialog).getByRole('link', { name: 'Version 1.0.1' }).getAttribute('href')).toBe(
      '/admin/collections/deck-versions/201?planVersion=7',
    )
    expect(screen.queryByRole('button', { name: 'Version history' })).toBeNull()
  })

  it('leaves Version history out when the presentation has no saved version to list', () => {
    renderRow({ canEdit: true, deck: { ...deck, history: { versions: [], officialId: 202 } } })
    expect(within(openMenu()).queryByRole('button', { name: 'Version history' })).toBeNull()
  })

  it('has no DISCUSS label when the group is empty', () => {
    renderRow({ deck: { ...deck, officialVersion: null } })
    const panel = openMenu()
    expect(groupLabels(panel)).toEqual(['DOWNLOAD'])
    expect(items(panel)).toEqual([
      'Download this presentation as PDF',
      'Download this presentation as PPTX',
      'Download teacher aids (.zip)',
    ])
  })

  it('puts Edit presentation first for someone who can edit', () => {
    renderRow({ canEdit: true })
    const panel = openMenu()
    expect(items(panel)).toEqual([
      'Edit presentation',
      'Download this presentation as PDF',
      'Download this presentation as PPTX',
      'Download teacher aids (.zip)',
      'Message a colleague',
    ])
    const edit = within(panel).getByRole('link', { name: 'Edit presentation' })
    expect(edit.className).toBe('btn btn--primary')
    expect(edit.getAttribute('href')).toBe(
      '/admin/collections/deck-versions/202?edit=1&planVersion=7',
    )
    expect(within(panel).getByRole('button', { name: 'Download teacher aids (.zip)' })).toBeTruthy()
  })

  it.each([
    ['Download this presentation as PDF', 'pdf', 'Cells_L2_Slides.pdf', '%PDF'],
    ['Download this presentation as PPTX', 'pptx', 'Cells_L2_Slides.pptx', 'PK'],
    ['Download teacher aids (.zip)', 'aids', 'Cells_L2_TeacherAids.zip', 'PK'],
  ])(
    '%s fetches once, shows progress, and saves the server-named file',
    async (label, as, filename, bytes) => {
      const response = new Response(bytes, {
        headers: { 'Content-Disposition': `attachment; filename="${filename}"` },
      })
      let finish!: (response: Response) => void
      const fetching = new Promise<Response>((resolve) => {
        finish = resolve
      })
      const fetch = vi.fn(() => fetching)
      vi.stubGlobal('fetch', fetch)
      const { createObjectURL, filenames } = stubBrowserSave()

      renderRow()
      const menu = within(openMenu())
      const button = menu.getByRole('button', { name: label })
      button.focus()
      fireEvent.click(button)

      expect(menu.getByRole('button', { name: 'Preparing…' })).toBe(button)
      expect(button.getAttribute('aria-disabled')).toBe('true')
      expect(document.activeElement).toBe(button)
      fireEvent.click(button)
      expect(fetch.mock.calls).toEqual([
        [
          `/api/decks/101/download?planVersion=7&deckVersion=202&as=${as}`,
          { credentials: 'same-origin' },
        ],
      ])
      expect(createObjectURL).not.toHaveBeenCalled()

      await act(async () => finish(response))
      expect(menu.getByRole('button', { name: label }).hasAttribute('aria-disabled')).toBe(false)
      expect(filenames).toEqual([filename])
      expect(await createObjectURL.mock.calls[0]![0].text()).toBe(bytes)
    },
  )

  it.each([
    [401, 'Download this presentation as PDF', 'PDF', 'Sign in to download presentations.'],
    [
      422,
      'Download this presentation as PPTX',
      'PowerPoint',
      'The presentation could not be built.',
    ],
    [503, 'Download teacher aids (.zip)', 'teacher aids', 'Downloads are busy. Try again.'],
  ])(
    'shows the server message for HTTP %i and saves no file',
    async (status, label, format, message) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(Response.json({ errors: [{ message }] }, { status })),
      )
      const { createObjectURL, filenames } = stubBrowserSave()

      renderRow()
      const menu = within(openMenu())
      const button = menu.getByRole('button', { name: label })
      await act(async () => {
        fireEvent.click(button)
      })

      const alert = menu.getByRole('alert')
      expect(alert.textContent).toBe(`Could not download ${format}. ${message}`)
      expect(alert.className).toBe('inline-error')
      expect(button.nextElementSibling).toBe(alert)
      expect(button.hasAttribute('aria-disabled')).toBe(false)
      expect(createObjectURL).not.toHaveBeenCalled()
      expect(filenames).toEqual([])
    },
  )

  it('keeps other formats’ errors visible when a download starts, fails, or is retried', async () => {
    const pdfError = Response.json(
      { errors: [{ message: 'The presentation could not be built.' }] },
      { status: 422 },
    )
    const powerpointError = Response.json(
      { errors: [{ message: 'Downloads are busy.' }] },
      { status: 503 },
    )
    let finishPowerpoint!: (response: Response) => void
    const powerpoint = new Promise<Response>((resolve) => {
      finishPowerpoint = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(pdfError)
        .mockReturnValueOnce(powerpoint)
        .mockResolvedValueOnce(new Response('%PDF')),
    )
    const { filenames } = stubBrowserSave()
    renderRow()
    const menu = within(openMenu())
    const pdf = menu.getByRole('button', { name: 'Download this presentation as PDF' })
    const alerts = () => menu.getAllByRole('alert').map((alert) => alert.textContent)
    const pdfMessage = 'Could not download PDF. The presentation could not be built.'
    const powerpointMessage = 'Could not download PowerPoint. Downloads are busy.'

    await act(async () => fireEvent.click(pdf))
    fireEvent.click(menu.getByRole('button', { name: 'Download this presentation as PPTX' }))
    expect(alerts()).toEqual([pdfMessage])

    await act(async () => finishPowerpoint(powerpointError))
    expect(alerts()).toEqual([pdfMessage, powerpointMessage])

    await act(async () => fireEvent.click(pdf))
    expect(alerts()).toEqual([powerpointMessage])
    expect(filenames).toEqual(['lesson-2-presentation.pdf'])
  })

  it('clears old errors on close and keeps a pending download busy across reopening', async () => {
    const error = () =>
      Response.json({ errors: [{ message: 'Downloads are busy.' }] }, { status: 503 })
    let finishAids!: (response: Response) => void
    const aids = new Promise<Response>((resolve) => {
      finishAids = resolve
    })
    const fetch = vi.fn().mockResolvedValueOnce(error()).mockReturnValueOnce(aids)
    vi.stubGlobal('fetch', fetch)
    const { createObjectURL } = stubBrowserSave()
    renderRow()
    const menu = within(openMenu())
    await act(async () =>
      fireEvent.click(menu.getByRole('button', { name: 'Download this presentation as PDF' })),
    )
    fireEvent.click(menu.getByRole('button', { name: 'Download teacher aids (.zip)' }))
    expect(menu.getByRole('alert')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })

    const reopened = within(openMenu())
    expect(reopened.queryByRole('alert')).toBeNull()
    const preparing = reopened.getByRole('button', { name: 'Preparing…' })
    expect(preparing.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(preparing)
    expect(fetch).toHaveBeenCalledTimes(2)

    await act(async () => finishAids(error()))
    expect(reopened.queryByRole('alert')).toBeNull()
    expect(preparing.textContent).toBe('.zip')
    expect(preparing.hasAttribute('aria-disabled')).toBe(false)
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('reports an interrupted file and lets the teacher retry', async () => {
    const interrupted = new Response('partial')
    vi.spyOn(interrupted, 'blob').mockRejectedValue(new TypeError('network error'))
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(interrupted).mockResolvedValueOnce(new Response('%PDF')),
    )
    const { createObjectURL, filenames } = stubBrowserSave()
    renderRow()
    const menu = within(openMenu())
    const button = menu.getByRole('button', { name: 'Download this presentation as PDF' })

    await act(async () => {
      fireEvent.click(button)
    })
    expect(menu.getByRole('alert').textContent).toBe(
      'Could not download PDF. The download was interrupted. Try again.',
    )
    expect(createObjectURL).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(button)
    })
    expect(menu.queryByRole('alert')).toBeNull()
    expect(filenames).toEqual(['lesson-2-presentation.pdf'])
  })

  it('shows the older-lesson-title note inside the menu', () => {
    renderRow({ deck: { ...deck, madeForTitle: 'Tissue' } })
    expect(openMenu().textContent).toContain(
      'This presentation was made for “Tissue”. The lesson plan has changed since.',
    )
  })

  it('opens and closes without opening or closing the lesson section', () => {
    const details = renderRow()
    const button = screen.getByRole('button', { name: 'Lesson 2 presentation' })
    // Control: the summary itself still toggles the section.
    fireEvent.click(details.querySelector('summary')!)
    expect(details.open).toBe(true)
    fireEvent.click(details.querySelector('summary')!)
    expect(details.open).toBe(false)

    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(details.open).toBe(false)
    // A click on the menu's own text (its heading) does not toggle it either.
    fireEvent.click(document.querySelector('.share-menu__heading-title')!)
    expect(details.open).toBe(false)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(details.open).toBe(false)
  })

  it('keeps the button and links out of the summary, which holds only a hidden copy of the button', () => {
    const details = renderRow()
    const summary = details.querySelector('summary')!
    expect(summary.querySelector('button, a')).toBeNull()
    const space = summary.querySelector('.presentation-menu__space')!
    expect(space.getAttribute('aria-hidden')).toBe('true')
    expect(within(summary).queryByRole('button')).toBeNull()
    expect(details.previousElementSibling?.classList.contains('presentation-menu')).toBe(true)
  })

  it('closes when focus moves outside it, from the button or from any item inside', () => {
    const details = renderRow({ canEdit: true })
    details.open = true
    const button = screen.getByRole('button', { name: 'Lesson 2 presentation' })
    const summary = details.querySelector('summary')!
    summary.tabIndex = 0 // jsdom does not make a summary focusable
    const resource = screen.getByRole('link', { name: 'A resource link' })
    const names = [
      'Edit presentation',
      'Download this presentation as PDF',
      'Download this presentation as PPTX',
      'Download teacher aids (.zip)',
    ]
    for (const [from, to] of [
      ...names.map((name) => [name, summary] as const),
      ...names.map((name) => [name, resource] as const),
      [null, summary] as const,
    ]) {
      const panel = openMenu()
      const start = from
        ? within(panel).getByRole(from === 'Edit presentation' ? 'link' : 'button', { name: from })
        : button
      start.focus()
      expect(document.querySelector('.share-menu')).not.toBeNull()
      act(() => to.focus())
      expect(document.querySelector('.share-menu')).toBeNull()
      expect(button.getAttribute('aria-expanded')).toBe('false')
    }
  })

  it('stays open while focus moves between its button and its items', () => {
    renderRow({ canEdit: true })
    const button = screen.getByRole('button', { name: 'Lesson 2 presentation' })
    const panel = openMenu()
    for (const name of [
      'Edit presentation',
      'Download this presentation as PDF',
      'Download this presentation as PPTX',
    ]) {
      within(panel)
        .getByRole(name === 'Edit presentation' ? 'link' : 'button', { name })
        .focus()
      expect(document.querySelector('.share-menu')).toBe(panel)
    }
    button.focus()
    expect(document.querySelector('.share-menu')).toBe(panel)
  })

  it('closes on Escape', () => {
    renderRow()
    openMenu()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.querySelector('.share-menu')).toBeNull()
  })

  it('puts focus back on its button when Escape closes it from any item inside', () => {
    renderRow({ canEdit: true })
    const button = screen.getByRole('button', { name: 'Lesson 2 presentation' })
    for (const name of [
      'Edit presentation',
      'Download this presentation as PDF',
      'Download this presentation as PPTX',
      'Download teacher aids (.zip)',
    ]) {
      const panel = openMenu()
      within(panel)
        .getByRole(name === 'Edit presentation' ? 'link' : 'button', { name })
        .focus()
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(document.querySelector('.share-menu')).toBeNull()
      expect(document.activeElement).toBe(button)
    }
  })

  it('leaves focus alone when Escape closes it while focus is elsewhere', () => {
    render(
      <>
        <input aria-label="Search" />
        <PresentationMenu subStrandName="Cells and Tissues" planVersionId={7} deck={deck} />
      </>,
    )
    openMenu()
    const search = screen.getByRole('textbox', { name: 'Search' })
    search.focus()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(document.querySelector('.share-menu')).toBeNull()
    expect(document.activeElement).toBe(search)
  })
})

describe('Presentation list when the lesson preview could not be made', () => {
  it('gives each presentation its own row with the same menu', () => {
    render(
      <PresentationList
        subStrandName="Cells and Tissues"
        planVersionId={7}
        decks={[deck, { id: 103, lessonNumber: 4, officialVersion: 204, semver: '2.0.0' }]}
        canEdit
      />,
    )
    const rows = [...document.querySelectorAll('.presentation-list > li')]
    expect(rows.map((row) => row.querySelector('.presentation-list__title')?.textContent)).toEqual([
      'Lesson 2',
      'Lesson 4',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Lesson 4 presentation' }))
    const panel = document.querySelector('.share-menu') as HTMLElement
    expect(items(panel)).toEqual([
      'Edit presentation',
      'Download this presentation as PDF',
      'Download this presentation as PPTX',
      'Download teacher aids (.zip)',
      'Message a colleague',
    ])
    expect(
      within(panel).getByRole('link', { name: 'Message a colleague' }).getAttribute('href'),
    ).toBe('/messages?deckVersion=204')
  })

  it("gives each row its lesson's anchor, so a presentation link still lands on its open menu", () => {
    render(
      <PresentationList
        subStrandName="Cells and Tissues"
        planVersionId={7}
        decks={[deck, { id: 103, lessonNumber: 8, officialVersion: 208 }]}
        openDeckId={103}
        canEdit
      />,
    )
    expect(document.getElementById('lesson-2')?.textContent).toContain('Lesson 2')
    const row = document.getElementById('lesson-8')!
    expect(row.querySelector('.presentation-list__title')?.textContent).toBe('Lesson 8')
    expect(
      within(row)
        .getByRole('button', { name: 'Lesson 8 presentation' })
        .getAttribute('aria-expanded'),
    ).toBe('true')
    expect(row.querySelector('.share-menu')).not.toBeNull()
  })

  it('shows inline downloads with their own anchors for a reader whose lesson preview fails', () => {
    render(<PresentationList subStrandName="Cells and Tissues" planVersionId={7} decks={[deck]} />)
    const box = document.getElementById('lesson-2-presentation')!
    expect(box.textContent).toContain('Lesson 2 presentation')
    expect(
      within(box).getByRole('button', { name: 'Download this presentation as PDF' }),
    ).toBeTruthy()
    expect(within(box).getByRole('link', { name: 'Message a colleague about it' })).toBeTruthy()
    expect(document.querySelector('.presentation-menu')).toBeNull()
  })

  it('renders nothing when there are no presentations', () => {
    render(<PresentationList subStrandName="Cells and Tissues" planVersionId={7} decks={[]} />)
    expect(document.querySelector('.presentation-list')).toBeNull()
  })
})

describe('Share menu', () => {
  it('lists the supporting documents and no presentation rows', () => {
    render(
      <ShareMenu
        subStrandName="Cells and Tissues"
        planId={1}
        versionId={7}
        deliverables={['lessonSequence', 'finalExplanation', 'summaryTable']}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
    const panel = document.querySelector('.share-menu') as HTMLElement
    const download = within(panel).getByRole('group', { name: 'Download' })
    expect(
      [...download.querySelectorAll('.share-menu__row > :first-child')].map(
        (label) => label.textContent,
      ),
    ).toEqual(['All documents', 'Final explanation', 'Summary table'])
    expect(
      within(download).getByRole('button', { name: 'Open Final explanation as PDF' }),
    ).toBeTruthy()
    expect(
      within(download).getByRole('button', { name: 'Download Summary table as Word' }),
    ).toBeTruthy()
    expect(panel.textContent).not.toMatch(/presentation/i)
  })

  it('heads the menu like the Presentation menu, with the plan version and no footer', () => {
    render(<ShareMenu planId={1} versionId={7} subStrandName="Cells and Tissues" semver="1.0.0" />)
    fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
    const panel = document.querySelector('.share-menu') as HTMLElement
    expect(panel.firstElementChild?.className).toBe('share-menu__heading')
    expect(panel.querySelector('.share-menu__heading-title')?.textContent).toBe('Cells and Tissues')
    const meta = panel.querySelector('.share-menu__heading-meta')!
    expect([...meta.querySelectorAll('span')].map((span) => span.textContent)).toEqual([
      'Lesson plan',
      'v1.0.0',
    ])
    expect(panel.textContent).not.toContain('Everything here acts')
  })

  it('closes when focus moves outside it, from Share ▾ or from any item inside', () => {
    render(
      <>
        <ShareMenu
          subStrandName="Cells and Tissues"
          planId={1}
          versionId={7}
          deliverables={['lessonSequence', 'finalExplanation', 'summaryTable']}
        />
        <button type="button">Next control</button>
      </>,
    )
    const share = screen.getByRole('button', { name: 'Share ▾' })
    const next = screen.getByRole('button', { name: 'Next control' })
    fireEvent.click(share)
    const count = (document.querySelector('.share-menu') as HTMLElement).querySelectorAll(
      'a, button',
    ).length
    for (let i = -1; i < count; i++) {
      if (!document.querySelector('.share-menu')) fireEvent.click(share)
      const panel = document.querySelector('.share-menu') as HTMLElement
      const start = i < 0 ? share : panel.querySelectorAll<HTMLElement>('a, button')[i]
      start.focus()
      expect(document.querySelector('.share-menu')).toBe(panel)
      act(() => next.focus())
      expect(document.querySelector('.share-menu')).toBeNull()
    }
  })

  it('puts focus back on Share ▾ when Escape closes it from an item inside', () => {
    render(
      <ShareMenu
        subStrandName="Cells and Tissues"
        planId={1}
        versionId={7}
        deliverables={['lessonSequence', 'finalExplanation', 'summaryTable']}
      />,
    )
    const share = screen.getByRole('button', { name: 'Share ▾' })
    const items = () => [
      ...(document.querySelector('.share-menu') as HTMLElement).querySelectorAll<HTMLElement>(
        'a, button',
      ),
    ]
    fireEvent.click(share)
    const count = items().length
    expect(count).toBeGreaterThan(1)
    for (let i = 0; i < count; i++) {
      if (!document.querySelector('.share-menu')) fireEvent.click(share)
      const item = items()[i]
      item.focus()
      expect(document.activeElement).toBe(item)
      fireEvent.keyDown(item, { key: 'Escape' })
      expect(document.querySelector('.share-menu')).toBeNull()
      expect(document.activeElement).toBe(share)
    }
  })
})

describe('catalogue row count', () => {
  const row = (id: number, lessonCount: number, presentationCount?: number): LessonRow => ({
    id,
    subjectName: 'Biology',
    grade: 10,
    substrandId: `1.${id}`,
    substrandName: `Plan ${id}`,
    strandName: 'Science',
    lessonCount,
    presentationCount,
  })

  it('adds the Official presentation count, singular or plural, and nothing when there are none', () => {
    render(
      <LibraryBrowser
        rows={[row(1, 9, 9), row(2, 3, 1), row(3, 1, 0), row(4, 4)]}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '' }}
      />,
    )
    const counts = [...document.querySelectorAll('.substrand-count')].map((el) => el.textContent)
    expect(counts).toEqual([
      '9 lessons · 9 presentations',
      '3 lessons · 1 presentation',
      '1 lesson',
      '4 lessons',
    ])
  })
})

describe('catalogue presentation count', () => {
  // The Official version the row shows: sub-strand 1.1 with lessons 1 and 2.
  const official = {
    meta: { substrand_id: '1.1' },
    lessons: [
      { number: 1, title: 'One' },
      { number: 2, title: 'Two' },
    ],
  }

  it('counts an older presentation without a lesson key only when its lesson is in the version', () => {
    expect(presentationsShown([{ substrandId: '1.1', lessonNumber: 2 }], official)).toBe(1)
    // Lesson 5 is not in the Official version, so the lesson page and the ZIP leave it out too.
    expect(presentationsShown([{ substrandId: '1.1', lessonNumber: 5 }], official)).toBe(0)
    expect(
      presentationsShown(
        [
          { substrandId: '1.1', lessonNumber: 1 },
          { substrandId: '1.1', lessonNumber: 5 },
          { substrandId: '1.1', lessonNumber: null },
          // The same lesson under another sub-strand ID.
          { substrandId: '1.9', lessonNumber: 1 },
        ],
        official,
      ),
    ).toBe(1)
  })

  it('counts nothing for a plan with no presentations', () => {
    expect(presentationsShown(undefined, official)).toBe(0)
    expect(presentationsShown([], official)).toBe(0)
  })
})

describe('arriving from a presentation link', () => {
  /** A lesson page's notice and lesson rows, opened at `hash`. */
  function arrive(hash: string, arrivalTargetId: string | null, presentationLesson?: number) {
    window.history.replaceState(null, '', `/lessons/1?presentation=9${hash}`)
    const scrolled: Element[] = []
    // jsdom has no scrollIntoView: record which element each call scrolls to.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    render(
      <>
        <p id="presentation-notice" role="status">
          The presentation you followed is no longer available on this lesson plan.
        </p>
        {[2, 8].map((n) => (
          <details key={n} id={`lesson-${n}`} className="doc-disclosure" data-lesson={n}>
            <summary>Lesson {n}</summary>
            <div id={`lesson-${n}-presentation`}>Lesson {n} presentation</div>
          </details>
        ))}
        <ul className="presentation-list">
          <li id="lesson-5">Lesson 5</li>
        </ul>
        <DisclosureLinks
          arrivalTargetId={arrivalTargetId}
          presentationLesson={presentationLesson}
          versionId={null}
        />
      </>,
    )
    delete (Element.prototype as Partial<Element>).scrollIntoView
    return scrolled.map((el) => el.id)
  }

  it('lands on the notice, not on the lesson row, when the menu cannot open', () => {
    for (const hash of ['#lesson-8', '#lesson-2', '#lesson-5', '#lesson-99', '']) {
      expect(arrive(hash, 'presentation-notice')).toEqual(['presentation-notice'])
      cleanup()
    }
  })

  it('still opens the lesson the link names', () => {
    arrive('#lesson-8', 'presentation-notice')
    expect((document.getElementById('lesson-8') as HTMLDetailsElement).open).toBe(true)
    expect((document.getElementById('lesson-2') as HTMLDetailsElement).open).toBe(false)
  })

  it.each(['', '#lesson-2'])('opens the referenced lesson and scrolls to its box (%s)', (hash) => {
    expect(arrive(hash, 'lesson-8-presentation', 8)).toEqual(['lesson-8-presentation'])
    expect((document.getElementById('lesson-8') as HTMLDetailsElement).open).toBe(true)
    expect((document.getElementById('lesson-2') as HTMLDetailsElement).open).toBe(false)
  })

  it('lands on the lesson row as before when there is no notice', () => {
    expect(arrive('#lesson-8', null)).toEqual(['lesson-8'])
    expect((document.getElementById('lesson-8') as HTMLDetailsElement).open).toBe(true)
  })
})
