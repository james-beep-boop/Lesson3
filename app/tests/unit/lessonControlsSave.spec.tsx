// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getData: vi.fn(() => ({ overview: 'snapshot A' })),
  setProcessing: vi.fn(),
  setModified: vi.fn(),
  prepareForSave: vi.fn(),
  push: vi.fn(),
  success: vi.fn(),
  adoptToken: vi.fn(),
  id: 1,
  savedDocumentId: 1,
  fields: {},
  initializing: true,
  formInitializing: false,
  recoveryPhase: 'clear' as 'clear' | 'resolving',
  dispatchFields: vi.fn(),
  validateForm: vi.fn(),
  setSubmitted: vi.fn(),
  search: 'edit=1',
  spec: undefined as unknown,
  plan: {} as object,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}))
vi.mock('@payloadcms/ui', () => ({
  useFormInitializing: () => mocks.formInitializing,
  Button: ({ children, disabled, onClick }: React.ComponentProps<'button'>) => (
    <button disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  toast: { success: mocks.success },
  useAllFormFields: () => [mocks.fields],
  useAuth: () => ({ user: { id: 1, roles: ['siteAdmin'], assignments: [] } }),
  useDocumentInfo: () => ({
    id: mocks.id,
    savedDocumentData: {
      id: mocks.savedDocumentId,
      lessonPlan: 2,
      subjectGrade: 5,
      author: 1,
      semver: mocks.savedDocumentId === 1 ? '1.0.0' : '1.0.1',
      spec: mocks.spec,
      ...mocks.plan,
    },
  }),
  useForm: () => ({
    initializing: mocks.initializing,
    dispatchFields: mocks.dispatchFields,
    getData: mocks.getData,
    getFields: () => mocks.fields,
    validateForm: mocks.validateForm,
    setSubmitted: mocks.setSubmitted,
    setProcessing: mocks.setProcessing,
    setModified: mocks.setModified,
    setDisabled: vi.fn(),
    reset: vi.fn(),
  }),
  useFormModified: () => true,
}))
vi.mock('@/components/EditRecovery/useEditRecovery', () => ({
  useEditRecovery: () => ({
    entry: { phase: mocks.recoveryPhase },
    status: { kind: 'idle' },
    start: vi.fn(),
    prepareForSave: mocks.prepareForSave,
    adoptToken: mocks.adoptToken,
  }),
}))
vi.mock('@/components/EditRecovery/Indicator', () => ({ EditRecoveryIndicator: () => null }))
vi.mock('@/components/LessonControls/EditJumpNav', () => ({ default: () => null }))

import { storedFormState } from '@/components/DeckEditor/storedFormState'
import LessonControls from '@/components/LessonControls'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** The save box (issues 1295 and 1296). Its Save button has the bar button's name. */
const saveBox = async () =>
  within(await screen.findByRole('dialog', { name: 'Save as new version' }))
const confirmSaveBox = async () =>
  fireEvent.click((await saveBox()).getByRole('button', { name: 'Save as new version' }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.id = 1
  mocks.savedDocumentId = 1
  mocks.search = 'edit=1'
  mocks.spec = undefined
  mocks.plan = {}
  mocks.fields = {}
  mocks.initializing = true
  mocks.formInitializing = false
  mocks.recoveryPhase = 'clear'
  mocks.validateForm.mockResolvedValue(true)
  mocks.getData.mockReturnValue({ overview: 'snapshot A' })
  mocks.prepareForSave.mockResolvedValue({ proceed: true, token: { generation: 1, revision: 2 } })
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  )
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('save snapshot lifecycle', () => {
  it('shows delayed recovery status only while edit fields are held', async () => {
    vi.useFakeTimers()
    mocks.recoveryPhase = 'resolving'
    const view = render(<LessonControls />)
    expect(screen.queryByRole('status', { name: 'Checking for a draft…' })).toBeNull()
    await act(async () => vi.advanceTimersByTime(300))
    expect(screen.getByRole('status').textContent).toBe('Checking for a draft…')
    mocks.recoveryPhase = 'clear'
    view.rerender(<LessonControls />)
    expect(screen.queryByText('Checking for a draft…')).toBeNull()
  })

  it('does not flash a waiting status when the lock clears before 300 ms', async () => {
    vi.useFakeTimers()
    mocks.recoveryPhase = 'resolving'
    const view = render(<LessonControls />)
    mocks.recoveryPhase = 'clear'
    view.rerender(<LessonControls />)
    await act(async () => vi.advanceTimersByTime(300))
    expect(screen.queryByText('Checking for a draft…')).toBeNull()
  })

  it('stops an unnamed sixth phase before recovery or a save request, and identifies its position', async () => {
    mocks.fields = {
      'lessons.0.framework.5.phase': { valid: false, errorMessage: 'This field is required.' },
    }
    mocks.validateForm.mockResolvedValue(false)
    vi.stubGlobal('requestAnimationFrame', vi.fn())
    const fetcher = vi.fn().mockResolvedValue(Response.json({ officialVersion: 99 }))
    vi.stubGlobal('fetch', fetcher)
    render(<LessonControls />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Lesson 1, phase 6: Choose a phase from the list.')
    expect(mocks.setSubmitted).toHaveBeenCalledWith(true)
    expect(mocks.prepareForSave).not.toHaveBeenCalled()
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('save-as-new'))).toBe(false)
    expect(mocks.setProcessing).toHaveBeenLastCalledWith(false)
    expect(mocks.setModified).not.toHaveBeenCalledWith(false)
    expect(mocks.push).not.toHaveBeenCalled()
  })

  // Issue 1052: saving never offers to delete the version being edited, with or without a checked
  // recovery token, even when the caller could delete it.
  it.each([
    ['without', null],
    ['with', { generation: 1, revision: 2 }],
  ])('a save %s a recovery token keeps the source without asking', async (_, token) => {
    mocks.prepareForSave.mockResolvedValue({ proceed: true, token })
    const fetcher = vi.fn((url: string) =>
      Promise.resolve(
        Response.json(
          url.includes('save-as-new') ? { adminUrl: '/new-version' } : { officialVersion: 99 },
        ),
      ),
    )
    vi.stubGlobal('fetch', fetcher)
    render(<LessonControls />)
    await screen.findByText('Not Official')
    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    await confirmSaveBox()
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/new-version'))
    expect(window.confirm).not.toHaveBeenCalled()
    expect(fetcher.mock.calls.some(([url]) => url.includes('/recovery/unsaved-count'))).toBe(false)
    expect(fetcher.mock.calls.find(([url]) => url.includes('save-as-new'))![0]).not.toContain(
      'deleteSource',
    )
  })

  it('sends a presentation’s lesson plan version with its save, for the fit check', async () => {
    mocks.search = 'edit=1&planVersion=7'
    mocks.prepareForSave.mockResolvedValue({ proceed: true, token: null })
    const fetcher = vi.fn((url: string) =>
      Promise.resolve(
        Response.json(
          url.includes('save-as-new') ? { adminUrl: '/new-version' } : { officialVersion: 99 },
        ),
      ),
    )
    vi.stubGlobal('fetch', fetcher)
    render(<LessonControls collection="deck-versions" deckPlanId={2} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    await confirmSaveBox()
    await waitFor(() => expect(mocks.push).toHaveBeenCalled())
    expect(fetcher.mock.calls.find(([url]) => url.includes('save-as-new'))![0]).toBe(
      '/api/deck-versions/1/save-as-new?planVersion=7',
    )
  })

  it('disables a presentation’s save and says why while its minutes would be refused', async () => {
    const spec = { slides: [{ minutes: 40 }, { minutes: 40 }] }
    const edit = (minutes: unknown) => {
      mocks.fields = storedFormState({ slides: [{ minutes: 40 }, { minutes }] })
    }
    mocks.spec = spec
    edit(40)
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(Response.json(url.includes('/lesson-minutes') ? { minutes: 80 } : {})),
      ),
    )
    const controls = <LessonControls collection="deck-versions" deckPlanId={2} />
    const view = render(controls)
    await act(async () => {})
    const save = () =>
      screen.getByRole('button', { name: 'Save as new version' }) as HTMLButtonElement
    expect(save().disabled).toBe(false)
    for (const [minutes, reason] of [
      [-2, 'Slide 2: Minutes must be a whole number, 0 or more.'],
      [2.5, 'Slide 2: Minutes must be a whole number, 0 or more.'],
      [41, "The slides' minutes add up to 81, but the lesson is 80 minutes. Make them match."],
    ] as const) {
      edit(minutes)
      view.rerender(<LessonControls collection="deck-versions" deckPlanId={2} />)
      expect(save().disabled).toBe(true)
      expect(screen.getByText(reason)).toBeTruthy()
    }
    edit(40)
    view.rerender(<LessonControls collection="deck-versions" deckPlanId={2} />)
    expect(save().disabled).toBe(false)
    expect(screen.queryByText(/add up to/)).toBeNull()
  })

  describe('a presentation’s total while the lesson’s length is not settled', () => {
    const checking = "The minutes changed. Checking them against the lesson's length. Please wait."
    const wrong = (sum: number, lesson: number) =>
      `The slides' minutes add up to ${sum}, but the lesson is ${lesson} minutes. Make them match.`
    const save = () =>
      screen.getByRole('button', { name: 'Save as new version' }) as HTMLButtonElement

    /** The controls of an 80-minute presentation; `lookup` answers each question for the length. */
    async function open(lookup: () => Promise<Response>, search = 'edit=1') {
      vi.useFakeTimers()
      mocks.search = search
      mocks.spec = { slides: [{ minutes: 40 }, { minutes: 40 }] }
      mocks.fields = storedFormState(mocks.spec as Record<string, unknown>)
      const asked = vi.fn(lookup)
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) =>
          url.includes('/lesson-minutes') ? asked() : Promise.resolve(Response.json({})),
        ),
      )
      const view = render(<LessonControls collection="deck-versions" deckPlanId={2} />)
      await act(async () => {})
      const edit = async (first: number, second: number) => {
        mocks.fields = storedFormState({ slides: [{ minutes: first }, { minutes: second }] })
        view.rerender(<LessonControls collection="deck-versions" deckPlanId={2} />)
        await act(async () => {})
      }
      return { asked, edit }
    }
    const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))

    it('holds a changed total until the answer comes, and never an unchanged one', async () => {
      const answer = deferred<void>()
      const { edit } = await open(async () => {
        await answer.promise
        return Response.json({ minutes: 80 })
      })
      expect(save().disabled).toBe(false)
      await edit(41, 40)
      expect(save().disabled).toBe(true)
      expect(screen.getByText(checking)).toBeTruthy()
      fireEvent.click(save())
      expect(screen.queryByRole('dialog')).toBeNull()
      await edit(41, 39)
      expect(save().disabled).toBe(false)
      await edit(41, 40)
      await act(async () => answer.resolve())
      expect(save().disabled).toBe(true)
      expect(screen.getByText(wrong(81, 80))).toBeTruthy()
    })

    it.each<[string, () => Promise<Response>]>([
      ['the server cannot answer', async () => Response.json({}, { status: 500 })],
      ['the network is down', () => Promise.reject(new TypeError('Failed to fetch'))],
      ['the answer cannot be read', async () => new Response('<html>')],
    ])('keeps holding it and asks again when %s', async (_why, fail) => {
      let down = true
      const { asked, edit } = await open(async () =>
        down ? fail() : Response.json({ minutes: 80 }),
      )
      await edit(41, 40)
      await wait(10_000)
      expect(save().disabled).toBe(true)
      expect(screen.getByText(checking)).toBeTruthy()
      down = false
      await wait(10_000)
      expect(screen.getByText(wrong(81, 80))).toBeTruthy()
      const times = asked.mock.calls.length
      await edit(40, 40)
      expect(save().disabled).toBe(false)
      await wait(60_000)
      expect(asked.mock.calls.length).toBe(times + 1)
    })

    it('leaves a changed total to a save that would not check it', async () => {
      const { edit } = await open(async () => Response.json({ minutes: null }))
      await edit(41, 40)
      expect(save().disabled).toBe(false)
    })

    it('follows a plan version made Official before the minutes are changed', async () => {
      let minutes = 80
      const { edit } = await open(async () => Response.json({ minutes }))
      minutes = 40
      await edit(20, 20)
      expect(save().disabled).toBe(false)
      expect(screen.queryByText(/add up to/)).toBeNull()
    })

    it('follows a plan version made Official after the minutes are changed', async () => {
      let minutes = 80
      const { edit } = await open(async () => Response.json({ minutes }))
      await edit(20, 20)
      expect(screen.getByText(wrong(40, 80))).toBeTruthy()
      minutes = 40
      await wait(10_000)
      expect(save().disabled).toBe(false)
      expect(screen.queryByText(/add up to/)).toBeNull()
    })

    it('does not keep asking about a named plan version, which cannot change', async () => {
      const { asked, edit } = await open(
        async () => Response.json({ minutes: 80 }),
        'edit=1&planVersion=7',
      )
      await edit(41, 40)
      const times = asked.mock.calls.length
      await wait(60_000)
      expect(asked.mock.calls.length).toBe(times)
      expect(screen.getByText(wrong(81, 80))).toBeTruthy()
    })
  })

  it.each(['lesson-bundle-versions', 'deck-versions'] as const)(
    'confirms the number on the newly saved version in %s once',
    async (collection) => {
      const adminUrl = `/admin/collections/${collection}/3`
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) =>
          Promise.resolve(
            Response.json(
              url.includes('save-as-new') ? { id: 3, adminUrl } : { officialVersion: 99 },
            ),
          ),
        ),
      )
      const view = render(<LessonControls collection={collection} />)
      fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
      await confirmSaveBox()
      await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(adminUrl))
      expect(mocks.success).not.toHaveBeenCalled()

      mocks.id = 3
      mocks.search = ''
      view.rerender(<LessonControls key="saved" collection={collection} />)
      expect(mocks.success).not.toHaveBeenCalled()
      mocks.savedDocumentId = 3
      view.rerender(<LessonControls key="saved" collection={collection} />)
      expect(mocks.success).toHaveBeenCalledWith('Saved as version 1.0.1')
      view.rerender(<LessonControls key="reopened" collection={collection} />)
      expect(mocks.success).toHaveBeenCalledTimes(1)
    },
  )

  it.each([false, true])(
    'respects the entry phase in the delayed row-collapse pass (user input: %s)',
    async (interacted) => {
      vi.useFakeTimers()
      mocks.initializing = false
      mocks.fields = { lessons: { rows: [{ id: 'row-a', collapsed: false }] } }
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ officialVersion: 99 })))
      render(<LessonControls />)
      if (interacted) fireEvent.pointerDown(document)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400)
      })
      if (interacted) expect(mocks.dispatchFields).not.toHaveBeenCalled()
      else expect(mocks.dispatchFields).toHaveBeenCalled()
    },
  )

  it('locks before recovery and stays locked until navigation', async () => {
    const capture = deferred<{
      proceed: boolean
      token: { generation: number; revision: number }
    }>()
    const save = deferred<Response>()
    mocks.prepareForSave.mockImplementation(() => {
      expect(mocks.setProcessing).toHaveBeenLastCalledWith(true)
      return capture.promise
    })
    const fetcher = vi.fn((url: string) =>
      url.includes('save-as-new')
        ? save.promise
        : Promise.resolve(Response.json({ officialVersion: 99 })),
    )
    vi.stubGlobal('fetch', fetcher)
    const view = render(<LessonControls />)
    await screen.findByText('Not Official')
    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    await confirmSaveBox()
    expect(mocks.setProcessing).toHaveBeenLastCalledWith(true)
    expect(mocks.push).not.toHaveBeenCalled()
    expect(fetcher.mock.calls.filter(([url]) => url.includes('save-as-new'))).toHaveLength(0)
    await act(async () => {
      capture.resolve({ proceed: true, token: { generation: 1, revision: 2 } })
    })
    const request = (fetcher.mock.calls as unknown as [string, RequestInit][]).find(([url]) =>
      url.includes('save-as-new'),
    )!
    expect(request[0]).not.toContain('deleteSource')
    expect((request[1].body as FormData).get('data')).toBe(
      JSON.stringify({ overview: 'snapshot A' }),
    )
    expect(mocks.setProcessing).toHaveBeenLastCalledWith(true)
    expect(mocks.setModified).not.toHaveBeenCalled()
    await act(async () => {
      save.resolve(Response.json({ adminUrl: '/new-version' }))
    })
    expect(mocks.push).toHaveBeenCalledWith('/new-version')
    expect(mocks.setModified).toHaveBeenCalledWith(false)
    expect(mocks.setProcessing).toHaveBeenLastCalledWith(true)
    // Next can reuse the mounted component for the next version. Release the old lock then.
    mocks.id = 3
    view.rerender(<LessonControls />)
    expect(mocks.setProcessing).toHaveBeenLastCalledWith(false)
    expect(
      screen.getByRole('button', { name: 'Save as new version' }).hasAttribute('disabled'),
    ).toBe(false)
  })

  it.each(['conflict', 'capture error', 'save error'])(
    'unlocks and retains dirty content after %s',
    async (failure) => {
      if (failure === 'conflict') mocks.prepareForSave.mockResolvedValue({ proceed: false })
      if (failure === 'capture error')
        mocks.prepareForSave.mockRejectedValue(new Error('capture failed'))
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) =>
          Promise.resolve(
            url.includes('save-as-new')
              ? Response.json({ errors: [{ message: 'save failed' }] }, { status: 500 })
              : Response.json({ officialVersion: 99 }),
          ),
        ),
      )
      render(<LessonControls />)
      fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
      await confirmSaveBox()
      await screen.findByRole('alert')
      expect(mocks.setProcessing).toHaveBeenLastCalledWith(false)
      expect(mocks.setModified).not.toHaveBeenCalledWith(false)
      expect(mocks.push).not.toHaveBeenCalled()
      expect(mocks.getData()).toEqual({ overview: 'snapshot A' })
      await waitFor(() =>
        expect(
          screen
            .getAllByRole('button', { name: 'Save as new version' })
            .map((button) => button.hasAttribute('disabled')),
        ).toEqual([false, false]),
      )
    },
  )

  // Issue #632: a status label the shared helper set aside must not return through the 400 field
  // formatter, and real field reasons still come through it.
  it.each([
    [{ errors: [{ message: '400 Bad Request' }] }, "Couldn't save your changes. Please try again."],
    [{ errors: [{ message: 'Bad Request' }] }, "Couldn't save your changes. Please try again."],
    [{}, "Couldn't save your changes. Please try again."],
    [
      {
        errors: [
          {
            message: 'The following field is invalid: overview',
            data: { errors: [{ path: 'overview', message: 'Write an overview.' }] },
          },
        ],
      },
      'Write an overview.',
    ],
  ])('a 400 save with %j says "%s"', async (body, expected) => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url.includes('save-as-new')
            ? Response.json(body, { status: 400 })
            : Response.json({ officialVersion: 99 }),
        ),
      ),
    )
    render(<LessonControls />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    await confirmSaveBox()
    const text = (await screen.findByRole('alert')).textContent ?? ''
    expect(text).toContain(expected)
    expect(text).not.toMatch(/\b400\b|Bad Request/)
  })
})

describe('the presentation save box', () => {
  const slides = (...titles: string[]) => ({ slides: titles.map((title) => ({ title })) })
  const saves = (fetcher: ReturnType<typeof vi.fn>) =>
    (fetcher.mock.calls as [string, RequestInit][]).filter(([url]) => url.includes('save-as-new'))
  const open = (
    respond: () => Response,
    after = slides('One', 'Two!', 'Three!'),
    next = () => Response.json({ semver: '1.0.3' }),
  ) => {
    mocks.spec = slides('One', 'Two', 'Three')
    mocks.getData.mockReturnValue({ spec: after } as never)
    const fetcher = vi.fn((url: string) =>
      Promise.resolve(
        url.includes('save-as-new')
          ? respond()
          : url.endsWith('/next-version')
            ? next()
            : Response.json({}),
      ),
    )
    vi.stubGlobal('fetch', fetcher)
    render(<LessonControls collection="deck-versions" deckPlanId={2} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    return fetcher
  }
  const saved = () => Response.json({ id: 3, adminUrl: '/new-version' })

  it.each([
    ['several slides', slides('One', 'Two!', 'Three!'), 'You changed slides 2 and 3. '],
    ['one slide', slides('One!', 'Two', 'Three'), 'You changed slide 1. '],
    ['no slide', slides('One', 'Two', 'Three'), ''],
    ['another number of slides', slides('One'), ''],
  ])('says what changed and the new number: %s', async (_name, after, changed) => {
    const fetcher = open(saved, after)
    const box = await saveBox()
    expect((await box.findByText(/This should make version/)).textContent).toBe(
      `${changed}This should make version 1.0.3.`,
    )
    expect(saves(fetcher)).toHaveLength(0)
  })

  it('asks for the number each time it opens, as a colleague can save in between', async () => {
    let next = '1.0.3'
    open(saved, undefined, () => Response.json({ semver: next }))
    await (await saveBox()).findByText(/This should make version 1\.0\.3\./)
    fireEvent.click((await saveBox()).getByRole('button', { name: 'Cancel' }))
    next = '1.0.4'
    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    await (await saveBox()).findByText(/This should make version 1\.0\.4\./)
  })

  it('names no number when the server does not give one', async () => {
    const fetcher = open(saved, undefined, () => Response.json({}, { status: 500 }))
    const box = await saveBox()
    await waitFor(() =>
      expect(fetcher.mock.calls.some(([url]) => url.endsWith('/next-version'))).toBe(true),
    )
    expect(box.getByText('You changed slides 2 and 3.')).toBeTruthy()
  })

  it('sends the tags and the note with the save', async () => {
    const fetcher = open(saved)
    const box = await saveBox()
    fireEvent.click(box.getByRole('button', { name: 'Mistake' }))
    fireEvent.click(box.getByRole('button', { name: 'Unclear' }))
    fireEvent.change(box.getByLabelText('Note (optional)'), { target: { value: ' Wrong unit. ' } })
    await confirmSaveBox()
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/new-version'))
    const body = saves(fetcher)[0]![1].body as FormData
    expect(body.getAll('changeTags')).toEqual(['mistake', 'unclear'])
    expect(body.get('changeNote')).toBe('Wrong unit.')
    expect(JSON.parse(String(body.get('data')))).not.toHaveProperty('changeTags')
  })

  it('saves without a reason, and then sends none', async () => {
    const fetcher = open(saved)
    await confirmSaveBox()
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/new-version'))
    const body = saves(fetcher)[0]![1].body as FormData
    expect(body.has('changeTags')).toBe(false)
    expect(body.has('changeNote')).toBe(false)
  })

  it('Cancel closes it with nothing saved and the edits kept', async () => {
    const fetcher = open(saved)
    fireEvent.click((await saveBox()).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(saves(fetcher)).toHaveLength(0)
    expect(mocks.setModified).not.toHaveBeenCalled()
    expect(mocks.prepareForSave).not.toHaveBeenCalled()
  })

  it('shows a refused save in the box, with the reason still chosen', async () => {
    open(() => Response.json({ errors: [{ message: 'Slide 2 is too full.' }] }, { status: 422 }))
    fireEvent.click((await saveBox()).getByRole('button', { name: 'Mistake' }))
    await confirmSaveBox()
    const box = await saveBox()
    expect((await box.findByRole('alert')).textContent).toContain('Slide 2 is too full.')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    const tag = box.getByRole('button', { name: 'Mistake' })
    expect(tag.getAttribute('aria-pressed')).toBe('true')
  })

  it('does not open over a form that cannot be saved', async () => {
    mocks.validateForm.mockResolvedValue(false)
    open(saved)
    expect((await screen.findByRole('alert')).textContent).toContain('Fix the following')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the lesson plan save box', () => {
  const lesson = (number: number, overview: string) => ({
    id: `row-${number}`,
    lessonId: `bio-10-1-${number}`,
    title: `Lesson ${number}`,
    overview,
    framework: [{ phase: 'Explain Phase', teacherMoves: 'Ask.' }],
  })
  const plan = {
    lessons: [1, 2, 3, 4].map((number) => lesson(number, 'Before')),
    finalExplanation: { instructions: 'Before' },
  }
  const open = (
    after: object,
    respond = () => Response.json({ id: 3, adminUrl: '/new-version' }),
  ) => {
    mocks.plan = plan
    mocks.getData.mockReturnValue({ ...plan, ...after } as never)
    const fetcher = vi.fn((url: string, _init?: RequestInit) =>
      Promise.resolve(
        url.includes('save-as-new')
          ? respond()
          : Response.json(url.endsWith('/next-version') ? { semver: '1.0.4' } : {}),
      ),
    )
    vi.stubGlobal('fetch', fetcher)
    render(<LessonControls />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as new version' }))
    return fetcher
  }
  const overviews = (count: number) =>
    plan.lessons.map((row, index) => (index < count ? { ...row, overview: 'After' } : row))

  it.each([
    [
      'a phase and a part of the plan',
      {
        lessons: plan.lessons.map((row, index) =>
          index === 2
            ? { ...row, framework: [{ phase: 'Explain Phase', teacherMoves: 'Ask twice.' }] }
            : row,
        ),
        finalExplanation: { instructions: 'After' },
      },
      'You changed Lesson 3 · Explain Phase and the final explanation. ',
    ],
    [
      'more than three parts',
      { lessons: overviews(4), finalExplanation: { instructions: 'After' } },
      'You changed Lesson 1 · Overview, Lesson 2 · Overview, Lesson 3 · Overview and 2 more. ',
    ],
    [
      'a copy of a lesson, put above it',
      { lessons: [{ ...plan.lessons[0]!, id: 'row-copy' }, ...plan.lessons] },
      'You changed Lesson 1. ',
    ],
    ['nothing it names', {}, ''],
  ])('says what changed and the new number: %s', async (_name, after, changed) => {
    const fetcher = open(after)
    const box = await saveBox()
    expect((await box.findByText(/This should make version/)).textContent).toBe(
      `${changed}This should make version 1.0.4.`,
    )
    expect(fetcher.mock.calls.some(([url]) => url.includes('save-as-new'))).toBe(false)
    expect(
      fetcher.mock.calls.some(([url]) => url === '/api/lesson-bundle-versions/1/next-version'),
    ).toBe(true)
  })

  // Two open dialogs both trap the Tab key, so only one may be there.
  it('steps aside for the warning about other documents, and comes back with the reason', async () => {
    const effects = [
      {
        reason: 'The order of lessons will change.',
        documents: [{ id: 5, collection: 'decks', title: 'Cells', lessonNumber: 1 }],
      },
    ]
    let answers = 0
    const fetcher = open({ lessons: overviews(1) }, () =>
      ++answers < 3
        ? Response.json({ effects, derivedConfirmation: 'signed' }, { status: 409 })
        : Response.json({ id: 3, adminUrl: '/new-version' }),
    )
    const box = await saveBox()
    fireEvent.click(box.getByRole('button', { name: 'Unclear' }))
    fireEvent.change(box.getByLabelText('Note (optional)'), { target: { value: 'Too vague.' } })
    await confirmSaveBox()
    const warning = { name: 'This save affects these documents' }
    await screen.findByRole('dialog', warning)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }))

    const again = await saveBox()
    expect(again.getByRole('button', { name: 'Unclear' }).getAttribute('aria-pressed')).toBe('true')
    expect((again.getByLabelText('Note (optional)') as HTMLTextAreaElement).value).toBe(
      'Too vague.',
    )
    await confirmSaveBox()
    await screen.findByRole('dialog', warning)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and save version' }))
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/new-version'))
    const body = fetcher.mock.calls.filter(([url]) => url.includes('save-as-new')).at(-1)![1]!
      .body as FormData
    expect(body.getAll('changeTags')).toEqual(['unclear'])
    expect(body.get('changeNote')).toBe('Too vague.')
    expect(body.get('derivedConfirmation')).toBe('signed')
  })
})

describe("a presentation's version history", () => {
  it('lists each version with why it was changed, and opens the others', async () => {
    mocks.search = ''
    render(
      <LessonControls
        collection="deck-versions"
        deckPlanId={2}
        versions={[
          {
            id: 3,
            semver: '1.0.2',
            createdAt: '2026-12-24T09:00:00Z',
            savedBy: 'Wanjiru Otieno',
            reasons: ['Mistake', 'Unclear'],
            reasonNote: 'The goals caption was wrong.',
          },
          { id: 1, semver: '1.0.0', createdAt: '2026-12-01T09:00:00Z', reasons: [] },
        ]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More ▾' }))
    fireEvent.click(screen.getByRole('button', { name: 'Version history' }))
    const history = within(await screen.findByRole('dialog', { name: 'Version history' }))
    const [edited, first] = history.getAllByRole('term').map((term) => term.parentElement!)
    expect(edited!.textContent).toBe(
      'Version 1.0.2Wanjiru Otieno · 24 Dec 2026Why: Mistake, UnclearNote: The goals caption was wrong.',
    )
    expect(first!.textContent).toBe('Version 1.0.0 (viewing)01 Dec 2026')
    expect(history.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/admin/collections/deck-versions/3',
    ])
  })

  it('opens the other versions in a new tab while editing, and in this tab while viewing', async () => {
    const versions = [
      { id: 3, semver: '1.0.2' },
      { id: 1, semver: '1.0.0' },
    ]
    const openLink = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'More ▾' }))
      fireEvent.click(screen.getByRole('button', { name: 'Version history' }))
      const dialog = await screen.findByRole('dialog', { name: 'Version history' })
      return within(dialog).getByRole('link', { name: /Version 1\.0\.2/ })
    }
    mocks.search = 'edit=1'
    render(<LessonControls collection="deck-versions" deckPlanId={2} versions={versions} />)
    const editing = await openLink()
    expect(editing.getAttribute('target')).toBe('_blank')
    expect(editing.getAttribute('rel')).toBe('noopener noreferrer')
    expect(editing.getAttribute('href')).toContain('/deck-versions/3')
    cleanup()

    mocks.search = ''
    render(<LessonControls collection="deck-versions" deckPlanId={2} versions={versions} />)
    const viewing = await openLink()
    expect(viewing.getAttribute('target')).toBeNull()
  })

  it('is offered while editing a presentation, and not for a lesson plan', () => {
    const versions = [{ id: 1, semver: '1.0.0' }]
    const offered = () => {
      const more = screen.queryByRole('button', { name: 'More ▾' })
      if (more) fireEvent.click(more)
      return screen.queryByRole('button', { name: 'Version history' }) !== null
    }
    render(<LessonControls collection="deck-versions" deckPlanId={2} versions={versions} />)
    expect(offered()).toBe(true)
    cleanup()
    mocks.search = ''
    render(<LessonControls versions={versions} />)
    expect(offered()).toBe(false)
  })
})
