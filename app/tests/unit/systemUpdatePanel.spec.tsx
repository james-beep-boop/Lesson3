// @vitest-environment jsdom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/admin',
  useSearchParams: () => new URLSearchParams(),
}))

import { AccordionPanel, AccordionProvider } from '../../src/components/Manage/Accordion'
import { SystemUpdatePanel } from '../../src/components/Manage/SystemUpdatePanel'

afterEach(cleanup)

it('shows the update row after Backups with its purpose and update link', () => {
  render(
    <AccordionProvider
      available={['system', 'system.backups', 'system.update']}
      initialOpen={['system', 'system.update']}
    >
      <AccordionPanel id="system" title="System">
        <AccordionPanel id="system.backups" title="Backups">
          Backup details
        </AccordionPanel>
        <SystemUpdatePanel />
      </AccordionPanel>
    </AccordionProvider>,
  )

  const row = screen.getByRole('heading', { name: 'Update ARES Lesson Plans' }).parentElement!
  expect(row.textContent).toContain(
    'Install a newer version of ARES Lesson Plans from a phone, a USB key, the internet or the server image.',
  )
  const link = screen.getByRole('link', { name: 'Open update' })
  expect(link.getAttribute('href')).toBe('/update-lesson3')
  expect(link.className).toContain('btn')
  expect(row.compareDocumentPosition(screen.getByRole('heading', { name: 'Backups' }))).toBe(
    Node.DOCUMENT_POSITION_PRECEDING,
  )
})
