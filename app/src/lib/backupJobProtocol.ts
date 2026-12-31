import type { BackupJob } from '../payload-types'
import type { RefusedPlace } from './backupStatus'
import type { OffsiteBackupStatus } from './offsiteBackupStatus'
import type { RestoreControl } from './restoreControl'
import { nairobiDay } from './termDates'

export const backupJobNames = [
  'backup-now',
  'list',
  'check',
  'setup-start',
  'usb-list',
  'setup',
  'set-time',
  'sheet-shown',
] as const
export type BackupJobName = (typeof backupJobNames)[number]

export const backupJobResults = [
  'incomplete',
  'disk',
  'usb',
  'listed',
  'list-partial',
  'checked',
  'refused',
  'busy',
  'backup-failed',
  'list-failed',
  'check-failed',
  'key-missing',
  'unavailable',
  'setup-ready',
  'recipient-missing',
  'usb-listed',
  'usb-list-failed',
  'set-up',
  'mismatch',
  'wrong-password',
  'drive-missing',
  'drive-read-only',
  'root-needed',
  'setup-failed',
  'time-set',
  'time-failed',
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
] as const
export type BackupJobResult = (typeof backupJobResults)[number]

export type BackupProgress = 'backup' | 'verify' | 'remove' | 'check' | 'key' | 'enrol'
/** Setup's `drive` is an id from `usb-list`, `none` (disk only for now) or `resume`. The server turns
 *  an id back into a folder from its own fresh list; the app never sends a path. `typed` is the
 *  password as the technician typed it back from paper. `sheet` marks the page's own last step: only
 *  the password check before the recovery sheet. */
export type BackupKeyChoice = 'reuse' | 'move'

export type StandardBackupJobRequest =
  | { job: 'backup-now' | 'list' | 'setup-start' | 'usb-list' | 'sheet-shown' }
  | { job: 'check'; id: string; password: string }
  | {
      job: 'setup'
      drive: string
      password: string
      typed: string
      sheet?: true
      recovery?: BackupKeyChoice
    }
  | { job: 'set-time'; time: string }

export type RestoreJobRequest =
  | { job: 'restore'; id: string; password: string; typed: string }
  | { job: 'undo'; journal: string; typed: 'undo' }
  | { job: 'resume'; journal: string }

export type OffsiteJobRequest = { job: 'offsite-enrol'; code: string } | { job: 'offsite-copy' }
export const offsiteJobResults = [
  'offsite-done',
  'offsite-offline',
  'offsite-school',
  'offsite-setup',
  'offsite-code',
  'offsite-conflict',
  'offsite-config',
  'offsite-connection',
  'offsite-quota',
  'offsite-failed',
  'refused',
  'busy',
  'unavailable',
] as const
export type OffsiteJobResult = (typeof offsiteJobResults)[number]
export type OffsiteTransfer = { bytes: number; sent: number; bytesPerSecond: number }

export const teachingMaterialsBusyMessage =
  'Teaching materials are being installed. Wait until that is finished, then set up backups. This page will let you go on then.'

/** What `/api/backup-control/recent` answers. The endpoint builds it; the Backups screens read it. */
export type BackupRecentResponse = {
  jobs: BackupJob[]
  teachingMaterialsBusy: boolean
  active?: {
    id?: number
    restoreId?: string
    offsiteId?: string
    progress?: BackupProgress
    transfer?: OffsiteTransfer
  }
  restore: RestoreControl & { running?: boolean; statusUnavailable?: boolean }
  restoreReply?: { id: string; result: RestoreJobResult }
  offsite?: OffsiteBackupStatus
  offsiteReply?: { id: string; result: OffsiteJobResult }
}

/** Moves another installation's backups aside (#1384). Never an online place. Not a recorded job. */
export type MoveOldJobRequest = { job: 'move-old' } & RefusedPlace
export type MoveOldJobResult =
  | 'moved'
  | 'not-another'
  | 'drive-missing'
  | 'key-missing'
  | 'move-by-hand'
  | 'move-failed'
  | 'refused'
  | 'busy'
  | 'unavailable'

export type BackupJobRequest =
  | (StandardBackupJobRequest & { signInPassword?: string })
  | RestoreJobRequest
  | OffsiteJobRequest
  | { job: 'status' }
export type RestoreJobResult =
  | 'restore-finished'
  | 'restore-failed'
  | 'status-ready'
  | 'incomplete'
  | 'refused'
  | 'busy'
  | 'list-failed'
  | 'key-missing'
  | 'unavailable'

export const isRestoreId = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 32 && /^[0-9a-f]+$/.test(value)

export function isRestoreJob(request: BackupJobRequest): request is RestoreJobRequest {
  return request.job === 'restore' || request.job === 'undo' || request.job === 'resume'
}

export function isOffsiteJob(request: BackupJobRequest): request is OffsiteJobRequest {
  return request.job === 'offsite-enrol' || request.job === 'offsite-copy'
}

export type RestoreActor = { runId: string; actorId: number; actorHex: string }
export type HostBackupRequest =
  | StandardBackupJobRequest
  | OffsiteJobRequest
  | MoveOldJobRequest
  | { job: 'status' }
  | (RestoreJobRequest & RestoreActor)

export type BackupChoice = {
  id: string
  place: 'disk' | 'usb' | 'remote' | 'offsite'
  stream: string
  at: string
  bytes: number
  drive?: { label: string; fromAnotherServer: boolean; originUnknown?: true }
}

const backupId =
  /^(disk|usb(?:-[0-9a-f]{16})?|remote|offsite)\/(daily|weekly|monthly|premigrate)\/([A-Za-z0-9_][A-Za-z0-9_.+-]*-\d{8}T\d{6}Z(?:-[A-Za-z0-9_.+-]+)?\.dump\.age)$/

// The terminal's first timestamp is the backup time. A label, such as a pre-undo label, can
// contain another timestamp.
function backupInstant(id: string) {
  const [, year, month, day, hour, minute, second] =
    /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(id)!
  return `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`
}

export function isBackupId(id: string): boolean {
  const fields = backupId.exec(id)
  return !!fields && fields[0] === id && fields[3].length <= 247 && !id.includes('..')
}

// Match scripts/lib/backup-common.sh, including copies downloaded to disk or USB.
export function backupWithoutNotes(path: string): boolean {
  const filename = path.slice(path.lastIndexOf('/') + 1)
  const suffix = /-\d{8}T\d{6}Z(.*)$/.exec(filename)?.[1]
  return suffix !== undefined && /^(?:-(?:weekly|monthly))?-without-notes\.dump\.age$/.test(suffix)
}

export function backupDate(id: string, zone: 'kenya' | 'utc' = 'kenya') {
  const at = backupInstant(id)
  const date = new Date(at)
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== at) return null
  return zone === 'utc' ? at.slice(0, 10) : nairobiDay(date)
}

/** One line, at most 1024 bytes: what the host reads as a password. */
function isSecret(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    new TextEncoder().encode(value).length <= 1024 &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  )
}

const isBackupTime = (time: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)

export function parseBackupJob(body: unknown): BackupJobRequest | null {
  if (!body || typeof body !== 'object') return null
  const fields = Object.keys(body)
  const { job, id, password, drive, typed, time, journal, code, sheet, recovery, signInPassword } =
    body as Record<string, unknown>
  if (
    (job === 'backup-now' ||
      job === 'list' ||
      job === 'status' ||
      job === 'offsite-copy' ||
      job === 'setup-start' ||
      job === 'usb-list' ||
      job === 'sheet-shown') &&
    fields.length === 1
  ) {
    return { job }
  }
  if (
    job === 'offsite-enrol' &&
    fields.length === 2 &&
    typeof code === 'string' &&
    code.length === 43 &&
    /^[A-Za-z0-9_-]+$/.test(code)
  ) {
    return { job, code }
  }
  if (
    job === 'check' &&
    fields.length === 3 &&
    typeof id === 'string' &&
    isBackupId(id) &&
    isSecret(password)
  ) {
    return { job, id, password }
  }
  if (
    job === 'restore' &&
    fields.length === 4 &&
    typeof id === 'string' &&
    isBackupId(id) &&
    isSecret(password) &&
    typeof typed === 'string' &&
    typed.length === 10
  ) {
    return { job, id, password, typed }
  }
  if (job === 'undo' && fields.length === 3 && isRestoreId(journal) && typed === 'undo') {
    return { job, journal, typed }
  }
  if (job === 'resume' && fields.length === 2 && isRestoreId(journal)) return { job, journal }
  if (
    job === 'setup' &&
    typeof drive === 'string' &&
    /^(?:none|resume|[0-9a-f]{16})$/.test(drive) &&
    isSecret(password) &&
    isSecret(typed)
  ) {
    const setup = { job, drive, password, typed } as const
    if (fields.length === 4) return setup
    if (fields.length === 5 && sheet === true && drive === 'resume') {
      return { ...setup, sheet: true }
    }
    if (sheet !== undefined || drive === 'none') return null
    if (fields.length === 5 && recovery === 'reuse') return { ...setup, recovery }
    if (fields.length === 6 && recovery === 'move' && isSecret(signInPassword)) {
      return { ...setup, recovery, signInPassword }
    }
  }
  if (job === 'set-time' && fields.length === 2 && typeof time === 'string' && isBackupTime(time)) {
    return { job, time }
  }
  return null
}

/** The line the host reads for a request. Only the fields checked above reach it. */
export function backupJobFrame(request: HostBackupRequest): string {
  switch (request.job) {
    case 'offsite-enrol':
      return `offsite-enrol\n${request.code}\n`
    case 'check':
      return `check ${request.id}\n${request.password}\n`
    case 'restore':
      return `restore ${request.id} ${request.runId} ${request.actorId} ${request.actorHex}\n${request.password}\n${request.typed}\n`
    case 'undo':
      return `undo ${request.journal} ${request.runId} ${request.actorId} ${request.actorHex}\n${request.typed}\n`
    case 'resume':
      return `resume ${request.journal} ${request.runId} ${request.actorId} ${request.actorHex}\n`
    case 'setup': {
      const choice = request.recovery ? ` ${request.recovery}` : ''
      return `setup ${request.drive}${choice}\n${request.password}\n${request.typed}\n`
    }
    case 'set-time':
      return `set-time ${request.time}\n`
    case 'move-old':
      return `move-old ${request.place} ${request.refusal}\n`
    default:
      return `${request.job}\n`
  }
}

export type UsbDrive = { id: string; label: string; folder: string; freeBytes: number }

const plainValue = /^[^\u0000-\u001f\u007f]{1,1024}$/u
const absolutePath = (value: string | undefined): value is string =>
  !!value && value.startsWith('/') && plainValue.test(value)

/** `drive<TAB>id<TAB>free bytes<TAB>backup folder` rows from the host's `usb-list`. */
export function parseUsbDrives(lines: string[]): UsbDrive[] {
  const drives = new Map<string, UsbDrive>()
  for (const line of lines) {
    const [kind, id, free, folder, ...extra] = line.split('\t')
    const parts = folder?.split('/') ?? []
    if (
      kind !== 'drive' ||
      !/^[0-9a-f]{16}$/.test(id) ||
      !/^\d{1,18}$/.test(free) ||
      !absolutePath(folder) ||
      parts.at(-1) !== 'lesson3-backups' ||
      parts.length < 3 ||
      !parts.at(-2) ||
      extra.length ||
      drives.has(id)
    ) {
      throw new Error('Invalid USB drive list')
    }
    drives.set(id, { id, label: parts.at(-2)!, folder, freeBytes: Number(free) })
  }
  return [...drives.values()].sort((a, b) => a.label.localeCompare(b.label))
}

export type BackupPlace = { kind: 'usb' | 'remote'; place: string }
export type SetupStatus = {
  /** `new`: no school key yet. `resume`: a key was saved before setup stopped. `sheet`: setup
   *  finished but no page has shown the recovery sheet yet (the page was closed meanwhile). */
  state: 'new' | 'resume' | 'sheet' | 'done'
  disk?: string
  /** The drive chosen for this key; missing while a drive can still be chosen. `null`: no USB drive. */
  chosen?: BackupPlace | null
  /** While a drive can still be chosen: the online place set up before, which "No USB drive" keeps. */
  online?: string
  /** `timer`: made when due (school images). `cron`: this login's crontab, time set from Manage.
   *  `system`: a root-owned cron file, changed only from a terminal. */
  schedule: 'timer' | 'cron' | 'system'
  time?: string
  /** A suggested backup password, only when a new key is needed. Shown once, never stored. */
  password?: string
}

/** The `setup-start` rows. Every row appears at most once; anything unexpected is refused. */
export function parseSetupStatus(lines: string[]): SetupStatus {
  const seen = new Set<string>()
  const status: Partial<SetupStatus> = {}
  const invalid = () => new Error('Invalid backup setup status')
  for (const line of lines) {
    const [kind, value, place, ...extra] = line.split('\t')
    if (seen.has(kind) || extra.length || (place !== undefined && kind !== 'chosen')) {
      throw invalid()
    }
    seen.add(kind)
    if (
      kind === 'state' &&
      (value === 'new' || value === 'resume' || value === 'sheet' || value === 'done')
    ) {
      status.state = value
    } else if (kind === 'disk' && absolutePath(value)) {
      status.disk = value
    } else if (kind === 'chosen' && value === 'none' && place === undefined) {
      status.chosen = null
    } else if (
      kind === 'chosen' &&
      (value === 'usb' || value === 'remote') &&
      place !== undefined &&
      plainValue.test(place) &&
      (value === 'remote' || absolutePath(place))
    ) {
      status.chosen = { kind: value, place }
    } else if (
      kind === 'online' &&
      plainValue.test(value) &&
      !value.startsWith('/') &&
      value.includes(':')
    ) {
      status.online = value
    } else if (
      kind === 'schedule' &&
      (value === 'timer' || value === 'cron' || value === 'system')
    ) {
      status.schedule = value
    } else if (kind === 'time' && isBackupTime(value)) {
      status.time = value
    } else if (
      kind === 'password' &&
      /^[a-z]+(?:-[a-z]+){3,}$/.test(value) &&
      value.length <= 200
    ) {
      status.password = value
    } else {
      throw invalid()
    }
  }
  if (
    !status.state ||
    !status.schedule ||
    (status.state === 'new') !== !!status.password ||
    (status.online !== undefined && status.chosen !== undefined) ||
    (status.time && status.schedule !== 'cron')
  ) {
    throw invalid()
  }
  return status as SetupStatus
}

export function parseBackupList(lines: string[]): BackupChoice[] {
  const choices = new Map<string, BackupChoice>()
  for (const line of lines) {
    const [kind, id, size, label, origin, ...extra] = line.split('\t')
    if (
      kind !== 'backup' ||
      !id ||
      !isBackupId(id) ||
      !/^[1-9]\d{0,14}$/.test(size) ||
      extra.length
    ) {
      throw new Error('Invalid backup list')
    }
    const [, source, stream] = backupId.exec(id)!
    const usb = source.startsWith('usb')
    const place = (usb ? 'usb' : source) as BackupChoice['place']
    const hasDrive = label !== undefined || origin !== undefined
    if (
      (source.startsWith('usb-') && !hasDrive) ||
      (hasDrive &&
        (!usb ||
          !/^[a-zA-Z0-9][a-zA-Z0-9 ._+-]{0,63}$/.test(label ?? '') ||
          (origin !== 'same' && origin !== 'other' && origin !== 'unknown')))
    ) {
      throw new Error('Invalid backup drive')
    }
    const at = backupInstant(id)
    if (!backupDate(id) || choices.has(id)) {
      throw new Error('Invalid backup date or duplicate backup')
    }
    choices.set(id, {
      id,
      place,
      stream,
      at,
      bytes: Number(size),
      ...(hasDrive
        ? {
            drive: {
              label,
              fromAnotherServer: origin === 'other',
              ...(origin === 'unknown' ? { originUnknown: true } : {}),
            },
          }
        : {}),
    })
  }
  return [...choices.values()].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
}
