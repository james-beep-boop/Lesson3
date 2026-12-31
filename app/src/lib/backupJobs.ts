import { createConnection } from 'node:net'
import { join } from 'node:path'

import { OPS_DIR } from './backupStatus'
import {
  backupJobFrame,
  offsiteJobResults,
  parseBackupList,
  parseSetupStatus,
  parseUsbDrives,
  type BackupChoice,
  type BackupJobResult,
  type BackupProgress,
  type HostBackupRequest,
  type MoveOldJobRequest,
  type MoveOldJobResult,
  type OffsiteJobRequest,
  type OffsiteJobResult,
  type OffsiteTransfer,
  type RestoreJobResult,
  type SetupStatus,
  type StandardBackupJobRequest,
  type UsbDrive,
} from './backupJobProtocol'

export const backupBrowserEnabled = () => process.env.BACKUP_BROWSER_CONTROL === '1'

export const backupUsbConfigured = () => {
  const external = process.env.BACKUP_RCLONE_REMOTE?.trim()
  return !!external && (external.startsWith('/') || !external.includes(':'))
}

type JobState = {
  id?: number
  restoreId?: string
  offsiteId?: string
  progress?: BackupProgress
  transfer?: OffsiteTransfer
}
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

type JobName = HostBackupRequest['job']

// The first three jobs keep their original rule: any of these failures may end them.
const earlierFailures: BackupJobResult[] = [
  'refused',
  'busy',
  'backup-failed',
  'list-failed',
  'check-failed',
  'key-missing',
]
const common: BackupJobResult[] = ['refused', 'busy']
/** Every result a job may end with. Anything else is an invalid answer. */
const restoreOutcomes: RestoreJobResult[] = [
  'refused',
  'busy',
  'restore-finished',
  'restore-failed',
]
type HostResult = BackupJobResult | RestoreJobResult | OffsiteJobResult | MoveOldJobResult
const outcomes: Record<JobName, readonly HostResult[]> = {
  'backup-now': [...earlierFailures, 'disk', 'usb'],
  list: [...earlierFailures, 'listed', 'list-partial'],
  check: [...earlierFailures, 'checked'],
  'setup-start': [...common, 'setup-ready', 'recipient-missing', 'setup-failed'],
  'usb-list': [...common, 'usb-listed', 'usb-list-failed'],
  setup: [
    ...common,
    'set-up',
    'recipient-missing',
    'mismatch',
    'wrong-password',
    'drive-missing',
    'drive-read-only',
    'root-needed',
    'backup-failed',
    'check-failed',
    'setup-failed',
    'drive-in-use',
    'drive-full',
    'usb-earlier-key',
    'usb-key-missing',
    'usb-no-recovery-key',
    'usb-keys-unverified',
    'usb-ares-key-changed',
    'usb-keys-conflict',
    'disk-keys-conflict',
    'remote-keys-conflict',
    'earlier-key-mismatch',
    'usb-move-failed',
    'setup-installation-changed',
  ],
  'set-time': [...common, 'time-set', 'time-failed', 'setup-failed'],
  'sheet-shown': [...common, 'set-up', 'setup-failed'],
  'offsite-enrol': offsiteJobResults,
  'offsite-copy': offsiteJobResults,
  'move-old': [
    ...common,
    'moved',
    'not-another',
    'drive-missing',
    'key-missing',
    'move-by-hand',
    'move-failed',
  ],
  restore: [...restoreOutcomes, 'key-missing', 'list-failed'],
  status: [...common, 'status-ready', 'restore-failed'],
  undo: restoreOutcomes,
  resume: restoreOutcomes,
}
const progressCodes: Record<JobName, BackupProgress[]> = {
  'backup-now': ['backup', 'verify', 'remove'],
  check: ['check'],
  list: [],
  'setup-start': [],
  'usb-list': [],
  setup: ['key', 'backup', 'check'],
  'set-time': [],
  'sheet-shown': [],
  'offsite-enrol': ['enrol', 'backup'],
  'offsite-copy': ['backup'],
  'move-old': [],
  restore: [],
  status: [],
  undo: [],
  resume: [],
}
/** Data rows a job may send before its result, by their first field. */
const dataRows: Record<JobName, string[]> = {
  'backup-now': [],
  check: [],
  list: ['backup'],
  'setup-start': ['state', 'disk', 'chosen', 'online', 'schedule', 'time', 'password'],
  'usb-list': ['drive'],
  setup: [],
  'set-time': [],
  'sheet-shown': [],
  'offsite-enrol': [],
  'offsite-copy': [],
  'move-old': [],
  restore: [],
  status: [],
  undo: [],
  resume: [],
}
const longJobs = new Set<JobName>([
  'backup-now',
  'check',
  'setup',
  'restore',
  'undo',
  'resume',
  'offsite-enrol',
  'offsite-copy',
])

export type HostBackupOutcome<Result = BackupJobResult> = {
  result: Result
  backups: BackupChoice[]
  drives?: UsbDrive[]
  setup?: SetupStatus
}

export function runHostBackupJob(
  request: StandardBackupJobRequest,
  progress: (phase: BackupProgress) => void,
): Promise<HostBackupOutcome>
export function runHostBackupJob(
  request: OffsiteJobRequest,
  progress: (phase: BackupProgress) => void,
  transfer: (stats: OffsiteTransfer) => void,
): Promise<HostBackupOutcome<OffsiteJobResult>>
export function runHostBackupJob(
  request: MoveOldJobRequest,
  progress: (phase: BackupProgress) => void,
): Promise<HostBackupOutcome<MoveOldJobResult>>
export function runHostBackupJob(
  request: Exclude<
    HostBackupRequest,
    StandardBackupJobRequest | OffsiteJobRequest | MoveOldJobRequest
  >,
  progress: (phase: BackupProgress) => void,
): Promise<HostBackupOutcome<RestoreJobResult>>
export async function runHostBackupJob(
  request: HostBackupRequest,
  progress: (phase: BackupProgress) => void,
  transfer?: (stats: OffsiteTransfer) => void,
): Promise<HostBackupOutcome<HostResult>> {
  const socket = createConnection({
    path: join(OPS_DIR, 'backup-jobs.sock'),
    signal: AbortSignal.timeout(
      longJobs.has(request.job)
        ? 2 * 60 * 60 * 1000 + 5000
        : request.job === 'status'
          ? 3000
          : 60_000,
    ),
  })
  socket.setEncoding('utf8')
  socket.end(backupJobFrame(request))

  let result: HostResult | undefined
  let pending = ''
  let received = 0
  const rows: string[] = []
  try {
    for await (const chunk of socket) {
      received += Buffer.byteLength(chunk)
      if (received > 2 * 1024 * 1024) throw new Error('Backup job response too large')
      const lines = (pending + chunk).split('\n')
      pending = lines.pop()!
      if (pending.length > 2048) throw new Error('Invalid backup job response')
      for (const line of lines) {
        const [type, value, ...extra] = line.split('\t')
        if (result) throw new Error('Data after the end of a backup job')
        if (dataRows[request.job].includes(type)) {
          rows.push(line)
        } else if (
          type === 'transfer' &&
          transfer &&
          extra.length === 2 &&
          [value, ...extra].every((field) => /^\d{1,15}$/.test(field))
        ) {
          const [bytes, sent, bytesPerSecond] = [value, ...extra].map(Number)
          if (bytes < 1 || sent > bytes) throw new Error('Invalid off-site transfer progress')
          transfer({ bytes, sent, bytesPerSecond })
        } else if (
          type === 'progress' &&
          !extra.length &&
          progressCodes[request.job].includes(value as BackupProgress)
        ) {
          progress(value as BackupProgress)
        } else if (
          type === 'result' &&
          !extra.length &&
          outcomes[request.job].includes(value as HostResult)
        ) {
          result = value as HostResult
        } else {
          throw new Error('Invalid backup job response')
        }
      }
      // ⚑ SETUP'S RESULT IS ITS END, NOT THE CLOSED SOCKET. After its result, setup restarts this app so
      // that it reads the new settings. systemd keeps its own copy of the connection until the service
      // has ended, so the socket closes only after that restart, and the result was never saved.
      if (request.job === 'setup' && result && !pending) break
    }
    if (pending || !result) throw new Error('Incomplete backup job response')
    if (request.job === 'list') {
      return {
        result,
        backups: result === 'listed' || result === 'list-partial' ? parseBackupList(rows) : [],
      }
    }
    if (request.job === 'usb-list') {
      return { result, backups: [], drives: result === 'usb-listed' ? parseUsbDrives(rows) : [] }
    }
    if (request.job === 'setup-start') {
      return result === 'setup-ready'
        ? { result, backups: [], setup: parseSetupStatus(rows) }
        : { result, backups: [] }
    }
    if (rows.length) throw new Error('Unexpected backup job data')
    return { result, backups: [] }
  } finally {
    socket.destroy()
  }
}
