// @vitest-environment jsdom
/**
 * The editor's draft buttons — "Save as draft" and "Discard changes" — and the "Continue editing"
 * label (SPEC §5 "Drafts", 2026-10-17).
 *
 * `keepForLater.spec.tsx` pins the hook's verdict; this pins what the EDITOR does with it, because
 * the destructive step — resetting the form, which clears the screen — lives here:
 *
 *   B1  `kept` resets the form, leaves edit mode, and says until when the draft is kept
 *   B2  `notKept` leaves the form alone: no reset, still in edit mode, and an explanation
 *   B3  an administrator is warned first that structure and answer keys are not kept, and saying
 *       no does nothing at all
 *   B4  nothing to keep (a pristine form) means the button is disabled
 *   B5  the form is locked while the flush runs, and released afterwards either way
 *   D1  Discard changes asks, deletes the draft, then reverts; "no" does nothing
 *   D2  a draft that could not be deleted is reported, and the label still says it exists
 *   D3  a pristine form just leaves edit mode — no question, and no draft deleted
 *   C1  Edit reads "Continue editing" when the server says a draft exists
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reduceFieldsToValues } from 'payload/shared'
import type { FormState } from 'payload'
import type { RecoveryEntry } from '@/components/EditRecovery/useEditRecovery'

const TEACHER = { id: 1, roles: [], assignments: [{ subjectGrade: 5, role: 'editor' }] }
const ADMIN = { id: 1, roles: ['siteAdmin'], assignments: [] }
const kept = {
  kind: 'kept',
  token: { generation: 1, revision: 2, updatedAt: '2026-10-17T09:00:00Z' },
} as const
const offeredDraft: Extract<RecoveryEntry, { phase: 'offer' }> = {
  phase: 'offer',
  token: kept.token,
  anchors: [],
  readOnly: false,
  capture: {
    content: { 'lesson:lesson-1': { overview: 'drafted wording' } },
    capturedAt: kept.token.updatedAt,
    baseUpdatedAt: kept.token.updatedAt,
    schemaVersion: '1',
    stale: false,
    schemaMismatch: false,
  },
}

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
  fields: {} as FormState,
  setProcessing: vi.fn(),
  user: {} as unknown,
  modified: true,
  confirm: vi.fn((_message?: string) => true),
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
  useAllFormFields: () => [mocks.fields],
  useAuth: () => ({ user: mocks.user }),
  useDocumentInfo: () => ({
    id: 1,
    savedDocumentData: {
      lessonPlan: 2,
      subjectGrade: 5,
      author: 1,
      overview: 'saved',
      lessons: [
        {
          id: 'lesson-1',
          overview: 'saved',
          duration: '40 minutes',
          framework: [
            { id: 'phase-1', phase: 'Predict' },
            { id: 'phase-2', phase: 'Observe' },
          ],
        },
      ],
    },
  }),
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
      status: { kind: 'backedUp', at: Date.now() },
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
vi.mock('@/components/LessonControls/EditJumpNav', () => ({ default: () => null }))

import { storedFormState } from '@/components/DeckEditor/storedFormState'
import LessonControls from '@/components/LessonControls'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.user = TEACHER
  mocks.search = 'edit=1'
  mocks.modified = true
  mocks.entry = { phase: 'clear' }
  mocks.data = { overview: 'typed' }
  mocks.fields = {}
  mocks.reset.mockImplementation(async (data) => {
    mocks.data = data
    mocks.modified = false
  })
  mocks.confirm = vi.fn((_message?: string) => true)
  vi.stubGlobal('confirm', mocks.confirm)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ officialVersion: 99 })))
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The save box asks why (issue 1296). Its Save button has the bar button's name. */
const confirmSaveBox = async () => {
  const box = within(await screen.findByRole('dialog', { name: 'Save as new version' }))
  fireEvent.click(box.getByRole('button', { name: 'Save as new version' }))
}

const keepButton = () => screen.getByRole('button', { name: 'Save as draft' })

describe('Save as draft', () => {
  it('B1 kept: clears the screen, leaves edit mode and says until when', async () => {
    mocks.keepForLater.mockResolvedValue(kept)
    render(<LessonControls />)

    fireEvent.click(keepButton())

    // A status, not an alert: success must not render in the error colour.
    await screen.findByText(/Your draft is saved until/)
    const status = screen.getByRole('status')
    expect(status.textContent).toBe(
      'Your draft is saved until 16 Nov 2026. Find it in Manage, under Your drafts.',
    )
    // "Manage" is bold — the word to look for in the navigation.
    expect(status.querySelector('strong')?.textContent).toBe('Manage')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(mocks.reset).toHaveBeenCalledWith(expect.objectContaining({ overview: 'saved' }))
    // A draft now exists, so the way back in says so.
    expect(screen.getByRole('button', { name: 'Continue editing' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Save as new version' })).toBeTruthy()
    // A teacher with editing access is not asked anything: everything they can edit is kept.
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it.each([
    ['failed', 'still on screen'],
    ['conflict', 'another tab'],
    ['unavailable', 'not available'],
  ] as const)('B2 notKept (%s): the work stays on screen', async (reason, phrase) => {
    mocks.keepForLater.mockResolvedValue({ kind: 'notKept', reason })
    render(<LessonControls />)

    fireEvent.click(keepButton())

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(phrase)
    expect(mocks.reset, 'the only copy must not be cleared').not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save as new version' })).toBeTruthy()
  })

  it('B3 an administrator is warned first, and "no" does nothing', async () => {
    mocks.user = ADMIN
    mocks.confirm = vi.fn((_message?: string) => false)
    vi.stubGlobal('confirm', mocks.confirm)
    render(<LessonControls />)

    fireEvent.click(keepButton())

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalled())
    expect(String(mocks.confirm.mock.calls[0][0])).toContain('answer keys')
    expect(mocks.keepForLater).not.toHaveBeenCalled()
    expect(mocks.reset).not.toHaveBeenCalled()
  })

  it('B3b an administrator who agrees has their wording kept', async () => {
    mocks.user = ADMIN
    mocks.keepForLater.mockResolvedValue(kept)
    render(<LessonControls />)

    fireEvent.click(keepButton())

    await waitFor(() => expect(mocks.reset).toHaveBeenCalled())
    expect(mocks.keepForLater).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['kept', kept],
    ['notKept', { kind: 'notKept', reason: 'failed' }],
  ] as const)('B5 locked during the flush, released after (%s)', async (_label, outcome) => {
    let finish: (r: unknown) => void = () => {}
    mocks.keepForLater.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    render(<LessonControls />)

    fireEvent.click(keepButton())
    // Locked synchronously on the click, before the flush is awaited.
    expect(mocks.setProcessing).toHaveBeenLastCalledWith(true)

    finish(outcome)
    await waitFor(() => expect(mocks.setProcessing).toHaveBeenLastCalledWith(false))
  })

  it('B4 a pristine form has nothing to keep', () => {
    mocks.modified = false
    render(<LessonControls />)
    expect(keepButton().hasAttribute('disabled')).toBe(true)
  })
})

describe('draft indicator for an administrator', () => {
  const labels = {
    lessons: 'Lessons',
    'lessons.duration': 'Duration',
    'lessons.overview': 'Overview',
    'lessons.framework': 'Instructional framework',
    'lessons.framework.phase': 'Phase',
  }
  const warning = 'Drafts keep text only. Use Save as new version to keep'
  const indicator = () => screen.getByRole('status').textContent

  beforeEach(() => {
    mocks.user = ADMIN
    mocks.fields = {
      'lessons.0.id': { value: 'lesson-1' },
      'lessons.0.duration': { value: '45 minutes' },
      'lessons.0.overview': { value: 'edited wording' },
    }
  })

  it('names Duration, then Phase, and counts several changes without listing them', () => {
    const view = render(<LessonControls draftFieldLabels={labels} />)
    expect(indicator()).toBe(`${warning} your change to Duration.`)

    mocks.fields = {
      ...mocks.fields,
      'lessons.0.framework.0.id': { value: 'phase-1' },
      'lessons.0.framework.0.phase': { value: 'Observe' },
    }
    view.rerender(<LessonControls draftFieldLabels={labels} />)
    expect(indicator()).toBe(`${warning} your other changes.`)

    mocks.fields = { ...mocks.fields, 'lessons.0.duration': { value: '40 minutes' } }
    view.rerender(<LessonControls draftFieldLabels={labels} />)
    expect(indicator()).toBe(`${warning} your change to Phase.`)

    mocks.fields = { ...mocks.fields, 'lessons.0.framework.0.phase': { value: 'Predict' } }
    view.rerender(<LessonControls draftFieldLabels={labels} />)
    expect(indicator()).toMatch(/^Draft saved automatically/)
  })

  it('warns about a removed row even when no field in it remains in the form', () => {
    mocks.fields = {
      'lessons.0.id': { value: 'lesson-1' },
      'lessons.0.framework': { value: 0, rows: [] },
    }
    render(<LessonControls draftFieldLabels={labels} />)
    expect(indicator()).toBe(`${warning} your change to Instructional framework.`)
  })

  it('recognises a reorder without counting the moved values as edits', () => {
    mocks.fields = {
      'lessons.0.id': { value: 'lesson-1' },
      'lessons.0.framework': { value: 2, rows: [{ id: 'phase-2' }, { id: 'phase-1' }] },
      'lessons.0.framework.0.id': { value: 'phase-2' },
      'lessons.0.framework.0.phase': { value: 'Observe' },
      'lessons.0.framework.1.id': { value: 'phase-1' },
      'lessons.0.framework.1.phase': { value: 'Predict' },
    }
    render(<LessonControls draftFieldLabels={labels} />)
    expect(indicator()).toBe(`${warning} your change to Instructional framework.`)
  })

  it('clears the warning after saving a new version', async () => {
    mocks.data = reduceFieldsToValues(mocks.fields, true)
    mocks.validateForm.mockResolvedValue(true)
    mocks.prepareForSave.mockResolvedValue({ proceed: true, token: kept.token })
    const adminUrl = '/admin/collections/lesson-bundle-versions/3'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/save-as-new')
          ? Response.json({ id: 3, adminUrl })
          : Response.json({ officialVersion: 1 }),
      ),
    )
    const view = render(<LessonControls draftFieldLabels={labels} />)
    expect(indicator()).toBe(`${warning} your change to Duration.`)

    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    await confirmSaveBox()
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(adminUrl))
    view.rerender(<LessonControls draftFieldLabels={labels} />)
    expect(indicator()).toMatch(/^Draft saved automatically/)
  })
})

const discardButton = () => {
  fireEvent.click(screen.getByRole('button', { name: 'More ▾' }))
  return screen.getByRole('button', { name: 'Discard changes' })
}

describe('Discard changes', () => {
  it('D1 asks, deletes the draft, then reverts — and "no" does nothing', async () => {
    mocks.confirm = vi.fn((_message?: string) => false)
    vi.stubGlobal('confirm', mocks.confirm)
    const { unmount } = render(<LessonControls />)

    fireEvent.click(discardButton())
    expect(String(mocks.confirm.mock.calls[0][0])).toContain('cannot be undone')
    expect(mocks.discardDraft).not.toHaveBeenCalled()
    expect(mocks.reset).not.toHaveBeenCalled()
    unmount()

    mocks.confirm = vi.fn((_message?: string) => true)
    vi.stubGlobal('confirm', mocks.confirm)
    mocks.discardDraft.mockResolvedValue(true)
    render(<LessonControls />)

    fireEvent.click(discardButton())

    await waitFor(() => expect(mocks.reset).toHaveBeenCalled())
    expect(mocks.discardDraft).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('D2 a draft that could not be deleted is reported, and still counts as existing', async () => {
    mocks.discardDraft.mockResolvedValue(false)
    render(<LessonControls />)

    fireEvent.click(discardButton())

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('could not be deleted')
    expect(alert.textContent).toContain('Your drafts')
    expect(screen.getByRole('button', { name: 'Continue editing' })).toBeTruthy()
  })

  it('D3 a pristine form just leaves — no question, and no draft deleted', async () => {
    mocks.modified = false
    render(<LessonControls />)

    fireEvent.click(discardButton())

    await waitFor(() => expect(mocks.reset).toHaveBeenCalled())
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.discardDraft).not.toHaveBeenCalled()
  })
})

describe('Continue editing', () => {
  it('C1 Edit reads "Continue editing" when the server says a draft exists', async () => {
    // Out of edit mode, so the lifecycle shows the Edit button rather than Save.
    mocks.search = ''
    render(<LessonControls hasDraft />)
    expect(await screen.findByRole('button', { name: 'Continue editing' })).toBeTruthy()
  })
})

it('saves the restored wording through the usual save handler', async () => {
  mocks.keepForLater.mockResolvedValue(kept)
  mocks.validateForm.mockResolvedValue(true)
  mocks.prepareForSave.mockResolvedValue({ proceed: true, token: kept.token })
  const adminUrl = '/admin/collections/lesson-bundle-versions/3'
  const request = vi.fn(async (url: string, _init?: RequestInit) =>
    url.endsWith('/save-as-new')
      ? Response.json({ id: 3, adminUrl })
      : Response.json({ officialVersion: 1 }),
  )
  vi.stubGlobal('fetch', request)
  render(<LessonControls />)

  fireEvent.click(keepButton())
  await screen.findByRole('button', { name: 'Continue editing' })
  const shortcut = await screen.findByRole('button', { name: 'Save as new version' })
  mocks.entry = offeredDraft
  fireEvent.click(shortcut)
  await confirmSaveBox()

  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(adminUrl))
  // Once before the save box opens, and once in the save.
  expect(mocks.validateForm).toHaveBeenCalledTimes(2)
  expect(mocks.prepareForSave).toHaveBeenCalledOnce()
  const save = request.mock.calls.find(([url]) => url.endsWith('/save-as-new'))?.[1]
  const body = save?.body as FormData
  expect(JSON.parse(String(body.get('data'))).lessons[0].overview).toBe('drafted wording')
  expect(body.get('recoveryExpectedRevision')).toBe(String(kept.token.revision))
})

it('does not open the save box for a restored presentation whose total is still being checked', async () => {
  mocks.keepForLater.mockResolvedValue(kept)
  mocks.validateForm.mockResolvedValue(true)
  mocks.fields = storedFormState({ slides: [{ minutes: 41 }] })
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.includes('/lesson-minutes')
        ? new Promise<Response>(() => {})
        : Promise.resolve(Response.json({ officialVersion: 1 })),
    ),
  )
  render(<LessonControls collection="deck-versions" deckPlanId={2} />)
  fireEvent.click(keepButton())
  await screen.findByRole('button', { name: 'Continue editing' })
  mocks.entry = offeredDraft
  fireEvent.click(await screen.findByRole('button', { name: 'Save as new version' }))

  await screen.findByText(/^The minutes changed\. Checking them/)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(mocks.reset).toHaveBeenCalled()
  expect(mocks.validateForm).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'Save as new version' })).toBeNull()
})

it.each(['generation', 'revision'] as const)(
  'shows the updated draft box and stops the shortcut when the draft %s changes',
  async (changed) => {
    mocks.keepForLater.mockResolvedValue(kept)
    render(<LessonControls />)

    fireEvent.click(keepButton())
    await screen.findByRole('button', { name: 'Continue editing' })
    const shortcut = screen.getByRole('button', { name: 'Save as new version' })
    mocks.entry = {
      ...offeredDraft,
      token: { ...kept.token, [changed]: kept.token[changed] + 1 },
    }
    fireEvent.click(shortcut)

    const prompt = within(await screen.findByRole('dialog', { name: /^You have a draft from / }))
    expect((await prompt.findByRole('alert')).textContent).toBe(
      'Your draft is out of date. Reload before saving, so newer changes are not lost.',
    )
    expect(prompt.getByRole('button', { name: 'Edit my draft' })).toBeTruthy()
    expect(prompt.getByRole('button', { name: 'Discard draft and edit original' })).toBeTruthy()
    expect(prompt.getByRole('link', { name: 'Exit edit mode' })).toBeTruthy()
    expect(mocks.validateForm).not.toHaveBeenCalled()
    expect(mocks.prepareForSave).not.toHaveBeenCalled()
  },
)
