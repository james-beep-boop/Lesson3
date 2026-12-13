import { createConnection } from 'node:net'
import { join } from 'node:path'

import { OPS_DIR } from './backupStatus'
import {
  parseBackupList,
  type BackupChoice,
  type BackupJobRequest,
  type BackupJobResult,
  type BackupProgress,
} from './backupJobProtocol'

export const backupBrowserEnabled = () => process.env.BACKUP_BROWSER_CONTROL === '1'

export const backupUsbConfigured = () => {
  const external = process.env.BACKUP_RCLONE_REMOTE?.trim()
  return !!external && (external.startsWith('/') || !external.includes(':'))
}

type JobState = { id?: number; progress?: BackupProgress }
export function createBackupJobSlot() {
  let current: JobState | undefined
  return {
    get active() {
      return current
    },
    acquire() {
      if (current) return null
      const state: JobState = {}
      current = state
      return {
        state,
        release() {
          if (current === state) current = undefined
        },
      }
    },
  }
}

export const backupJobSlot = createBackupJobSlot()

const failures = new Set<BackupJobResult>([
  'refused',
  'busy',
  'backup-failed',
  'list-failed',
  'check-failed',
  'key-missing',
])
const successes = {
  'backup-now': ['disk', 'usb'],
  list: ['listed', 'list-partial'],
  check: ['checked'],
}
const progressCodes: Record<BackupJobRequest['job'], string[]> = {
  'backup-now': ['backup', 'verify', 'remove'],
  check: ['check'],
  list: [],
}

export async function runHostBackupJob(
  request: BackupJobRequest,
  progress: (phase: BackupProgress) => void,
): Promise<{ result: BackupJobResult; backups: BackupChoice[] }> {
  const socket = createConnection({
    path: join(OPS_DIR, 'backup-jobs.sock'),
    signal: AbortSignal.timeout(request.job === 'list' ? 60_000 : 2 * 60 * 60 * 1000 + 5000),
  })
  socket.setEncoding('utf8')
  socket.end(
    request.job === 'check' ? `check ${request.id}\n${request.password}\n` : `${request.job}\n`,
  )

  let result: BackupJobResult | undefined
  let pending = ''
  let received = 0
  const list: string[] = []
  try {
    for await (const chunk of socket) {
      received += Buffer.byteLength(chunk)
      if (received > 2 * 1024 * 1024) throw new Error('Backup job response too large')
      const lines = (pending + chunk).split('\n')
      pending = lines.pop()!
      if (pending.length > 512) throw new Error('Invalid backup job response')
      for (const line of lines) {
        const [type, value, ...extra] = line.split('\t')
        if (result) throw new Error('Data after the end of a backup job')
        if (type === 'backup' && request.job === 'list') {
          list.push(line)
        } else if (
          type === 'progress' &&
          !extra.length &&
          progressCodes[request.job].includes(value)
        ) {
          progress(value as BackupProgress)
        } else if (
          type === 'result' &&
          !extra.length &&
          (failures.has(value as BackupJobResult) || successes[request.job].includes(value))
        ) {
          result = value as BackupJobResult
        } else {
          throw new Error('Invalid backup job response')
        }
      }
    }
    if (pending || !result) throw new Error('Incomplete backup job response')
    const backups = successes.list.includes(result) ? parseBackupList(list) : []
    return { result, backups }
  } finally {
    socket.destroy()
  }
}
