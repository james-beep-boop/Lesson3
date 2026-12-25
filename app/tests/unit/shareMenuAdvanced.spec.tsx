// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

import ShareMenu from '@/app/(frontend)/lessons/[id]/ShareMenu'
import type { InterfaceMode } from '@/lib/advancedTools'

afterEach(cleanup)

function open(mode: InterfaceMode, smtpEnabled: boolean) {
  render(
    <ShareMenu
      subStrandName="Cells and Tissues"
      planId={1}
      versionId={2}
      semver="1.0.0"
      mode={mode}
      smtpEnabled={smtpEnabled}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
}
const json = () => screen.queryByRole('button', { name: 'Download as JSON' })
const email = () => screen.queryByRole('group', { name: 'Email' })

describe('ShareMenu — Standard / Advanced tools', () => {
  it('Standard hides the Email section, even with email set up', () => {
    open('standard', true)
    expect(json()).toBeNull()
    expect(email()).toBeNull()
    // The everyday entries stay.
    expect(screen.getByRole('button', { name: 'Download all documents as PDF' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Message a colleague' })).toBeTruthy()
  })

  it('Advanced omits JSON and shows the Email section only when email is set up', () => {
    open('advanced', false)
    expect(json()).toBeNull()
    expect(email()).toBeNull()
    cleanup()
    open('advanced', true)
    expect(email()).not.toBeNull()
  })

  it('defaults to Standard when no mode is passed', () => {
    render(<ShareMenu subStrandName="Cells and Tissues" planId={1} versionId={2} smtpEnabled />)
    fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
    expect(json()).toBeNull()
    expect(email()).toBeNull()
  })
})
