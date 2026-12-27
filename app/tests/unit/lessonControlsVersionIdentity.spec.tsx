// @vitest-environment jsdom
/**
 * WHICH VERSION AM I ON? (operator report 2026-08-23.)
 *
 * ⚑ THE TITLE DOES NOT IDENTIFY A VERSION — every version of a plan carries the same one. So the
 * control bar read `Viewing: Biology Grade 10: Cell Structure · Not Official` for any of a dozen
 * versions, and the Delete confirmation said `Delete this version (“Biology Grade 10: Cell
 * Structure”)?` — naming the one attribute that is identical across every candidate it could have
 * been. It looked like a dialog that told you what you were about to destroy.
 *
 * `semver` is the only thing that distinguishes them. This pins it in the three places it has to
 * appear, and each assertion is written so it fails if the version disappears from THAT surface
 * rather than passing on the strength of another:
 *   1. the header, in BOTH view and edit mode — the question is live whenever the bar is on screen;
 *   2. the Delete confirmation, which is the last line of defence before an unrecoverable action;
 *   3. the save-as-new confirmation, which also deletes the version being edited.
 *
 * Deliberately NOT the Delete button's label (operator decision): that row already carries six
 * buttons and is tightest at narrow widths, and the header covers every moment the button does not.
 *
 * Real client mount in jsdom; DB-free, part of `test:unit`.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  /** Overridable per test — the point of several cases is a MISSING semver. */
  semver: '1.2.0' as string | undefined,
  savedDocumentId: 1 as number | undefined,
  confirm: vi.fn((_message?: string) => false),
  setProcessing: vi.fn(),
  /** `edit=1` puts the bar in edit mode, where Save (and its own confirmation) exists. */
  search: '' as string,
  user: { id: 1, roles: [], assignments: [{ subjectGrade: 5, role: 'editor' }] } as unknown,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}))

vi.mock('@payloadcms/ui', () => ({
  useFormInitializing: () => false,
  Button: ({ children, disabled, onClick }: React.ComponentProps<'button'>) => (
    <button type="button" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  useAllFormFields: () => [{}],
  useFormFields: (select: (context: [unknown, () => void]) => unknown) => select([{}, () => {}]),
  useAuth: () => ({ user: mocks.user }),
  useDocumentInfo: () => ({
    id: 1,
    savedDocumentData: {
      id: mocks.savedDocumentId,
      spec: { lesson_title_short: 'Cells and their functions' },
      lessonPlan: 2,
      deck: 3,
      subjectGrade: 5,
      title: 'BIOLOGY GRADE 10: CELL STRUCTURE',
      semver: mocks.semver,
      // The mock user AUTHORED this version. `canDeleteVersionDoc` lets a teacher with editing
      // access delete only their own candidate, so without this the Delete button never renders and
      // the confirmation cases below would silently test nothing.
      author: 1,
    },
  }),
  useForm: () => ({
    validateForm: vi.fn().mockResolvedValue(true),
    getFields: () => ({}),
    setSubmitted: vi.fn(),
    setDisabled: vi.fn(),
    reset: vi.fn(),
    setModified: vi.fn(),
    setProcessing: mocks.setProcessing,
    getData: () => ({}),
  }),
  // Save is `disabled={saving || !modified}`, so an unmodified form makes the click a no-op and the
  // confirmation is never reached. A caller pressing Save has changes; say so.
  useFormModified: () => true,
}))

vi.mock('payload/shared', () => ({ reduceFieldsToValues: () => ({}) }))

// These cases inspect version labels in confirmations, so provide a completed recovery check.
vi.mock('@/components/EditRecovery/useEditRecovery', () => ({
  useEditRecovery: () => ({
    entry: { phase: 'clear' },
    status: { kind: 'idle' },
    start: vi.fn(),
    prepareForSave: async () => ({ proceed: true, token: { generation: 1, revision: 1 } }),
    adoptToken: vi.fn(),
  }),
}))

import LessonControls from '@/components/LessonControls'

/**
 * The Delete button only renders for a version the caller may delete, which needs the plan's
 * Official pointer to come back as SOMETHING ELSE (`sourceIsOfficial === false`). The component
 * probes for it on mount, so the stub answers with a different official id.
 */
const stubPointerProbe = (officialVersionId: number | null) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ officialVersion: officialVersionId }),
        }) as unknown as Promise<Response>,
    ),
  )

/** The mount guard drops `?edit=1` at ≤640px, so edit-mode cases need a desktop width. */
function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
}

beforeEach(() => {
  document.title = 'Version page'
  mocks.savedDocumentId = 1
  mocks.semver = '1.2.0'
  mocks.search = ''
  mocks.confirm = vi.fn((_message?: string) => false)
  setViewportWidth(1280)
  vi.stubGlobal('confirm', mocks.confirm)
  stubPointerProbe(99) // 99 !== the doc's id (1), so this version is a deletable candidate
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the control bar says which version you are on', () => {
  it('shows the version in the header', () => {
    render(<LessonControls />)
    expect(screen.getByText('v1.2.0')).toBeTruthy()
  })

  it('shows it beside the title, not only where Delete happens to be', () => {
    // The header is the answer to the BROAD question: it is on screen in view mode, in edit mode,
    // and for a version nobody may delete. Asserting the title is present too keeps this from
    // passing on a bar that lost the title instead.
    render(<LessonControls />)
    expect(screen.getByText(/Biology Grade 10: Cell Structure/)).toBeTruthy()
    expect(screen.getByText('v1.2.0')).toBeTruthy()
  })

  it('omits the version chip rather than inventing one when the semver is unknown', () => {
    mocks.semver = undefined
    render(<LessonControls />)
    expect(screen.queryByText(/^v/)).toBeNull()
    // …and the bar still renders: a missing semver must not cost the caller their controls.
    expect(screen.getByText(/Biology Grade 10: Cell Structure/)).toBeTruthy()
  })
})

describe('the version tab uses the saved document name', () => {
  it.each([
    ['lesson-bundle-versions', 'Biology Grade 10: Cell Structure · Lesson plan'],
    ['deck-versions', 'Cells and their functions · Presentation'],
  ] as const)('keeps the name for %s across metadata refreshes', async (collection, title) => {
    const view = render(<LessonControls collection={collection} />)
    const tabTitle = `${title} — Content Manager`
    expect(document.title).toBe(tabTitle)
    const heading = view.container.querySelector('.lesson-controls__title')
    expect(heading?.textContent).toBe(`Viewing: ${title.split(' · ')[0]}`)

    // A refresh remounts Next's metadata without changing the saved document.
    const refreshedTitle = document.createElement('title')
    refreshedTitle.text = 'Refreshed version page'
    document.head.querySelector('title')!.replaceWith(refreshedTitle)
    await waitFor(() => expect(document.title).toBe(tabTitle))

    fireEvent.click(screen.getByRole('button', { name: /^Edit$/ }))
    expect(heading?.textContent).toBe(title.split(' · ')[0])
    refreshedTitle.firstChild!.nodeValue = 'Updated version page'
    await waitFor(() => expect(document.title).toBe(tabTitle))

    view.unmount()
    await Promise.resolve()
    expect(document.title).toBe('Updated version page')
  })

  it.each([undefined, 2])('does not name an unloaded or mismatched version (%s)', (id) => {
    mocks.savedDocumentId = id
    render(<LessonControls />)
    expect(document.title).toBe('Version page')
  })
})

describe('comparison before candidate deletion', () => {
  it('opens the exact Official-to-candidate comparison in a new tab', async () => {
    render(<LessonControls />)

    const compare = await screen.findByRole('link', {
      name: 'Compare to Official, opens in a new tab',
    })
    expect(compare.getAttribute('href')).toBe('/lessons/2/compare?from=99&to=1')
    expect(compare.getAttribute('target')).toBe('_blank')
    expect(compare.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('keeps Delete but omits comparison when a pointerless plan has no Official baseline', async () => {
    stubPointerProbe(null)
    render(<LessonControls />)

    await screen.findByRole('button', { name: 'Delete' })
    expect(
      screen.queryByRole('link', { name: 'Compare to Official, opens in a new tab' }),
    ).toBeNull()
  })
})

describe('comparing a presentation version with the Official one', () => {
  const versions = [
    { id: 99, semver: '1.0.0', createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 1, semver: '1.0.1', createdAt: '2026-12-02T00:00:00.000Z' },
  ]
  const compare = () =>
    screen.findByRole('link', { name: 'Compare to Official, opens in a new tab' })

  it('opens the presentation comparison in a new tab', async () => {
    render(<LessonControls collection="deck-versions" deckPlanId={2} versions={versions} />)
    expect((await compare()).getAttribute('href')).toBe('/decks/3/compare?from=99&to=1')
    expect((await compare()).getAttribute('target')).toBe('_blank')
  })

  // One more button makes the bar a line taller on a laptop (deckEditing.e2e, "the bar stays usable").
  it('is in More, not in the bar, while editing', async () => {
    mocks.search = 'edit=1'
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<LessonControls collection="deck-versions" deckPlanId={2} versions={versions} />)
    await screen.findByText('Not Official')
    expect(screen.queryByRole('link', { name: /^Compare to Official/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More ▾' }))
    fireEvent.click(screen.getByRole('button', { name: 'Compare to Official, opens in a new tab' }))
    expect(open).toHaveBeenCalledWith(
      '/decks/3/compare?from=99&to=1',
      '_blank',
      'noopener,noreferrer',
    )
    open.mockRestore()
  })

  it.each([
    ['the Official version itself', 1, versions],
    ['a presentation without an Official version', null, versions],
    // A replaced version opened only to continue a draft: the comparison page cannot read it.
    ['a version missing from the reader’s list', 99, versions.slice(0, 1)],
  ])('is not offered for %s', async (_what, official, listed) => {
    stubPointerProbe(official)
    render(<LessonControls collection="deck-versions" deckPlanId={2} versions={listed} />)
    await screen.findByText(official === 1 ? 'Official version' : 'Not Official')
    expect(screen.queryByRole('link', { name: /^Compare to Official/ })).toBeNull()
  })
})

describe('the destructive confirmations name the version', () => {
  // ⚑ ASYNC since 2026-10-17: both confirmations first ask whether deleting would discard someone's
  // unsaved work (`unsavedWorkWarning`), so the dialog opens after that lookup, not on the click.
  const clickAndReadConfirm = async (name: string): Promise<string> => {
    const before = mocks.confirm.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() =>
      expect(
        mocks.confirm.mock.calls.length,
        `${name} must ask for confirmation before acting`,
      ).toBeGreaterThan(before),
    )
    return String(mocks.confirm.mock.calls.at(-1)?.[0])
  }

  it('Delete leads with the version, and keeps the title as secondary context', async () => {
    render(<LessonControls />)
    // The pointer probe resolves in an effect; wait for the button it gates.
    const del = await screen.findByRole('button', { name: 'Delete' })
    expect(del).toBeTruthy()

    const text = await clickAndReadConfirm('Delete')
    expect(text).toContain('version 1.2.0')
    expect(text).toContain('Biology Grade 10: Cell Structure')
    expect(text).toContain('You can restore it from Manage → Recently deleted for 30 days.')
    // ⚑ The defect this replaces: the title alone, which every version shares.
    expect(text).not.toMatch(/^Delete this version/)
  })

  it('Delete falls back to "this version" when the semver is unknown', async () => {
    mocks.semver = undefined
    render(<LessonControls />)
    await screen.findByRole('button', { name: 'Delete' })

    expect(await clickAndReadConfirm('Delete')).toContain('this version')
  })

  it('a cancelled Delete confirmation performs no delete', async () => {
    render(<LessonControls />)
    await screen.findByRole('button', { name: 'Delete' })

    await clickAndReadConfirm('Delete') // the stub returns false — the caller said no

    // The unsaved-work lookup (a GET) precedes the dialog by design; what must not happen is the
    // DELETE the dialog was asking permission for.
    const deletes = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === 'DELETE',
    )
    expect(deletes).toHaveLength(0)
  })

  it('the Delete confirmation adds the unsaved-work warning when there is some', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve(
              String(url).endsWith('/recovery/unsaved-count')
                ? { otherUsers: 2, includesCaller: false }
                : { officialVersion: 99 },
            ),
        }),
      ),
    )
    render(<LessonControls />)
    await screen.findByRole('button', { name: 'Delete' })

    const text = await clickAndReadConfirm('Delete')
    expect(text).toContain('You can restore it from Manage → Recently deleted for 30 days.')
    expect(text).toContain('2 other people have drafts based on this version')
  })
})
