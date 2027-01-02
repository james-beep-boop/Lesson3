// @vitest-environment jsdom
/** The note box, the list's rows and the composer it fills in (issue 1194). */
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

import { DISCUSSION_READ_EVENT } from '../../src/components/AppNav/NavigationFreshness'
import DeleteNote from '../../src/components/Discussions/DeleteNote'
import NoteForLater from '../../src/components/Discussions/NoteForLater'
import NotesForLater from '../../src/components/Discussions/NotesForLater'
import TopicComposer from '../../src/components/Discussions/TopicComposer'
import { POST_HINT } from '../../src/components/Discussions/ComposerParts'
import { writtenForLine, type WrittenFor } from '../../src/lib/discussionText'
import type { NoteView } from '../../src/lib/feedbackNotePages'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const stubFetch = (...answers: (() => Promise<Response>)[]) => {
  const fetchMock = vi.fn((_url: string, _init: RequestInit) => answers.shift()!())
  vi.stubGlobal('fetch', fetchMock)
  return {
    fetchMock,
    sent: (call: number) => JSON.parse(String(fetchMock.mock.calls[call]![1].body)),
  }
}
const savedAs = (id: number) => async () => Response.json({ doc: { id } }, { status: 201 })
const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
const write = (text: string) =>
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: text } })

const lesson = (waiting: number[]) => (
  <NoteForLater target={{ refVersion: 20, refLesson: 3 }} about="Lesson 3" waiting={waiting} />
)
const onLesson = (waiting: number[]) => render(lesson(waiting))

it('saves a note on the lesson, adds it to the count and gives the next box a new key', async () => {
  const { sent } = stubFetch(savedAs(11), savedAs(12))
  const navAsked = vi.fn()
  window.addEventListener(DISCUSSION_READ_EVENT, navAsked, { once: true })
  onLesson([10])
  expect(screen.getByRole('link', { name: 'You have 1 note on this lesson' })).toBeTruthy()
  await press('Note for later')
  expect(
    screen.getByText("Only you can see these notes. They stay on this school's server."),
  ).toBeTruthy()
  expect(screen.getByText("Please don't write learners' names or ID numbers.")).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true)
  write('Needs a warm-up')
  await press('Save')
  // The number beside Discuss is read again.
  expect(navAsked).toHaveBeenCalledOnce()
  expect(sent(0)).toMatchObject({ refVersion: 20, refLesson: 3, text: 'Needs a warm-up' })
  expect(screen.queryByRole('dialog')).toBeNull()
  const link = screen.getByRole('link', { name: 'You have 2 notes on this lesson' })
  expect(link.getAttribute('href')).toBe('/discuss#notes-for-later')

  await press('Note for later')
  await press('Idea')
  await press('Save')
  expect(sent(1)).toMatchObject({ tags: ['idea'], text: '' })
  expect(sent(1).clientNoteId).not.toBe(sent(0).clientNoteId)
})

it('after a lost answer the note is locked and Try again sends it under the same key', async () => {
  const { sent } = stubFetch(() => Promise.reject(new TypeError('Failed to fetch')), savedAs(11))
  onLesson([])
  await press('Note for later')
  write('Too long for one lesson')
  await press('Save')
  expect(screen.getByRole('alert').textContent).toMatch(/can't reach the server/i)
  expect(screen.getByLabelText('Note')).toHaveProperty('readOnly', true)
  await press('Try again')
  expect(sent(1)).toEqual(sent(0))
  expect(screen.queryByRole('dialog')).toBeNull()
})

const link = () => screen.queryByRole('link')?.textContent ?? null

it('counts a saved note once when the page refreshes, and not at all once it is gone', async () => {
  stubFetch(savedAs(11), savedAs(12))
  const { rerender } = onLesson([])
  await press('Note for later')
  await press('Idea')
  await press('Save')
  expect(link()).toBe('You have 1 note on this lesson')
  // Make Official refreshes the page: the server's list now has the note too.
  rerender(lesson([11]))
  expect(link()).toBe('You have 1 note on this lesson')
  await press('Note for later')
  await press('Idea')
  await press('Save')
  expect(link()).toBe('You have 2 notes on this lesson')
  // Both were posted or deleted in another tab, then the page refreshed.
  rerender(lesson([]))
  expect(link()).toBeNull()
})

it('counts a note once when the page refreshed between a lost answer and Try again', async () => {
  stubFetch(() => Promise.reject(new TypeError('Failed to fetch')), savedAs(11))
  const { rerender } = onLesson([])
  await press('Note for later')
  await press('Idea')
  await press('Save')
  rerender(lesson([11]))
  await press('Try again')
  expect(link()).toBe('You have 1 note on this lesson')
})

it('shows why a note was refused and keeps the text to edit', async () => {
  const message = 'You have 200 notes waiting. Post or delete some first.'
  stubFetch(async () => Response.json({ errors: [{ message }] }, { status: 400 }))
  onLesson([])
  await press('Note for later')
  write('One more')
  await press('Save')
  expect(screen.getByRole('alert').textContent).toBe(message)
  expect(screen.getByLabelText('Note')).toMatchObject({ value: 'One more', readOnly: false })
})

const note = (extra: Partial<NoteView>): NoteView => ({
  id: 1,
  text: 'Needs a warm-up',
  writtenAt: '2026-12-01T08:00:00Z',
  reference: { label: 'Cells · v1.0.4', lessonHref: null, compareHref: null },
  about: 'Lesson 3 · Mistake',
  original: null,
  posted: false,
  topicId: null,
  ...extra,
})

it('asks for the waiting notes to be reviewed, and not when only posted ones are left', () => {
  const box = (waiting: number) => {
    const { container, unmount } = render(
      <NotesForLater
        waiting={Array.from({ length: waiting }, (_, i) => note({ id: i + 1 }))}
        posted={[note({ id: 9, posted: true })]}
      />,
    )
    const text = container.querySelector('.disc-notice')?.textContent
    unmount()
    return text
  }
  expect(box(3)).toBe(
    'You have 3 notes to review. Add what is missing, then post the useful ones. Delete the rest. Only you can see a note until you post it.',
  )
  expect(box(1)).toBe(
    'You have 1 note to review. Add what is missing, then post it if it is useful, or delete it. Only you can see it until you post it.',
  )
  expect(box(0)).toBeUndefined()
})

it('lists waiting notes to post, and posted ones with their discussion', () => {
  const { container } = render(
    <NotesForLater
      waiting={[note({})]}
      posted={[note({ id: 2, posted: true, topicId: 12 }), note({ id: 3, posted: true })]}
    />,
  )
  expect(screen.getByText('Notes for later (1)')).toBeTruthy()
  expect(container.textContent).toContain('Lesson 3 · Mistake')
  const post = screen.getAllByRole('link', { name: 'Post to forum' })
  expect(post.map((link) => link.getAttribute('href'))).toEqual(['/discuss/new?note=1'])
  expect(screen.getAllByText('Posted')).toHaveLength(2)
  // `hidden`: the posted notes start folded away.
  const links = screen.getAllByRole('link', { name: 'Open the discussion', hidden: true })
  expect(links.map((link) => link.getAttribute('href'))).toEqual(['/discuss/12'])

  cleanup()
  expect(render(<NotesForLater waiting={[]} posted={[]} />).container.innerHTML).toBe('')
})

it.each([200, 404])('deletes only after the confirmation; %i means it is gone', async (status) => {
  const { fetchMock } = stubFetch(async () => Response.json({}, { status }))
  render(<DeleteNote id={4} posted={false} />)
  await press('Delete')
  expect(fetchMock).not.toHaveBeenCalled()
  const confirm = screen.getByRole('dialog', { name: 'Delete this note' })
  await act(async () => {
    fireEvent.click([...confirm.querySelectorAll('button')].at(-1)!)
  })
  expect(fetchMock.mock.calls[0]![0]).toBe('/api/feedback-notes/4')
  expect(fetchMock.mock.calls[0]![1].method).toBe('DELETE')
  expect(router.refresh).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('posting a note starts from its text and sends its id with the topic', async () => {
  const { sent } = stubFetch(async () => Response.json({ doc: { id: 12 } }, { status: 201 }))
  render(
    <TopicComposer
      authorId={7}
      initialReference={{
        versionId: 40,
        label: 'Cells',
        presentation: true,
        slides: ['1 · Start', '2 · Root hair'],
        slide: 2,
        tags: ['unclear'],
      }}
      note={{ id: 9, text: 'Hard to read', tags: ['unclear'] }}
    />,
  )
  expect(screen.getByLabelText('Post')).toHaveProperty('value', 'Hard to read')
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Root hair slide' } })
  await press('Post')
  expect(sent(0)).toMatchObject({
    noteId: 9,
    title: 'Root hair slide',
    body: 'Hard to read',
    refDeckVersion: 40,
    refSlide: 2,
    tags: ['unclear'],
  })
})

describe('the form opened from a note written for a slide (issue 1478)', () => {
  const HINT = 'This is your note. Say what happened in class and what would make it better.'
  const LINE = 'Written for slide 8 of version 1.0.4'
  const open = (original: WrittenFor = { originalSlide: 8, originalVersionLabel: '1.0.4' }) => {
    const { sent } = stubFetch(async () => Response.json({ doc: { id: 12 } }, { status: 201 }))
    render(
      <TopicComposer
        authorId={7}
        initialReference={{
          versionId: 20,
          label: 'Cells · v1.0.0',
          lessons: [
            { number: 1, title: 'Cells' },
            { number: 2, title: 'Tissues' },
          ],
          lesson: 1,
        }}
        note={{ id: 9, text: 'Too much text', tags: [], ...original }}
      />,
    )
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A busy slide' } })
    return sent
  }

  it('asks for more above the usual hint, for every note and only for a note', () => {
    open({})
    const describedBy = screen.getByLabelText('Post').getAttribute('aria-describedby')!
    expect(document.getElementById(describedBy)!.textContent).toBe(HINT + POST_HINT)
    expect(screen.queryByText(/^Written for/)).toBeNull()
    cleanup()
    render(<TopicComposer authorId={7} initialReference={null} />)
    expect(screen.getByText(POST_HINT)).toBeTruthy()
    expect(screen.queryByText(HINT, { exact: false })).toBeNull()
  })

  it('shows the slide as the note does, and sends neither the slide nor a removal', async () => {
    const sent = open()
    expect(screen.getByText(LINE)).toBeTruthy()
    expect(screen.getByText('The slide you were on when you wrote the note.')).toBeTruthy()
    await press('Post')
    expect(sent(0)).toMatchObject({ noteId: 9, refVersion: 20, refLesson: 1 })
    for (const field of ['withoutOriginalSlide', 'originalSlide', 'originalVersionLabel']) {
      expect(sent(0)).not.toHaveProperty(field)
    }
  })

  it('Remove takes the line away and tells the server', async () => {
    const sent = open({ originalSlide: 8 })
    await press('Remove: Written for slide 8')
    expect(screen.queryByText(/^Written for/)).toBeNull()
    await press('Post')
    expect(sent(0)).toMatchObject({ noteId: 9, refLesson: 1, withoutOriginalSlide: true })
  })

  it('goes away when the teacher changes the lesson', () => {
    open()
    fireEvent.change(screen.getByLabelText('Which lesson?'), { target: { value: '2' } })
    expect(screen.queryByText(LINE)).toBeNull()
  })

  it('goes away when the teacher removes the reference, but not for a tag', async () => {
    open()
    await press('Idea')
    expect(screen.getByText(LINE)).toBeTruthy()
    await press('Remove')
    expect(screen.queryByText(LINE)).toBeNull()
  })
})

it('the note, the form and the discussion share one wording', () => {
  expect(writtenForLine({ originalSlide: 8 })).toBe('Written for slide 8')
  expect(writtenForLine({ originalSlide: 8, originalVersionLabel: '1.0.4' })).toBe(
    'Written for slide 8 of version 1.0.4',
  )
  expect(writtenForLine({ originalVersionLabel: '1.0.4' })).toBe('Written for version 1.0.4')
  expect(writtenForLine({ originalSlide: null, originalVersionLabel: null })).toBeNull()
})

it.each([
  ['a lesson plan', 'Add reference: v1.0.1', 'refVersion'],
  ['a presentation', 'Add reference: Lesson 1 presentation v1.0.2', 'refDeckVersion'],
])('keeps the tags when %s replaces a version that is gone', async (_name, add, field) => {
  const day = '2026-10-10T00:00:00Z'
  const posts: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)))
      return Response.json({ doc: { id: 12 } }, { status: 201 })
    }
    const docs = url.startsWith('/api/lesson-plans?')
      ? [{ id: 3, title: 'Fractions', officialVersion: 34 }]
      : url.startsWith('/api/deck-versions?')
        ? [
            {
              id: 41,
              semver: '1.0.2',
              createdAt: day,
              deck: { lessonNumber: 1, substrandId: '1.2' },
              spec: { slides: [{ title: 'Start' }] },
            },
          ]
        : [
            {
              id: 34,
              semver: '1.0.1',
              title: 'Fractions',
              createdAt: day,
              meta: { substrand_id: '1.2' },
              lessons: [{ number: 1, title: 'Halves' }],
            },
          ]
    return Response.json({ docs })
  })
  render(
    <TopicComposer
      authorId={7}
      initialReference={null}
      note={{ id: 9, text: '', tags: ['mistake'] }}
    />,
  )
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A mistake' } })
  fireEvent.change(screen.getByLabelText('Post'), { target: { value: 'See lesson 1' } })
  await press('Add lesson reference')
  fireEvent.change(screen.getByLabelText('Find a lesson by its title'), {
    target: { value: 'Fractions' },
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Fractions' }))
  fireEvent.click(await screen.findByRole('button', { name: add }))
  expect(screen.getByRole('button', { name: 'Mistake' }).getAttribute('aria-pressed')).toBe('true')
  await press('Post')
  expect(posts).toMatchObject([{ noteId: 9, tags: ['mistake'], [field]: expect.any(Number) }])
})
