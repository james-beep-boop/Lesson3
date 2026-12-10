// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { TeacherSignInSheet } from '@/components/Manage/TeacherSignInSheet'

vi.mock('@payloadcms/ui', () => ({
  Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each([
  ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ['Close sheet', () => fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }))],
])('asks before discarding the codes via %s', (_label, close) => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const onClose = vi.fn()
  render(
    <TeacherSignInSheet
      schoolName="Sample School"
      sheet={{
        codes: [{ id: 7, name: 'Pat Teacher', email: 'pat@example.test', code: 'ABCD-2345' }],
        expiresAt: '2026-12-24T10:00:00.000Z',
      }}
      onClose={onClose}
    />,
  )
  close()
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByText('ABCD-2345')).toBeTruthy()
  close()
  expect(onClose).toHaveBeenCalledTimes(1)
})
