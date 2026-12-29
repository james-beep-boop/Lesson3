// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BackupStatusPanel } from '@/components/Manage/BackupStatusPanel'
import { deriveBackupStatus, type StreamRecord } from '@/lib/backupStatus'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// The exact text scripts/test-backup-status.sh pins for check_marker's refusal.
const reason = (its: string, folder = '/var/lib/lesson3-backups') =>
  `Backup folder ${folder} belongs to another installation (${its}). Use a new folder (change BACKUP_DISK_DIR in .env), or move the old backups and the .lesson3-installation file out of the folder. Then run again.`
const foreign = reason(
  "its ID 22222222-2222-2222-2222-222222222222, this site's 11111111-1111-1111-1111-111111111111",
)
const foreignUsb = reason(
  "its ID 22222222-2222-2222-2222-222222222222, this site's 11111111-1111-1111-1111-111111111111, USB volume 12345678-1234-1234-1234-123456789abc",
)
// printf '%s\n%s\n' FOLDER ID | sha256sum, as refusal_code in backup-db.sh does.
const refusal = '7ae4260a192cc60194d68d51787b4eb9a762d04376ef002919cb043ce24f5253'
const now = new Date('2026-12-28T10:00:00Z')
const status = (
  why: string,
  destinationKind: 'disk' | 'usb' | 'remote' = 'disk',
  destination = '/var/lib/lesson3-backups',
) => {
  const record: StreamRecord = {
    version: 2,
    stream: 'daily',
    recordingSince: '2026-12-01T00:00:00Z',
    lastSuccess: null,
    lastAttempt: {
      seq: 3,
      at: '2026-12-28T09:00:00Z',
      outcome: 'failure',
      stage: 'destination',
      reason: why,
    },
    history: [],
  }
  return deriveBackupStatus({
    records: [record],
    legacy: null,
    journal: null,
    settings: { destinationKind, destination },
    now,
  })
}
const place = (...args: Parameters<typeof status>) =>
  status(...args).statements.find(({ key }) => key === 'lastAttempt')?.moveOld
const button = () => screen.queryByRole('button', { name: 'Move old backups aside' })

describe('which refusal gets the button', () => {
  it('is a disk or USB place marked for another installation', () => {
    expect(place(foreign)).toEqual({ place: 'disk', refusal })
    // Made from the folder the refusal named, not from the setting, which may have changed since.
    expect(place(foreign, 'disk', '/srv/other')).toEqual({ place: 'disk', refusal })
    const usb = '/media/school/KEY/lesson3-backups'
    expect(place(foreignUsb.replace('/var/lib/lesson3-backups', usb), 'usb', usb)).toEqual({
      place: 'usb',
      refusal: '92fff2505b12918f00efc50fc2194da760e443c60a44971efdec7a31d3ad451c',
    })
    expect(place(foreign.replace('/var/lib/lesson3-backups', usb), 'usb', usb)).toBeUndefined()
    const otherUsb = foreignUsb.replace(
      '12345678-1234-1234-1234-123456789abc',
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    )
    expect(place(otherUsb.replace('/var/lib/lesson3-backups', usb), 'usb', usb)?.refusal).not.toBe(
      place(foreignUsb.replace('/var/lib/lesson3-backups', usb), 'usb', usb)?.refusal,
    )
    // Another server's drive at the same path is another refusal.
    const other = place(foreign.replaceAll('22222222', '33333333'))
    expect(other).toMatchObject({ place: 'disk' })
    expect(other?.refusal).not.toBe(refusal)
  })

  it('is never an online place, a damaged marker or another fault', () => {
    expect(place(foreign, 'remote', 'drive:lesson3-backups')).toBeUndefined()
    // An old USB record, on a server that now sends its copies online.
    expect(place(foreign, 'usb', 'drive:lesson3-backups')).toBeUndefined()
    expect(
      place(
        reason("its marker is unreadable, this site's ID is 11111111-1111-1111-1111-111111111111"),
      ),
    ).toBeUndefined()
    expect(place('backup drive nearly full — not writing this backup')).toBeUndefined()
  })

  it('shows only where the server allows browser backup jobs', () => {
    render(<BackupStatusPanel status={status(foreign)} />)
    expect(button()).toBeNull()
    cleanup()
    render(<BackupStatusPanel status={status(foreign)} canMoveOld />)
    expect(button()!.closest('tr')!.dataset.row).toBe('lastAttempt')
  })
})

describe('pressing the button', () => {
  const answer = (code: number, body: object) =>
    vi.fn(async () => ({ ok: code === 200, status: code, json: async () => body }))
  const send = async (fetch: ReturnType<typeof answer>) => {
    vi.stubGlobal('fetch', fetch)
    render(<BackupStatusPanel status={status(foreign)} canMoveOld />)
    fireEvent.click(button()!)
    expect(screen.getByText(/Nothing is deleted/)).toBeTruthy()
    expect(fetch).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'typed again' } })
    fireEvent.click(screen.getByRole('button', { name: 'Move old backups' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  }

  it('sends the place and the password, then says what to do next', async () => {
    const fetch = answer(200, { result: 'moved' })
    await send(fetch)
    expect(await screen.findByText(/moved aside\. Make a new backup now/)).toBeTruthy()
    expect(button()).toBeNull()
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/backup-control/move-old')
    expect(JSON.parse(init.body as string)).toEqual({
      place: 'disk',
      refusal,
      password: 'typed again',
    })
  })

  it.each([
    [401, { errors: [{ message: 'That password is not correct.' }] }, /password is not correct/],
    [409, { errors: [{ message: 'A backup job is already running' }] }, /already running/],
    [200, { result: 'move-failed' }, /No backup was deleted/],
    [200, { result: 'drive-missing' }, /USB drive is not connected/],
    [200, { result: 'not-another' }, /not the ones this page is about\. Nothing was moved/],
    [200, { result: 'key-missing' }, /backup key file is missing.*Ask your technician/],
    [200, { result: 'move-by-hand' }, /cannot move these backups by itself/],
  ])('keeps the prompt open and explains %s %j', async (code, body, text) => {
    await send(answer(code, body))
    expect((await screen.findByRole('alert')).textContent).toMatch(text)
    expect(button()).toBeTruthy()
  })
})
