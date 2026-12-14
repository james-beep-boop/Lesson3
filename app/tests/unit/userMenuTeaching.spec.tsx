// @vitest-environment jsdom
/**
 * #856: What I teach is in the account menu for everyone who may ask for editing access, and not for
 * a Site administrator (AppNav passes `showTeaching={!isSiteAdmin(user)}`), who can already edit
 * everything.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { UserMenu } from '@/components/UserMenu'

afterEach(cleanup)

const open = (showTeaching?: boolean) => {
  render(
    <UserMenu
      typeLabel="Teacher"
      displayName="Pat Teacher"
      loginName="pat@example.com"
      unread={0}
      userId={7}
      appVersion="Version 1"
      {...(showTeaching === undefined ? {} : { showTeaching })}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Account menu' }))
}

describe('What I teach in the account menu', () => {
  it.each([undefined, true])('is shown by default (showTeaching: %s)', (showTeaching) => {
    open(showTeaching)
    expect(screen.getByRole('link', { name: 'What I teach' }).getAttribute('href')).toBe(
      '/what-i-teach',
    )
  })

  it('is hidden for a Site administrator', () => {
    open(false)
    expect(screen.queryByRole('link', { name: 'What I teach' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Messages' })).toBeTruthy()
  })
})
