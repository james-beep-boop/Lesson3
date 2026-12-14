// @vitest-environment jsdom

import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { UserMenu } from '../../src/components/UserMenu'

afterEach(() => {
  cleanup()
})

function renderMenu(appVersion: string) {
  render(
    <UserMenu
      typeLabel="Teacher"
      displayName="Ada Lovelace"
      loginName="ada@example.org"
      unread={0}
      userId={7}
      appVersion={appVersion}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Account menu' }))
}

describe('UserMenu footer (issue 857)', () => {
  it('shows the version label alone, with no product name', () => {
    renderMenu('Version 1.18')
    const footer = document.querySelector('.user-menu__version')
    expect(footer?.textContent).toBe('Version 1.18')
    expect(document.body.textContent).not.toContain('ARES Lesson Plans')
  })

  it('shows a build label alone too', () => {
    renderMenu('Build 2e0b5840')
    expect(document.querySelector('.user-menu__version')?.textContent).toBe('Build 2e0b5840')
  })
})
