// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

import ShareMenu from '@/app/(frontend)/lessons/[id]/ShareMenu'
import type { InterfaceMode } from '@/lib/advancedTools'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const PDF_BUTTON = 'Download all presentations as PDF'
const PPTX_BUTTON = 'Download all presentations as PPTX'

it('keeps presentation downloads outside More and reuses the ZIP request', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response('{"errors":[{"message":"Downloads are busy."}]}', { status: 503 }),
    )
  vi.stubGlobal('fetch', fetchMock)
  render(
    <ShareMenu
      subStrandName="Cells and Tissues"
      planId={1}
      versionId={2}
      semver="1.0.0"
      deliverables={['lessonSequence', 'finalExplanation', 'teacherKey']}
      simple
      hasPresentations
      canDiscuss
      smtpEnabled
      mode="advanced"
    />,
  )
  const more = screen.getByRole('button', { name: 'More ▾' })
  fireEvent.click(more)
  const documents = screen.getByRole('group', { name: 'Other documents' })
  const rows = Array.from(documents.querySelectorAll('.share-menu__row'))
  expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual([
    'Final explanation',
    'Teacher Key',
    'Everything, in one ZIP',
  ])
  expect(screen.queryByText('All presentations', { exact: true })).toBeNull()
  expect(screen.queryByRole('button', { name: PDF_BUTTON })).toBeNull()
  const email = screen.getByRole('group', { name: 'Email' })
  expect(
    within(email).getByRole('button', { name: 'Email all presentations as PPTX' }),
  ).toBeTruthy()
  const send = screen.getByRole('group', { name: 'Send to a colleague' })
  expect(within(send).getByRole('link', { name: 'Start a forum discussion…' })).toBeTruthy()

  fireEvent.click(more)
  // Both responsive labels are present without the page stylesheet in jsdom.
  fireEvent.click(screen.getByRole('button', { name: /^All presentations ▾/ }))
  const powerpoint = screen.getByRole('button', {
    name: 'Download all presentations as PowerPoint',
  })
  expect(powerpoint.textContent).toBe('PowerPoint')
  fireEvent.click(powerpoint)
  expect(fetchMock).toHaveBeenCalledWith('/api/lesson-plan-presentations/2?as=pptx', {
    method: 'POST',
    credentials: 'same-origin',
  })
  expect((await screen.findByRole('alert')).textContent).toBe('Downloads are busy.')
})

function open(hasPresentations: boolean, mode: InterfaceMode = 'standard') {
  render(
    <ShareMenu
      subStrandName="Cells and Tissues"
      planId={1}
      versionId={2}
      semver="1.0.0"
      mode={mode}
      hasPresentations={hasPresentations}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
}

describe('ShareMenu — all presentations', () => {
  it('has no presentation rows when the page shows no presentation', () => {
    open(false)
    expect(screen.queryByRole('button', { name: PDF_BUTTON })).toBeNull()
    expect(screen.queryByRole('button', { name: PPTX_BUTTON })).toBeNull()
  })

  it.each(['standard', 'advanced'] as const)(
    'puts all presentations below all documents in %s',
    (mode) => {
      open(true, mode)
      const download = screen.getByRole('group', { name: 'Download' })
      const rows = [...download.querySelectorAll('.share-menu__row')]
      expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual([
        'All documents',
        'All presentations',
      ])
      expect([...rows[1]!.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
        'PDF',
        'PPTX',
      ])
    },
  )

  it.each([
    [PDF_BUTTON, '/api/lesson-plan-presentations/2?as=pdf'],
    [PPTX_BUTTON, '/api/lesson-plan-presentations/2?as=pptx'],
    ['Download all documents as PDF', '/api/lesson-bundle-versions/2/export?as=pdf'],
    ['Download all documents as Word', '/api/lesson-bundle-versions/2/export?as=docx'],
  ])('%s asks for this version’s ZIP and shows Preparing… meanwhile', async (name, url) => {
    let finish: (response: Response) => void = () => {}
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)))
    vi.stubGlobal('fetch', fetchMock)
    open(true)
    fireEvent.click(screen.getByRole('button', { name }))
    // The first request prepares the ZIP with a POST (the step that renders).
    expect(fetchMock).toHaveBeenCalledWith(url, {
      method: 'POST',
      credentials: 'same-origin',
    })
    expect((await screen.findByRole('status')).textContent).toBe('Preparing…')
    // The rows are disabled while one download runs, like the other download-all rows.
    fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
    expect(screen.getByRole('button', { name: PDF_BUTTON }).hasAttribute('disabled')).toBe(true)
    finish(new Response('{"errors":[{"message":"Downloads are busy."}]}', { status: 503 }))
    expect((await screen.findByRole('alert')).textContent).toBe('Downloads are busy.')
  })
})
