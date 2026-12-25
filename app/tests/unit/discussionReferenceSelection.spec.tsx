// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const composer = vi.hoisted(() => ({
  state: { phase: 'editing' as const, message: null },
  locked: false,
  submit: vi.fn(),
  retry: vi.fn(),
}))
vi.mock('../../src/components/Discussions/useComposer', () => ({ useComposer: () => composer }))
import TopicComposer from '../../src/components/Discussions/TopicComposer'
import ReplyComposer from '../../src/components/Discussions/ReplyComposer'

const version = { id: 34, semver: '1.0.1', title: 'Fractions', createdAt: '2026-10-10T00:00:00Z' }
const noPresentations = (path: string) =>
  path.startsWith('/api/deck-versions?') ? Promise.resolve(Response.json({ docs: [] })) : null

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

// Each test renders the discussion form: about 1 second alone, so allow more than the default 5 seconds under load.
const slow = { timeout: 15000 }
describe.each(['topic', 'reply'] as const)('%s lesson reference selection', slow, (kind) => {
  function openComposer() {
    const view = render(
      kind === 'topic' ? (
        <TopicComposer authorId={1} initialReference={null} />
      ) : (
        <ReplyComposer authorId={1} topicId={12} joinedAtSeq={0} />
      ),
    )
    if (kind === 'topic')
      fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Help' } })
    fireEvent.change(screen.getByLabelText(kind === 'topic' ? 'Post' : 'Reply'), {
      target: { value: 'Can we improve this lesson?' },
    })
    return {
      form: view.container.querySelector('form')!,
      post: screen.getByRole('button', {
        name: kind === 'topic' ? 'Post' : 'Post reply',
      }),
    }
  }

  async function chooseLesson() {
    fireEvent.change(screen.getByLabelText('Find a lesson by its title'), {
      target: { value: 'Fractions' },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Fractions' }))
  }

  it('blocks click and form submission until a version is chosen, even after loading finishes', async () => {
    let resolveVersions!: (response: Response) => void
    const versions = new Promise<Response>((resolve) => {
      resolveVersions = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string) =>
        path.startsWith('/api/lesson-plans?')
          ? Promise.resolve(Response.json({ docs: [{ id: 12, title: 'Fractions' }] }))
          : (noPresentations(path) ?? versions),
      ),
    )
    const { form, post } = openComposer()
    expect((post as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Add lesson reference' }))
    expect((post as HTMLButtonElement).disabled).toBe(true)
    await chooseLesson()
    expect(screen.getByText('Loading versions…')).toBeTruthy()
    fireEvent.click(post)
    fireEvent.submit(form)
    expect(composer.submit).not.toHaveBeenCalled()

    await act(async () => resolveVersions(Response.json({ docs: [version] })))
    expect((post as HTMLButtonElement).disabled).toBe(true)
    fireEvent.submit(form)
    expect(composer.submit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Add reference: v1.0.1' }))
    expect((post as HTMLButtonElement).disabled).toBe(false)
    fireEvent.submit(form)
    expect(composer.submit).toHaveBeenCalledTimes(1)
    expect(composer.submit.mock.calls[0][0].data.refVersion).toBe(34)
  })

  it.each(['failed', 'empty'] as const)(
    'keeps the %s version lookup blocked until explicitly cancelled',
    async (result) => {
      vi.stubGlobal(
        'fetch',
        vi.fn((path: string) =>
          path.startsWith('/api/lesson-plans?')
            ? Promise.resolve(Response.json({ docs: [{ id: 12, title: 'Fractions' }] }))
            : (noPresentations(path) ??
              Promise.resolve(
                result === 'failed'
                  ? new Response(null, { status: 503 })
                  : Response.json({ docs: [] }),
              )),
        ),
      )
      const { form, post } = openComposer()
      fireEvent.click(screen.getByRole('button', { name: 'Add lesson reference' }))
      await chooseLesson()
      await screen.findByText(
        result === 'failed'
          ? 'The versions could not be loaded. Try again.'
          : 'There are no versions of this lesson you can open.',
      )
      expect((post as HTMLButtonElement).disabled).toBe(true)
      fireEvent.submit(form)
      expect(composer.submit).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect((post as HTMLButtonElement).disabled).toBe(false))
      fireEvent.submit(form)
      expect(composer.submit).toHaveBeenCalledTimes(1)
      expect(composer.submit.mock.calls[0][0].data).not.toHaveProperty('refVersion')
    },
  )

  it('attaches a presentation and one of its slides', async () => {
    const lessons = [
      { number: 1, title: 'Halves', lessonId: 'm-1' },
      { number: 2, title: 'Quarters', lessonId: 'm-2' },
    ]
    const presentation = (id: number, semver: string, deck: Record<string, unknown>) => ({
      id,
      semver,
      createdAt: '2026-10-11T00:00:00Z',
      deck: { substrandId: '1.1', ...deck },
      spec: { slides: [{ title: 'Start' }, { title: 'Share a chapati' }] },
    })
    const answers: [string, unknown[]][] = [
      ['/api/lesson-plans?', [{ id: 12, title: 'Fractions', officialVersion: 34 }]],
      ['/api/lesson-bundle-versions?', [{ ...version, lessons }]],
      [
        '/api/deck-versions?',
        [
          // Made for lesson 1, which the Official version has since moved to lesson 2.
          presentation(51, '1.0.3', { lessonNumber: 1, lessonKey: 'ares:m-2' }),
          presentation(50, '1.0.2', { lessonNumber: 1, lessonKey: 'ares:m-1' }),
          // Its lesson is gone, so the lesson page does not show it either.
          presentation(52, '1.0.4', { lessonNumber: 2, lessonKey: 'ares:gone' }),
        ],
      ],
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) =>
        Response.json({ docs: answers.find(([start]) => path.startsWith(start))![1] }),
      ),
    )
    const { form } = openComposer()
    fireEvent.click(screen.getByRole('button', { name: 'Add lesson reference' }))
    await chooseLesson()
    await screen.findByText('Or choose one of its presentations:')
    expect(
      screen.getAllByRole('button', { name: /presentation v/ }).map((b) => b.textContent),
    ).toEqual([
      'Add reference: Lesson 1 presentation v1.0.2',
      'Add reference: Lesson 2 presentation v1.0.3',
    ])
    fireEvent.click(
      screen.getByRole('button', { name: 'Add reference: Lesson 1 presentation v1.0.2' }),
    )
    expect(screen.getByText('Fractions · Lesson 1 presentation (1.0.2)')).toBeTruthy()
    const slides = screen.getByLabelText('Which slide?') as HTMLSelectElement
    expect([...slides.options].map(({ text }) => text)).toEqual([
      'The whole presentation',
      '1 · Start',
      '2 · Share a chapati',
    ])
    fireEvent.change(slides, { target: { value: '2' } })
    fireEvent.submit(form)
    expect(composer.submit.mock.calls[0][0]).toMatchObject({
      kind,
      data: { refDeckVersion: 50, refSlide: 2 },
    })
    expect(composer.submit.mock.calls[0][0].data).not.toHaveProperty('refVersion')
  })
})
