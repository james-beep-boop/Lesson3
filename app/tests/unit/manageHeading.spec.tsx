// @vitest-environment jsdom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const { ManageHeading } = await import('@/components/Manage/ManageHeading')

afterEach(cleanup)

describe('Manage heading setup buttons', () => {
  it('shows Set up school with the panel and adds Review setup when the panel is hidden', () => {
    const { rerender } = render(
      <ManageHeading
        siteAdmin
        setupFinished={false}
        panelHidden={false}
        checklistFinished={false}
      />,
    )

    const setup = screen.getByRole('link', { name: 'Set up school' })
    expect(setup.getAttribute('href')).toBe('/setup')
    expect(setup.className).toBe('btn lp-btn')
    expect(screen.queryByRole('button', { name: 'Review setup' })).toBeNull()

    rerender(
      <ManageHeading siteAdmin setupFinished={false} panelHidden checklistFinished={false} />,
    )
    expect(screen.getByRole('link', { name: 'Set up school' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review setup' }).className).toBe('btn lp-btn')
  })

  it('hides setup after setup finishes and hides both buttons from other roles', () => {
    const { rerender } = render(
      <ManageHeading siteAdmin setupFinished panelHidden checklistFinished={false} />,
    )
    expect(screen.queryByRole('link', { name: 'Set up school' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Review setup' })).toBeTruthy()

    rerender(
      <ManageHeading
        siteAdmin={false}
        setupFinished={false}
        panelHidden
        checklistFinished={false}
      />,
    )
    expect(screen.queryByRole('link', { name: 'Set up school' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Review setup' })).toBeNull()
  })

  it('keeps Review setup hidden when the checklist is finished', () => {
    render(<ManageHeading siteAdmin setupFinished={false} panelHidden checklistFinished />)
    expect(screen.queryByRole('button', { name: 'Review setup' })).toBeNull()
  })
})
