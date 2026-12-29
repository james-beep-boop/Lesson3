import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { collectBackupStatus } from '@/lib/backupStatus'

const mount = vi.hoisted(() => ({ directory: '' }))
vi.mock('fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs/promises')>()
  return {
    ...fs,
    open: (path: string, flags: string) => {
      const prefix = '/var/run/lesson3-ops/'
      return fs.open(
        path.startsWith(prefix) ? join(mount.directory, path.slice(prefix.length)) : path,
        flags,
      )
    },
  }
})

const recipient = 'age1school'
const hash = 'a'.repeat(64)
const setup = {
  version: 1,
  installationId: '11111111-1111-1111-1111-111111111111',
  recipient,
  completedAt: '2026-12-20T12:00:00Z',
  keyCreatedAt: '2026-12-20T12:00:00Z',
}
const setupTime = new Date(setup.completedAt)
const backupTime = new Date('2026-12-29T12:00:00Z')

async function writeRecord(file: string, data: object, time: Date) {
  const path = join(mount.directory, file)
  await writeFile(path, JSON.stringify(data))
  await utimes(path, time, time)
}

async function recoveryKey() {
  const status = await collectBackupStatus(backupTime)
  return status.statements.find(({ key }) => key === 'recoveryKey')
}

describe('Manage reads the school key check from the host backup job', () => {
  beforeEach(async () => {
    mount.directory = await mkdtemp(join(tmpdir(), 'lesson3-backup-status-'))
    await mkdir(join(mount.directory, 'backup'))
    vi.stubEnv('BACKUP_AGE_RECIPIENT_SCHOOL', recipient)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(mount.directory, { recursive: true, force: true })
  })

  it.each([
    { receipt: 'older', keySha256: undefined },
    { receipt: 'current', keySha256: hash },
  ])(
    'shows a damaged key when the fingerprint for a $receipt receipt differs',
    async ({ keySha256 }) => {
      await writeRecord('backup-setup.json', { ...setup, keySha256 }, setupTime)
      await writeRecord(
        'backup/school-key.json',
        {
          recipient,
          keySha256: keySha256 ? 'b'.repeat(64) : hash,
          observedSha256: 'b'.repeat(64),
        },
        backupTime,
      )
      expect(await recoveryKey()).toMatchObject({
        state: 'failed',
        value: ['The school key beside the backups is damaged.'],
        detail: [
          "Ask the technician to copy the key back from this school's USB backup drive.",
          ' Then have them run backup setup again from the server terminal.',
        ],
      })
    },
  )

  it('shows a damaged key when the backup job could not enroll a legacy key', async () => {
    await writeRecord('backup-setup.json', setup, setupTime)
    await writeRecord(
      'backup/school-key.json',
      { recipient, keySha256: null, observedSha256: null },
      backupTime,
    )
    expect(await recoveryKey()).toMatchObject({ state: 'failed' })
  })

  it('keeps the password-locked status when the fingerprints match', async () => {
    await writeRecord('backup-setup.json', setup, setupTime)
    await writeRecord(
      'backup/school-key.json',
      { recipient, keySha256: hash, observedSha256: hash },
      backupTime,
    )
    expect(await recoveryKey()).toMatchObject({ state: 'ok' })
  })

  it('a new setup receipt supersedes the previous damage report', async () => {
    await writeRecord('backup-setup.json', { ...setup, keySha256: hash }, backupTime)
    await writeRecord(
      'backup/school-key.json',
      { recipient, keySha256: hash, observedSha256: null },
      setupTime,
    )
    expect(await recoveryKey()).toMatchObject({ state: 'ok' })
  })
})
