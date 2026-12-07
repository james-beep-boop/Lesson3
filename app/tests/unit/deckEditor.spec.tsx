// @vitest-environment jsdom
import React, { useSyncExternalStore } from 'react'
import type { FormState, GroupFieldClientProps } from 'payload'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { storeDeckSpec } from '@/decks/storage'
import { deckFormState } from '../helpers/deckFormState'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

// A small stand-in for Payload's form: one flat state that every hook reads and `setValue` writes.
const form = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const store = {
    state: {} as Record<string, { value?: unknown }>,
    user: null as unknown,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get: () => store.state,
    set(path: string, value: unknown) {
      store.state = { ...store.state, [path]: { ...store.state[path], value } }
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
  useDocumentInfo: () => ({ savedDocumentData: { subjectGrade: 7 } }),
}))

import DeckEditor from '@/components/DeckEditor'

const spec = pilotDeckSpec()
const teacher = { id: 1, assignments: [{ subjectGrade: 7, role: 'editor' }] }
const administrator = { id: 2, assignments: [{ subjectGrade: 7, role: 'subjectAdmin' }] }

beforeEach(() => {
  form.state = deckFormState(storeDeckSpec(spec)) as FormState
  form.user = teacher
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const editor = () => render(<DeckEditor {...({ path: 'spec' } as GroupFieldClientProps)} />)
const list = () => within(screen.getByRole('navigation', { name: 'Slide list' }))

it('lists Deck-wide and then every slide by number and title', () => {
  editor()
  const entries = list().getAllByRole('button')
  expect(entries.map((entry) => entry.textContent)).toEqual([
    'Deck-wide',
    ...spec.slides.map((slide, index) => `${index + 1} · ${slide.title}`),
  ])
  expect(entries[0]).toHaveProperty('ariaCurrent', 'true')
  expect(screen.getByRole('heading', { name: 'Deck-wide' })).toBeTruthy()
  const title = within(screen.getByRole('group', { name: 'Title' })).getByLabelText('Title')
  expect((title as HTMLTextAreaElement).value).toBe(spec.lesson_title_short)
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
  expect(buttons).toEqual([])
})

it('lets an administrator change minutes and answer keys', () => {
  form.user = administrator
  editor()
  fireEvent.click(list().getByRole('button', { name: `2 · ${spec.slides[1]!.title}` }))
  expect(screen.getByLabelText('Minutes')).toHaveProperty('value', String(spec.slides[1]!.minutes))
  expect(screen.getByLabelText('Answer key')).toBeTruthy()
  expect(document.querySelector('#field-spec__slides__1__phase')).toBeNull()
})

it('writes a typed note to the form and updates the quick preview after a pause', () => {
  vi.useFakeTimers()
  editor()
  fireEvent.click(list().getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }))
  const preview = screen.getByTestId('quick-preview')
  expect(preview.textContent).toContain(spec.slides[2]!.title)

  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A typed title' } })
  expect(form.state['spec.slides.2.title']?.value).toBe('A typed title')
  expect(list().getByRole('button', { name: '3 · A typed title' })).toBeTruthy()
  expect(preview.textContent).not.toContain('A typed title')
  act(() => {
    vi.advanceTimersByTime(300)
  })
  expect(preview.textContent).toContain('A typed title')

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
