// @vitest-environment jsdom
import React from 'react'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import Wordmark from '@/components/Brand/Wordmark'

it('shows both names, and the home link is still called "Content Manager" (issue 1244)', () => {
  render(
    // eslint-disable-next-line @next/next/no-html-link-for-pages
    <a href="/" className="brand">
      <Wordmark />
    </a>,
  )
  const link = screen.getByRole('link', { name: 'Content Manager' })
  expect([...link.children].map((el) => el.textContent)).toEqual([
    'Boresha Learning',
    'Content Manager',
  ])
})
