import { createConnection } from 'node:net'
import { join } from 'node:path'

import { OPS_DIR } from './backupStatus'

/** The host replies only after backup-db.sh has written and synced a successful backup record. */
export async function backupCopiedSchool(
  installationId: string,
  hardwareId: string,
  snapshotId: string,
): Promise<void> {
  const socket = createConnection({
    path: join(OPS_DIR, 'copied-school-backup.sock'),
    signal: AbortSignal.timeout(11 * 60 * 1000),
  })
  socket.setEncoding('utf8')
  socket.end(`${installationId} ${hardwareId} ${snapshotId}\n`)
  let receipt = ''
  try {
    for await (const chunk of socket) {
      receipt += chunk
      if (receipt.length > 32) throw new Error('Invalid backup response')
    }
    if (receipt !== 'backup-complete\n') throw new Error('The host could not confirm the backup')
  } finally {
    socket.destroy()
  }
}
