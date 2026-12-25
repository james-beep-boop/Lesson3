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
    expect(document.body.textContent).not.toContain('Content Manager')
  })

  it('shows a build label alone too', () => {
    renderMenu('Build 2e0b5840')
    expect(document.querySelector('.user-menu__version')?.textContent).toBe('Build 2e0b5840')
  })
})

describe('UserMenu: Go to Classroom Navigator (issue 1088)', () => {
  function openMenu(classroomManager?: 'ready' | 'notReady') {
    render(
      <UserMenu
        typeLabel="Teacher"
        displayName="Ada Lovelace"
        loginName="ada@example.org"
        unread={0}
        userId={7}
        appVersion="Version 1.18"
        classroomManager={classroomManager}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }))
  }

  it('is a blue button below the email and above Change display name, opening the sign-in page in a new tab', () => {
    openMenu('ready')
    const link = screen.getByRole('link', { name: 'Go to Classroom Navigator' })
    expect(link.getAttribute('href')).toBe('/login?then=classroom')
    // A new tab, so the Lesson3 page stays open; nothing of this page reaches Classroom Navigator.
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')?.split(' ')).toEqual(
      expect.arrayContaining(['noopener', 'noreferrer']),
    )
    expect(link.className.split(' ')).toEqual(
      expect.arrayContaining(['btn', 'btn--primary', 'user-menu__classroom']),
    )
    const rows = [...document.querySelector('.user-menu__dropdown')!.children]
    const at = (el: Element) => rows.indexOf(el)
    expect(at(link)).toBe(at(document.querySelector('.user-menu__name')!) + 1)
    expect(at(screen.getByRole('button', { name: 'Change display name' }))).toBe(at(link) + 1)
  })

  it('is greyed out, and goes nowhere, until the account is set up', () => {
    openMenu('notReady')
    expect(screen.queryByRole('link', { name: 'Go to Classroom Navigator' })).toBeNull()
    const button = screen.getByRole('button', { name: 'Go to Classroom Navigator' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(button.className.split(' ')).toEqual(expect.arrayContaining(['btn', 'btn--primary']))
  })

  it('is left out when Classroom Navigator is not installed', () => {
    openMenu(undefined)
    expect(screen.queryByText('Go to Classroom Navigator')).toBeNull()
  })
})
