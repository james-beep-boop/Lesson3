import { readFileSync } from 'node:fs'

import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { BackupStatusPanel } from '@/components/Manage/BackupStatusPanel'
import { deriveBackupStatus } from '@/lib/backupStatus'

describe('school recovery key presentation', () => {
  it('renders the Kenya setup date before hydration', () => {
    const status = deriveBackupStatus({
      records: [],
      legacy: null,
      journal: null,
      settings: {
        schoolRecipient: 'age1schoolrecipient',
        keyLockedAt: '2026-10-26T23:30:00Z',
      },
      now: new Date('2026-10-27T01:00:00Z'),
    })
    const html = renderToStaticMarkup(<BackupStatusPanel status={status} />)
    expect(html).toContain('Password-locked (set up ')
    expect(html).toMatch(/<time[^>]*>27 Oct 2026<\/time>/)
    expect(html).not.toContain('23:30 UTC')
    expect(html).toContain('encrypted backup, school-recovery-key.age and the backup password')
  })
})

describe('state colours', () => {
  const settings = { schoolRecipient: 'age1schoolrecipient' }
  const now = new Date('2026-10-27T01:00:00Z')
  const statesOf = (journalState: string, goBack?: string) => {
    const html = renderToStaticMarkup(
      <BackupStatusPanel
        status={deriveBackupStatus({
          records: [],
          legacy: null,
          journal: {
            state: journalState,
            goBack,
            backupDate: '2026-10-20',
            startedAt: '2026-10-26T20:00:00Z',
            updatedAt: '2026-10-26T21:00:00Z',
          } as never,
          settings,
          now,
        })}
      />,
    )
    return Object.fromEntries(
      [...html.matchAll(/data-statement="(\w+)".*?data-state="(\w+)"/g)].map((m) => [m[1], m[2]]),
    )
  }

  it('a failed restore check is not drawn like something still to do', () => {
    for (const goBack of [undefined, '1'])
      expect(statesOf('live-check-failed', goBack)).toMatchObject({
        restore: 'failed',
        fullRecovery: 'attention',
      })
    expect(statesOf('provisional').restore).toBe('attention')
  })

  it('failed is red and attention is amber', () => {
    const css = readFileSync(new URL('../../src/app/app-manage.scss', import.meta.url), 'utf8')
    const colour = (state: string) =>
      new RegExp(`&\\[data-state='${state}'\\] \\{\\s*color: ([^;]+);`).exec(css)?.[1]
    expect(colour('ok')).toBe('var(--app-success)')
    expect(colour('attention')).toBe('var(--app-warning)')
    expect(colour('failed')).toBe('var(--app-danger)')
  })
})
