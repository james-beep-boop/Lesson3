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
    expect(html).toMatch(
      /class="status-table__value"[^>]*><span>Password-locked \(set up <time[^>]*>27 Oct 2026<\/time>\)<\/span>/,
    )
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
    // Each row's tone, keyed by its statement. The table keys colour on `data-status`, so that is what
    // the panel's states are checked through.
    return Object.fromEntries(
      [...html.matchAll(/data-row="(\w+)".*?data-status="(\w+)"/g)].map((m) => [m[1], m[2]]),
    )
  }

  it('a failed restore check is not drawn like something still to do', () => {
    for (const goBack of [undefined, '1'])
      expect(statesOf('live-check-failed', goBack)).toMatchObject({
        restore: 'danger',
        fullRecovery: 'warning',
      })
    expect(statesOf('provisional').restore).toBe('warning')
  })

  it('danger is red, warning is amber and ok is green', () => {
    const css = readFileSync(new URL('../../src/app/app-manage.scss', import.meta.url), 'utf8')
    const colour = (tone: string) =>
      new RegExp(`&\\[data-status='${tone}'\\] \\{\\s*color: ([^;]+);`).exec(css)?.[1]
    expect(colour('ok')).toBe('var(--app-success)')
    expect(colour('warning')).toBe('var(--app-warning)')
    expect(colour('danger')).toBe('var(--app-danger)')
  })

  /**
   * The Duet case (2026-12-22), through the page: a newer pre-update success beside an older daily
   * record. The up-to-date line must name the daily backup and the last attempt must name the
   * pre-update one, so the two times cannot be read as contradicting each other.
   */
  it('shows both kinds by name when a pre-update success is newer than the daily record', () => {
    const html = renderToStaticMarkup(
      <BackupStatusPanel
        status={deriveBackupStatus({
          records: [
            {
              version: 2,
              stream: 'daily',
              recordingSince: '2026-10-01T00:00:00Z',
              lastSuccess: {
                coversUntil: '2026-10-27T10:00:00Z',
                completedAt: '2026-10-27T10:05:00Z',
                filename: 'daily.dump.age',
                encryptedBytes: 1024,
                destination: 'drive:x',
              },
              lastAttempt: null,
              history: [],
            },
            {
              version: 2,
              stream: 'premigrate',
              recordingSince: '2026-10-01T00:00:00Z',
              lastSuccess: {
                coversUntil: '2026-10-27T20:00:00Z',
                completedAt: '2026-10-27T20:00:00Z',
                filename: 'premigrate.dump.age',
                encryptedBytes: 1024,
                destination: 'drive:x',
              },
              lastAttempt: {
                outcome: 'success',
                at: '2026-10-27T20:00:00Z',
              },
              history: [],
            },
          ],
          legacy: null,
          journal: null,
          settings: { maxDataLoss: '1d' },
          now: new Date('2026-10-27T21:00:00Z'),
        })}
      />,
    )
    expect(html).toContain('Daily backup · covers work up to ')
    expect(html).toContain('Succeeded ')
    expect(html).toContain(' · pre-update backup (made before installing an update)')
  })
})
