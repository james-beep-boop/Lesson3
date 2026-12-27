// @vitest-environment jsdom
/**
 * Issue 770 (review of #795, R5): Manage → Replaced plans and presentations opens a replaced version
 * as a READ-ONLY view. A Site administrator gets no Edit and no Make Official there; preview and
 * downloads stay. The one way to edit a replaced version is the viewer's own draft on it, which an
 * upload replaced while they were editing: Continue editing stays for them.
 */
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecoveryEntry } from '@/components/EditRecovery/useEditRecovery'

const ADMIN = { id: 1, roles: ['siteAdmin'], assignments: [] }
const REPLACED_AT = '2026-12-12T10:00:00.000Z'

const mocks = vi.hoisted(() => ({
  entry: { phase: 'clear' } as RecoveryEntry,
  keepForLater: vi.fn(),
  discardDraft: vi.fn(),
  prepareForSave: vi.fn(),
  validateForm: vi.fn(),
  push: vi.fn(),
  search: 'edit=1',
  reset: vi.fn(),
  data: {} as Record<string, unknown>,
  setProcessing: vi.fn(),
  user: {} as unknown,
  modified: true,
  confirm: vi.fn((_message?: string) => true),
  saved: {} as Record<string, unknown>,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}))
vi.mock('@payloadcms/ui', () => ({
  useFormInitializing: () => false,
  Button: ({ children, disabled, onClick }: React.ComponentProps<'button'>) => (
    <button disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  useAllFormFields: () => [{}],
  useAuth: () => ({ user: mocks.user }),
  useDocumentInfo: () => ({ id: 1, savedDocumentData: mocks.saved }),
  useForm: () => ({
    initializing: false,
    dispatchFields: vi.fn(),
    getData: () => mocks.data,
    validateForm: mocks.validateForm,
    setProcessing: mocks.setProcessing,
    setModified: (value: boolean) => {
      mocks.modified = value
    },
    setDisabled: vi.fn(),
    reset: mocks.reset,
  }),
  useFormModified: () => mocks.modified,
}))
vi.mock('@/components/EditRecovery/useEditRecovery', () => ({
  useEditRecovery: () => {
    const [, refreshEntry] = React.useReducer((count: number) => count + 1, 0)
    return {
      entry: mocks.entry,
      status: { kind: 'idle' },
      start: vi.fn(),
      prepareForSave: mocks.prepareForSave,
      keepForLater: mocks.keepForLater,
      discardDraft: mocks.discardDraft,
      adoptToken: vi.fn(),
      keepOffer: () => {
        mocks.entry = { phase: 'clear' }
        refreshEntry()
      },
    }
  },
}))
vi.mock('@/components/EditRecovery/Indicator', () => ({ EditRecoveryIndicator: () => null }))
vi.mock('@/components/LessonControls/EditJumpNav', () => ({ default: () => null }))

import LessonControls from '@/components/LessonControls'

const plan = (extra: Record<string, unknown> = {}) => ({
  lessonPlan: 2,
  subjectGrade: 5,
  semver: '2.0.0',
  overview: 'saved',
  lessons: [{ id: 'lesson-1', overview: 'saved' }],
  ...extra,
})
const deck = (extra: Record<string, unknown> = {}) => ({
  deck: 2,
  subjectGrade: 5,
  semver: '1.0.0',
  spec: { lesson_title_short: 'A presentation', slides: [] },
  ...extra,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.user = ADMIN
  mocks.search = ''
  mocks.modified = false
  mocks.entry = { phase: 'clear' }
  vi.stubGlobal('confirm', mocks.confirm)
  // The parent's Official is another version, so this one is not Official.
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ officialVersion: 99 })))
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const button = (name: string) => screen.queryByRole('button', { name })

describe('the note a phone shows above the form (issue 1142)', () => {
  const EASIER = 'Editing is easier on a computer.'
  const NEEDED = 'To edit this lesson plan, open this page on a computer.'

  it.each([
    ['a lesson plan, which needs a computer', undefined, '', NEEDED, EASIER],
    ['a lesson plan already being edited', undefined, 'edit=1', EASIER, NEEDED],
    ['a presentation', 'deck-versions', '', EASIER, NEEDED],
    ['a presentation being edited', 'deck-versions', 'edit=1', EASIER, NEEDED],
  ] as const)('fits %s', async (_, collection, search, shown, absent) => {
    mocks.search = search
    mocks.saved = collection ? deck() : plan()
    render(<LessonControls collection={collection} />)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(screen.getByText(shown).classList.contains('phone-only')).toBe(true)
    expect(screen.queryByText(absent)).toBeNull()
    expect(screen.queryByText(/open Manage/)).toBeNull()
  })

  it('is not shown to someone who cannot edit the version', async () => {
    mocks.saved = plan({ replacedAt: REPLACED_AT })
    render(<LessonControls />)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(document.querySelector('.computer-only-note')).toBeNull()
  })
})

describe('a replaced version opened from the archive', () => {
  it('offers a Site administrator no Edit for a replaced lesson plan version', async () => {
    mocks.saved = plan({ replacedAt: REPLACED_AT })
    render(<LessonControls />)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(button('Edit')).toBeNull()
    expect(button('Continue editing')).toBeNull()
    expect(button('Delete')).toBeNull()
  })

  it('offers no Edit and no Make Official for a replaced presentation version', async () => {
    mocks.saved = deck({ replacedAt: REPLACED_AT })
    render(<LessonControls collection="deck-versions" />)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(button('Edit')).toBeNull()
    expect(button('Make Official')).toBeNull()
  })

  it('still offers both for the same presentation version when it is not replaced', async () => {
    mocks.saved = deck()
    render(<LessonControls collection="deck-versions" />)
    expect(await screen.findByRole('button', { name: 'Make Official' })).toBeTruthy()
    expect(button('Edit')).toBeTruthy()
  })

  it('keeps Continue editing for the viewer’s own draft on it, still without Make Official', async () => {
    mocks.saved = deck({ replacedAt: REPLACED_AT })
    render(<LessonControls collection="deck-versions" hasDraft />)
    expect(await screen.findByRole('button', { name: 'Continue editing' })).toBeTruthy()
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(button('Make Official')).toBeNull()
    mocks.saved = plan({ replacedAt: REPLACED_AT })
    cleanup()
    render(<LessonControls hasDraft />)
    expect(await screen.findByRole('button', { name: 'Continue editing' })).toBeTruthy()
  })

  const DOWNLOADS = ['Download PowerPoint', 'Download PDF', 'Teacher aids (.zip)']
  // The server lists only versions the viewer may read and so download (issue 1315, R2).
  const newer = { id: 7, semver: '2.0.0' }
  const older = { id: 6, semver: '0.9.0' }
  const opened = { id: 1, semver: '1.0.0' }
  it.each([
    ['offers no download on a version open only for a draft', [newer, older], []],
    ['offers no download there when no other version is listed', [], []],
    ['keeps every download on a version the viewer may read', [newer, opened], DOWNLOADS],
  ])('%s', async (_, versions, offered) => {
    mocks.saved = deck({ replacedAt: REPLACED_AT })
    render(<LessonControls collection="deck-versions" hasDraft versions={versions} />)
    expect(await screen.findByRole('button', { name: 'Continue editing' })).toBeTruthy()
    expect(DOWNLOADS.filter((name) => button(name))).toEqual(offered)
    // The picker stays, so the viewer can still go to a version they can download.
    expect(screen.queryByRole('combobox', { name: 'Presentation version' }) !== null).toBe(
      versions.length > 1,
    )
  })
})
