import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'

import { backupCopiedSchool } from '@/lib/copiedSchoolBackup'

const { createConnection } = vi.hoisted(() => ({ createConnection: vi.fn() }))
vi.mock('node:net', () => ({ createConnection }))

const installationId = '11111111-1111-1111-1111-111111111111'
const hardwareId = 'mac:02:00:00:00:00:02'
const snapshotId = '00000001-00000002-1'

function reply(chunks: string[]) {
  const socket = Object.assign(Readable.from(chunks), { end: vi.fn() })
  createConnection.mockReturnValueOnce(socket)
  return socket
}

it('requires the complete host receipt, even if it arrives in several chunks', async () => {
  const socket = reply(['backup-', 'complete\n'])
  await expect(backupCopiedSchool(installationId, hardwareId, snapshotId)).resolves.toBeUndefined()
  expect(socket.end).toHaveBeenCalledWith(`${installationId} ${hardwareId} ${snapshotId}\n`)
})

it.each(['', 'backup-complete', 'backup-complete\nmore', 'x'.repeat(100)])(
  'refuses an absent or malformed receipt (%j)',
  async (receipt) => {
    reply([receipt])
    await expect(backupCopiedSchool(installationId, hardwareId, snapshotId)).rejects.toThrow(
      /backup/,
    )
  },
)
