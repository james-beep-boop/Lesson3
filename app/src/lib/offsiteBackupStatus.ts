import { join } from 'node:path'
import type { Payload } from 'payload'

import { BACKUP_STREAMS, OPS_DIR, isStreamRecord, readOpsRecord } from './backupStatus'
import { readInstallationId } from './identity/installationId'

export type OffsiteBackupStatus = {
  enrolled: boolean
  lastCopy?: string
  lastAttempt?: { at: string; outcome: 'success' | 'notConnected' | 'failure' }
}

const isEnrolled = (value: unknown): value is { enrolled: true } =>
  typeof value === 'object' && value !== null && 'enrolled' in value && value.enrolled === true

export async function readOffsiteBackupStatus(payload: Payload): Promise<OffsiteBackupStatus> {
  const id = (await readInstallationId(payload))?.toLowerCase()
  if (!id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) {
    return { enrolled: false }
  }
  const directory = join(OPS_DIR, 'backup', 'offsite', id)
  const enrolled = await readOpsRecord(join(directory, 'enrolled.json'), isEnrolled)
  if (!enrolled) return { enrolled: false }

  const records = await Promise.all(
    BACKUP_STREAMS.map((stream) =>
      readOpsRecord(join(directory, `${stream}.json`), isStreamRecord),
    ),
  )
  const lastCopy = records
    .map((record) => record?.lastSuccess?.completedAt ?? '')
    .sort()
    .at(-1)
  const attempt = records
    .flatMap((record) => (record?.lastAttempt ? [record.lastAttempt] : []))
    .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0) || b.at.localeCompare(a.at))[0]
  // Never project the remote's reason, file name, config, or path into the API.
  return {
    enrolled: true,
    lastCopy: lastCopy || undefined,
    lastAttempt: attempt && { at: attempt.at, outcome: attempt.outcome },
  }
}
