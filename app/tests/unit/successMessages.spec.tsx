// @vitest-environment jsdom
/** A finished action is confirmed in the success colour, and nothing else is (issue 1117). */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import Composer from '@/app/(frontend)/messages/Composer'
import { backupResultClass, backupResultText } from '@/components/Manage/backupJobText'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('the class uses the shared success colour', () => {
  const css = readFileSync(join(process.cwd(), 'src/app/(frontend)/styles.css'), 'utf8')
  expect(css).toMatch(/\.inline-success \{\s*color: var\(--app-success\);/)
})

it.each([
  [201, 'inline-success'],
  [500, 'inline-error'],
])('a message answered with %i shows its note as %s', async (status, className) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status })))
  render(<Composer roster={[{ id: 2, name: 'Amina' }]} about={null} missingVersion={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'New message' }))
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '2' } })
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect((await screen.findByRole('status')).className).toBe(className)
})

it('backup results are green only when the job is done', () => {
  for (const done of ['disk', 'usb', 'checked', 'set-up', 'time-set'] as const)
    expect(backupResultClass(backupResultText[done]), done).toBe('inline-success')
  for (const other of [
    'backup-failed',
    'check-failed',
    'busy',
    'incomplete',
    'time-failed',
  ] as const)
    expect(backupResultClass(backupResultText[other]), other).toBeUndefined()
  expect(backupResultClass('')).toBeUndefined()
})
