// @vitest-environment jsdom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import Wordmark from '@/components/Brand/Wordmark'

afterEach(cleanup)

it('shows both names, and the home link is still called "Content Manager" (issue 1244)', () => {
  render(
    // eslint-disable-next-line @next/next/no-html-link-for-pages
    <a href="/" className="brand">
      <Wordmark />
    </a>,
  )
  const link = screen.getByRole('link', { name: 'Content Manager' })
  expect([...link.querySelector('.brand__names')!.children].map((el) => el.textContent)).toEqual([
    'Boresha Learning',
    'Content Manager',
  ])
})

it('has the icon first inside the home link, as decoration of a fixed size (issue 1305)', () => {
  render(
    // eslint-disable-next-line @next/next/no-html-link-for-pages
    <a href="/" className="brand">
      <Wordmark />
    </a>,
  )
  const icon = screen.getByRole('link', { name: 'Content Manager' }).firstElementChild!
  expect(icon.tagName).toBe('IMG')
  expect(icon.getAttribute('src')).toBe('/logos/boresha-icon.svg')
  expect(icon.getAttribute('alt')).toBe('')
  expect([icon.getAttribute('width'), icon.getAttribute('height')]).toEqual(['44', '44'])
  expect(screen.queryByRole('img')).toBeNull()
})
