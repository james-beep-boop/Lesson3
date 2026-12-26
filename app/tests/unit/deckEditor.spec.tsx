// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { useSyncExternalStore } from 'react'
import type { FormState, GroupFieldClientProps } from 'payload'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { load } from 'js-yaml'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { storeDeckSpec } from '@/decks/storage'
import { deckFormState } from '../helpers/deckFormState'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2 } from '../helpers/pilotV2Fixture'

// A small stand-in for Payload's form: one flat state that every hook reads and `setValue` writes.
const form = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const store = {
    state: {} as Record<string, { value?: unknown }>,
    user: null as unknown,
    disabled: false,
    /** What `useForm().getData()` returns: the whole form as data. */
    data: {} as Record<string, unknown>,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get: () => store.state,
    set(path: string, value: unknown) {
      store.state = { ...store.state, [path]: { ...store.state[path], value } }
      listeners.forEach((listener) => listener())
    },
    /** The form now holds other content (typing, or a reset to saved content). */
    replace(data: Record<string, unknown>) {
      store.data = data
      store.state = { ...store.state }
      listeners.forEach((listener) => listener())
    },
  }
  return store
})

vi.mock('@payloadcms/ui', () => ({
  useAllFormFields: () => [useSyncExternalStore(form.subscribe, form.get)],
  useField: ({ path }: { path: string }) => {
    const state = useSyncExternalStore(form.subscribe, form.get)
    return { value: state[path]?.value, setValue: (v: unknown) => form.set(path, v) }
  },
  useAuth: () => ({ user: form.user }),
  useDocumentInfo: () => ({ id: 41, savedDocumentData: { subjectGrade: 7 } }),
  useForm: () => ({ getData: () => form.data }),
  useFormInitializing: () => false,
  useWatchForm: () => ({ disabled: form.disabled }),
}))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('planVersion=12') }))

import DeckEditor from '@/components/DeckEditor'

const spec = pilotDeckSpec()
const teacher = { id: 1, assignments: [{ subjectGrade: 7, role: 'editor' }] }
const administrator = { id: 2, assignments: [{ subjectGrade: 7, role: 'subjectAdmin' }] }

beforeEach(() => {
  form.state = deckFormState(storeDeckSpec(spec)) as FormState
  form.user = teacher
  form.disabled = false
  form.data = { spec: { lesson_title_short: 'Form data' } }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Answer the editor's question whether notes for later are on; `rest` answers every other request. */
const stubFetch = (rest: () => Promise<Response>, forumEnabled = false) =>
  vi.stubGlobal('fetch', (...args: [string, RequestInit]) =>
    args[0] === '/api/discussion-topics/nav-state'
      ? Promise.resolve(Response.json({ forumEnabled }))
      : (rest as (...args: [string, RequestInit]) => Promise<Response>)(...args),
  )

const editor = () => render(<DeckEditor {...({ path: 'spec' } as GroupFieldClientProps)} />)
const list = () => within(screen.getByRole('navigation', { name: 'Slide list' }))
const thumbnail = (index: number) =>
  list().getAllByRole('button')[index + 1]!.querySelector<HTMLElement>('.slide-editor__thumb')!

it('lists About this lesson and then every slide by number and title', () => {
  editor()
  const entries = list().getAllByRole('button')
  const names = ['About this lesson', ...spec.slides.map((slide, i) => `${i + 1} · ${slide.title}`)]
  expect(entries).toEqual(names.map((name) => list().getByRole('button', { name })))
  expect(entries[0]).toHaveProperty('ariaCurrent', 'true')
  expect(screen.getByRole('heading', { name: 'About this lesson' })).toBeTruthy()
  const title = within(screen.getByRole('group', { name: 'Title' })).getByLabelText('Title')
  expect((title as HTMLTextAreaElement).value).toBe(spec.lesson_title_short)
})

it('lets a teacher with editing access change the caption beneath the goals', () => {
  const caption = 'Keep the equipment dry.'
  form.state = deckFormState(storeDeckSpec({ ...spec, goals_caption: caption }))
  editor()

  const goals = within(screen.getByRole('group', { name: 'Goals' }))
  const fields = goals.getAllByRole('textbox')
  expect(fields.map((field) => (field as HTMLTextAreaElement).value)).toEqual([
    ...spec.goals,
    caption,
  ])
  fireEvent.change(goals.getByLabelText('Goals caption'), {
    target: { value: 'Keep all equipment dry.' },
  })
  expect(form.state['spec.goals_caption']?.value).toBe('Keep all equipment dry.')
})

it('shows no cover for a title slide without a picture, and the cue and vectors as fixed', () => {
  editor()
  expect(within(screen.getByRole('group', { name: 'Cover' })).getByRole('textbox')).toBeTruthy()
  expect(screen.queryByText('Omit art')).toBeNull()
  fireEvent.click(list().getByRole('button', { name: `2 · ${spec.slides[1]!.title}` }))
  expect(screen.queryByText('Where the task is printed')).toBeNull()
  cleanup()

  const stored = storeDeckSpec({
    ...spec,
    hero: { omit_art: true },
    slides: spec.slides.map((slide, index) =>
      index === 1
        ? {
            ...slide,
            materials_cue: 'Task GS12 is in the Student Materials document.',
            blocks: slide.blocks.map((block, b) =>
              b ? block : { ...block, vectors: [{ name: 'KW', rows: ['−6', '5'] }] },
            ),
          }
        : slide,
    ),
  })
  // The empty columns come back as null.
  Object.assign(stored.hero as object, { art_id: null, alt: null, icon: null })
  form.state = deckFormState(stored) as FormState
  editor()
  expect(screen.queryByRole('group', { name: 'Cover' })).toBeNull()
  expect(screen.getByTestId('quick-preview').textContent).toContain(spec.lesson_title_short)
  expect(screen.getByTestId('quick-preview').querySelector('img')).toBeNull()

  fireEvent.click(list().getByRole('button', { name: `2 · ${spec.slides[1]!.title}` }))
  const locked = (name: RegExp) => screen.getByText(name).nextElementSibling?.textContent
  expect(locked(/^Where the task is printed$/)).toBe(
    'Task GS12 is in the Student Materials document.',
  )
  expect(locked(/Column vector · Name$/)).toBe('KW')
  expect(locked(/Column vector · Row 2$/)).toBe('5')
})

it('draws the builder’s phase colours on thumbnails and in the quick preview', () => {
  const { phases } = load(
    readFileSync(resolve('src/decks/vendor/config/deck_generation.yaml'), 'utf8'),
  ) as { phases: Record<string, { hex: string }> }
  editor()
  expect(thumbnail(-1).style.borderTopColor).toBe('')
  expect(thumbnail(-1).textContent).toContain(spec.lesson_title_short)
  expect(screen.getByTestId('quick-preview').style.borderTopColor).toBe('')
  for (const [phase, { hex }] of Object.entries(phases)) {
    const index = spec.slides.findIndex((slide) => slide.phase === phase)
    const colour = document.createElement('span').style
    colour.borderTopColor = `#${hex}`
    expect(thumbnail(index).style.borderTopColor).toBe(colour.borderTopColor)
    fireEvent.click(list().getAllByRole('button')[index + 1]!)
    expect(screen.getByTestId('quick-preview').style.borderTopColor).toBe(colour.borderTopColor)
  }
})

it('marks both parts of a check for understanding with a STOP badge', () => {
  form.state = deckFormState(storeDeckSpec(pilotV2[9].spec)) as FormState
  editor()
  expect(thumbnail(5).textContent).not.toContain('STOP')
  expect(thumbnail(6).textContent).toContain('STOP')
  expect(thumbnail(7).textContent).toContain('STOP')
})

it('shows only the selected slide, its words to edit and its structure locked, with no add, remove or move control', () => {
  editor()
  fireEvent.click(list().getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }))
  expect(screen.getByRole('heading', { name: `Slide 3 · ${spec.slides[2]!.title}` })).toBeTruthy()
  const onSlide = within(screen.getByRole('group', { name: 'On the slide' }))
  const notes = within(screen.getByRole('group', { name: 'Speaker notes' }))
  expect(onSlide.getByLabelText('Title').id).toBe('field-spec__slides__2__title')
  expect(notes.getByLabelText('Say 1').id).toBe('field-spec__slides__2__notes__say__0__value')
  expect(document.querySelector('#field-spec__slides__0__title')).toBeNull()
  // Phase and minutes are values to read, not controls, for a teacher with editing access.
  const locked = within(screen.getAllByRole('definition')[0]!.closest('dl')!)
  expect(locked.getByText('Phase')).toBeTruthy()
  expect(locked.getByText(spec.slides[2]!.phase)).toBeTruthy()
  expect(document.querySelector('#field-spec__slides__2__minutes')).toBeNull()
  const buttons = screen.getAllByRole('button').filter((button) => !button.closest('nav'))
  expect(buttons.map((button) => button.textContent)).toEqual(['Show real slide'])
})

it('lets an administrator change minutes and answer keys', () => {
  form.user = administrator
  editor()
  fireEvent.click(list().getByRole('button', { name: `2 · ${spec.slides[1]!.title}` }))
  expect(screen.getByLabelText('Minutes')).toHaveProperty('value', String(spec.slides[1]!.minutes))
  expect(screen.getByLabelText('Answer key')).toBeTruthy()
  expect(document.querySelector('#field-spec__slides__1__phase')).toBeNull()
})

it('shows a slide as text while the shared form is locked and lets Edit unlock it', () => {
  form.user = administrator
  form.disabled = true
  const { container, rerender } = editor()
  const slide = spec.slides[1]!
  fireEvent.click(list().getByRole('button', { name: `2 · ${slide.title}` }))
  const onSlide = within(screen.getByRole('group', { name: 'On the slide' }))
  expect(onSlide.getByText(slide.title)).toBeTruthy()
  expect(onSlide.getByText(String(slide.minutes))).toBeTruthy()
  expect(container.querySelector('textarea, input')).toBeNull()
  expect(screen.getByRole('button', { name: 'Show real slide' })).toBeTruthy()

  form.disabled = false
  rerender(<DeckEditor {...({ path: 'spec' } as GroupFieldClientProps)} />)
  expect(onSlide.getByLabelText('Title')).toHaveProperty('value', slide.title)
  expect(onSlide.getByLabelText('Minutes')).toHaveProperty('value', String(slide.minutes))
})

it('hides the unit and lesson IDs even when they are present in the form state', () => {
  const unitId = 'ARES-U-ABCDEF01'
  const lessonId = 'ARES-L-ABCDEF01'
  form.user = administrator
  form.state = deckFormState(storeDeckSpec({ ...spec, unitId, lessonId }))
  expect(form.state['spec.unitId']?.value).toBe(unitId)
  expect(form.state['spec.lessonId']?.value).toBe(lessonId)
  const { container } = editor()
  expect(container.textContent).not.toMatch(/unitId|lessonId|ARES-[UL]-ABCDEF01/i)
  expect(container.querySelector('[id$="unitId"], [id$="lessonId"]')).toBeNull()
})

it("shows a CFU slide's question, options and answer as locked values and in the quick preview (issue 718)", () => {
  const ninth = structuredClone(pilotV2[9].spec)
  const check = ninth.slides[6]!.cfu!
  form.state = deckFormState(storeDeckSpec(ninth)) as FormState
  for (const user of [teacher, administrator]) {
    form.user = user
    editor()
    fireEvent.click(list().getByRole('button', { name: `7 · ${ninth.slides[6]!.title}` }))
    const cfu = screen.getByRole('group', { name: 'Check for understanding' })
    const locked = within(cfu.querySelector<HTMLElement>('dl[aria-label="Fixed by ARES"]')!)
    expect(locked.getByText(check.question)).toBeTruthy()
    for (const option of check.options) expect(locked.getByText(option)).toBeTruthy()
    expect(locked.getByText('Option D')).toBeTruthy()
    expect(locked.getByText('Correct answer').nextSibling?.textContent).toBe('B')
    expect(cfu.querySelector('textarea, input, select')).toBeNull()
    const preview = screen.getByTestId('quick-preview')
    expect(preview.textContent).toContain(check.question)
    for (const option of check.options) expect(preview.textContent).toContain(option)
    // LOOK FOR holds part 1's answer key: a box for an administrator only. DO is everyone's.
    const lookFor = '#field-spec__slides__6__notes__ordered__2__items__0__value'
    expect(document.querySelector(lookFor) == null).toBe(user === teacher)
    expect(
      document.querySelector('#field-spec__slides__6__notes__ordered__1__items__0__value'),
    ).not.toBeNull()
    cleanup()
  }
})

it('writes edits to the form and updates the thumbnail and quick preview after the same pause', () => {
  vi.useFakeTimers()
  editor()
  fireEvent.click(list().getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }))
  const preview = screen.getByTestId('quick-preview')
  expect(preview.textContent).toContain(spec.slides[2]!.title)
  expect(thumbnail(2).textContent).toContain(spec.slides[2]!.title)

  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A typed title' } })
  expect(form.state['spec.slides.2.title']?.value).toBe('A typed title')
  expect(list().getByRole('button', { name: '3 · A typed title' })).toBeTruthy()
  act(() => {
    vi.advanceTimersByTime(249)
  })
  expect(preview.textContent).not.toContain('A typed title')
  expect(thumbnail(2).textContent).not.toContain('A typed title')
  act(() => {
    vi.advanceTimersByTime(1)
  })
  expect(preview.textContent).toContain('A typed title')
  expect(thumbnail(2).textContent).toContain('A typed title')

  fireEvent.change(screen.getByLabelText('Say 1'), { target: { value: 'A new note' } })
  expect(form.state['spec.slides.2.notes.say.0.value']?.value).toBe('A new note')
})

it('shows the words of builder text without its icon name, and keeps the icon name', () => {
  editor()
  fireEvent.click(list().getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }))
  const item = screen.getByLabelText('Block 1 · Item 1') as HTMLTextAreaElement
  const stored = String(form.state['spec.slides.2.blocks.0.items.0.value']?.value)
  const [icon] = /^\s*[a-z0-9_]+\s*::\s*/i.exec(stored)!
  expect(item.value).toBe(stored.slice(icon.length))
  fireEvent.change(item, { target: { value: 'Turn to the person beside you' } })
  expect(form.state['spec.slides.2.blocks.0.items.0.value']?.value).toBe(
    `${icon}Turn to the person beside you`,
  )
})

it('keeps a minutes box a number box while it is cleared and retyped', () => {
  form.user = administrator
  editor()
  fireEvent.click(list().getByRole('button', { name: `2 · ${spec.slides[1]!.title}` }))
  const minutes = screen.getByLabelText('Minutes') as HTMLInputElement
  expect(minutes.type).toBe('number')
  fireEvent.change(minutes, { target: { value: '' } })
  expect(form.state['spec.slides.1.minutes']?.value).toBeNull()
  expect(screen.getByLabelText('Minutes')).toBe(minutes)
  expect(minutes.type).toBe('number')
  fireEvent.change(minutes, { target: { value: '12' } })
  expect(form.state['spec.slides.1.minutes']?.value).toBe(12)
})

it('shows text before :: as words unless it is a catalogued icon in a field the builder reads icons in', () => {
  // Slide 10's columns hold "Heading :: text"; the heading is words to edit, not an icon.
  const column = 'spec.slides.9.blocks.0.items.0.value'
  const heading = String(form.state[column]?.value)
  expect(heading).toMatch(/^Yellow :: /)
  form.set('spec.slides.2.blocks.0.items.1.value', 'Claim :: Which cell is it?')
  form.set('spec.slides.1.blocks.0.text', 'people :: Talk to your partner')
  editor()

  fireEvent.click(list().getByRole('button', { name: `10 · ${spec.slides[9]!.title}` }))
  const columnBox = screen.getByLabelText('Block 1 · Item 1') as HTMLTextAreaElement
  expect(columnBox.value).toBe(heading)
  fireEvent.change(columnBox, { target: { value: 'Claim :: Which cell is it?' } })
  expect(form.state[column]?.value).toBe('Claim :: Which cell is it?')

  fireEvent.click(list().getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }))
  expect((screen.getByLabelText('Block 1 · Item 2') as HTMLTextAreaElement).value).toBe(
    'Claim :: Which cell is it?',
  )
  // A text block is not read for icons, so a catalogued name there is words too.
  fireEvent.click(list().getByRole('button', { name: `2 · ${spec.slides[1]!.title}` }))
  expect((screen.getByLabelText('Block 1 · Text') as HTMLTextAreaElement).value).toBe(
    'people :: Talk to your partner',
  )
})

it('draws "- " lines in block text as bullets in the quick preview', () => {
  vi.useFakeTimers()
  editor()
  fireEvent.click(list().getByRole('button', { name: `2 · ${spec.slides[1]!.title}` }))
  fireEvent.change(screen.getByLabelText('Block 1 · Text'), {
    target: { value: 'Look closely.\n- Observe the shape\n- Label the cell' },
  })
  act(() => {
    vi.advanceTimersByTime(300)
  })
  const preview = screen.getByTestId('quick-preview')
  const items = within(preview)
    .getAllByRole('listitem')
    .map((item) => item.textContent)
  expect(items).toEqual(expect.arrayContaining(['Observe the shape', 'Label the cell']))
  expect(within(preview).getByText('Look closely.').tagName).toBe('P')
  expect(preview.textContent).not.toContain('- Observe')
})

it('shows the real slide with the builder messages while it builds and goes back to the quick preview', async () => {
  let answer: (response: Response) => void = () => {}
  const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
  stubFetch(fetchMock)
  const created = vi.fn(() => 'blob:real-slide')
  const revoked = vi.fn()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }))
  editor()
  fireEvent.click(list().getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }))
  fireEvent.click(screen.getByRole('button', { name: 'Show real slide' }))
  expect(screen.getByRole('status').textContent).toBe('Building the real slide…')
  expect(screen.queryByTestId('quick-preview')).toBeNull()

  const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit]
  expect(url).toBe('/api/deck-versions/41/real-slide?slide=2&planVersion=12')
  expect(JSON.parse(String((init.body as FormData).get('data')))).toEqual({
    spec: { lesson_title_short: 'Form data' },
  })
  const tooLong = 'Slide 3 · A title: The title is too long for two lines.'
  await act(async () =>
    answer(
      new Response(
        JSON.stringify({
          pdf: btoa('%PDF-1.7'),
          errors: [
            { text: tooLong, plain: true },
            { text: 'odd builder text', plain: false },
          ],
          warnings: [],
        }),
      ),
    ),
  )
  expect(screen.getByRole('alert').textContent).toContain(tooLong)
  const other = screen.getByText('Other notes from the builder').parentElement!
  expect(other.textContent).toContain('odd builder text')
  // No <object>: the admin CSP (object-src 'none') would block it. The page opens in a new tab.
  expect(screen.getByTestId('real-slide').querySelector('object, embed, iframe')).toBeNull()
  const open = screen.getByRole('link', { name: 'Open the real slide, opens in a new tab' })
  expect(open.getAttribute('href')).toBe('blob:real-slide')
  expect(open.getAttribute('target')).toBe('_blank')
  // The new tab shows the bytes the endpoint sent, as a PDF.
  const [blob] = created.mock.calls[0] as unknown as [Blob]
  expect(blob.type).toBe('application/pdf')
  const bytes = await new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(blob)
  })
  expect(bytes).toBe('%PDF-1.7')

  fireEvent.click(screen.getByRole('button', { name: 'Back to quick preview' }))
  expect(screen.getByTestId('quick-preview').textContent).toContain(spec.slides[2]!.title)
  expect(revoked).toHaveBeenCalledWith('blob:real-slide')
})

it('drops the real slide, and a build still running, once the form holds other content', async () => {
  const answers: ((response: Response) => void)[] = []
  stubFetch(() => new Promise<Response>((resolve) => answers.push(resolve)))
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL() {} }),
  )
  const tooLong = 'Slide 1 · Edited: The title is too long for two lines.'
  const built = () =>
    new Response(
      JSON.stringify({
        pdf: btoa('%PDF-1.7'),
        errors: [{ text: tooLong, plain: true }],
        warnings: [],
      }),
    )
  const edited = { spec: { lesson_title_short: 'Edited' } }
  const saved = { spec: { lesson_title_short: 'Saved' } }
  vi.useFakeTimers()
  form.data = edited
  editor()
  const show = () => fireEvent.click(screen.getByRole('button', { name: 'Show real slide' }))
  /** The form holds `data`, and the preview has caught up with it. */
  const holds = (data: Record<string, unknown>) =>
    act(() => {
      form.replace(data)
      vi.runOnlyPendingTimers()
    })

  // Discard changes or Save as draft puts the saved content back: the real slide goes.
  show()
  await act(async () => answers[0]!(built()))
  expect(screen.getByTestId('real-slide')).toBeTruthy()
  holds(saved)
  expect(screen.queryByTestId('real-slide')).toBeNull()
  expect(screen.queryByText(tooLong)).toBeNull()
  expect(screen.getByTestId('quick-preview')).toBeTruthy()

  // A draft restored while the slide builds: the build's answer is dropped.
  show()
  expect(screen.getByRole('status').textContent).toBe('Building the real slide…')
  holds(edited)
  expect(screen.getByTestId('quick-preview')).toBeTruthy()
  await act(async () => answers[1]!(built()))
  expect(screen.queryByTestId('real-slide')).toBeNull()
  expect(screen.queryByText(tooLong)).toBeNull()

  // Typing that changes the content drops it too; a form that still holds what was built keeps it.
  show()
  await act(async () => answers[2]!(built()))
  holds({ ...edited })
  expect(screen.getByTestId('real-slide')).toBeTruthy()
  holds({ spec: { lesson_title_short: 'Edited more' } })
  expect(screen.queryByTestId('real-slide')).toBeNull()
})

it('says why the real slide could not be built', async () => {
  stubFetch(async () =>
    Response.json(
      { errors: [{ message: 'Downloads are busy. Try again in a moment.' }] },
      { status: 503 },
    ),
  )
  editor()
  fireEvent.click(screen.getByRole('button', { name: 'Show real slide' }))
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Downloads are busy. Try again in a moment.',
  )
  expect(screen.getByRole('button', { name: 'Back to quick preview' })).toBeTruthy()
})

it('offers no real slide to a teacher without editing access', () => {
  form.user = { id: 3, assignments: [] }
  editor()
  expect(screen.queryByRole('button', { name: 'Show real slide' })).toBeNull()
  expect(screen.getByTestId('quick-preview')).toBeTruthy()
})

it('makes a note for later on the slide shown, without editing access', async () => {
  form.user = { id: 3, assignments: [] }
  const post = vi.fn(async () => Response.json({ doc: { id: 1 } }, { status: 201 }))
  stubFetch(post, true)
  editor()
  await act(async () => {})
  // "About this presentation" is not a slide.
  expect(screen.queryByRole('button', { name: 'Note for later' })).toBeNull()
  fireEvent.click(list().getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }))
  fireEvent.click(screen.getByRole('button', { name: 'Note for later' }))
  fireEvent.click(screen.getByRole('button', { name: 'Unclear' }))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })))
  const [url, init] = post.mock.calls[0]! as unknown as [string, RequestInit]
  expect(url).toBe('/api/feedback-notes')
  expect(JSON.parse(String(init.body))).toEqual({
    refDeckVersion: 41,
    refSlide: 3,
    tags: ['unclear'],
    text: '',
    clientNoteId: expect.stringMatching(/^[A-Za-z0-9-]{16,64}$/),
  })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('Note saved.')
  expect(screen.getByTestId('quick-preview').textContent).toContain(spec.slides[2]!.title)
})

it('offers no note for later while discussions are off', async () => {
  stubFetch(async () => Response.json({}), false)
  editor()
  await act(async () => {})
  fireEvent.click(list().getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }))
  expect(screen.queryByRole('button', { name: 'Note for later' })).toBeNull()
})
