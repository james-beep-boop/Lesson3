// @vitest-environment jsdom
/**
 * Presentations on the lesson plan page and in the catalogue (issue 652): each lesson row's
 * Presentation ▾ menu, the Share menu without presentation rows, and the catalogue's
 * "· N presentations". The browser half (layout, phone width, the real summary toggle) is
 * tests/e2e/presentationMenu.e2e.spec.ts.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}))

import PresentationMenu, { type SlideDeck } from '@/app/(frontend)/lessons/[id]/PresentationMenu'
import ShareMenu from '@/app/(frontend)/lessons/[id]/ShareMenu'
import LibraryBrowser from '@/app/(frontend)/LibraryBrowser'
import type { LessonRow } from '@/lib/substrand'

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

const deck: SlideDeck = { id: 101, lessonNumber: 2, officialVersion: 202, semver: '1.0.2' }

/** The menu inside a lesson's summary, as the lesson page renders it. */
function renderRow(props: { deck?: SlideDeck; canEdit?: boolean } = {}) {
  render(
    <details className="doc-disclosure">
      <summary className="doc-disclosure__title">
        Lesson 2: Tissues
        <PresentationMenu planVersionId={7} deck={props.deck ?? deck} canEdit={props.canEdit} />
      </summary>
      <div>Lesson body</div>
    </details>,
  )
  return document.querySelector('details') as HTMLDetailsElement
}

const openMenu = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Lesson 2 presentation' }))
  return document.querySelector('.share-menu') as HTMLElement
}
const items = (panel: HTMLElement) =>
  within(panel)
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')])

describe('Presentation menu on a lesson row', () => {
  it('gives a teacher without editing access the downloads and no Edit presentation', () => {
    renderRow()
    const panel = openMenu()
    const download = '/api/decks/101/download?planVersion=7&deckVersion=202'
    expect(items(panel)).toEqual([
      ['Download — PDF', `${download}&as=pdf`],
      ['Download — PowerPoint', `${download}&as=pptx`],
    ])
    expect(panel.textContent).toContain(
      'Everything here acts on the Lesson 2 presentation (1.0.2).',
    )
    expect(panel.textContent).not.toContain('This presentation was made for')
  })

  it('puts Edit presentation first for someone who can edit, and adds aids only when they exist', () => {
    renderRow({ deck: { ...deck, hasAids: true }, canEdit: true })
    const panel = openMenu()
    expect(items(panel).map(([text]) => text)).toEqual([
      'Edit presentation',
      'Download — PDF',
      'Download — PowerPoint',
      'Download teacher aids (.zip)',
    ])
    expect(
      within(panel).getByRole('link', { name: 'Edit presentation' }).getAttribute('href'),
    ).toBe('/admin/collections/deck-versions/202?edit=1&planVersion=7')
    expect(
      within(panel)
        .getByRole('link', { name: 'Download teacher aids (.zip)' })
        .getAttribute('href'),
    ).toBe('/api/decks/101/download?planVersion=7&deckVersion=202&as=aids')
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
    // A click on the menu's own text (the footer) does not toggle it either.
    fireEvent.click(document.querySelector('.share-menu__note')!)
    expect(details.open).toBe(false)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(details.open).toBe(false)
  })

  it('closes on Escape', () => {
    renderRow()
    openMenu()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.querySelector('.share-menu')).toBeNull()
  })
})

describe('Share menu', () => {
  it('lists the supporting documents and no presentation rows', () => {
    render(
      <ShareMenu
        planId={1}
        versionId={7}
        deliverables={['lessonSequence', 'finalExplanation', 'summaryTable']}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
    const panel = document.querySelector('.share-menu') as HTMLElement
    expect(panel.textContent).toContain('Download one document')
    expect(panel.textContent).not.toMatch(/presentation/i)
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
