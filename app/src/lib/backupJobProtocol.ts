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
] as const
export type BackupJobResult = (typeof backupJobResults)[number]

export type BackupProgress = 'backup' | 'verify' | 'remove' | 'check' | 'key'
/** Setup's `drive` is an id from `usb-list`, `none` (disk only for now) or `resume`. The server turns
 *  an id back into a folder from its own fresh list; the app never sends a path. `typed` is the
 *  password as the technician typed it back from paper. */
export type BackupJobRequest =
  | { job: 'backup-now' | 'list' | 'setup-start' | 'usb-list' | 'sheet-shown' }
  | { job: 'check'; id: string; password: string }
  | { job: 'setup'; drive: string; password: string; typed: string }
  | { job: 'set-time'; time: string }

export type BackupChoice = {
  id: string
  place: 'disk' | 'usb' | 'remote'
  stream: string
  at: string
  bytes: number
}

const backupId =
  /^(disk|usb|remote)\/(daily|weekly|monthly|premigrate)\/([A-Za-z0-9_][A-Za-z0-9_.+-]*-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:-[A-Za-z0-9_.+-]+)?\.dump\.age)$/

export function isBackupId(id: string): boolean {
  const fields = backupId.exec(id)
  return !!fields && fields[0] === id && fields[3].length <= 247 && !id.includes('..')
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

export const isBackupTime = (time: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)

export function parseBackupJob(body: unknown): BackupJobRequest | null {
  if (!body || typeof body !== 'object') return null
  const fields = Object.keys(body)
  const { job, id, password, drive, typed, time } = body as Record<string, unknown>
  if (
    (job === 'backup-now' ||
      job === 'list' ||
      job === 'setup-start' ||
      job === 'usb-list' ||
      job === 'sheet-shown') &&
    fields.length === 1
  ) {
    return { job }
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
    job === 'setup' &&
    fields.length === 4 &&
    typeof drive === 'string' &&
    /^(?:none|resume|[0-9a-f]{16})$/.test(drive) &&
    isSecret(password) &&
    isSecret(typed)
  ) {
    return { job, drive, password, typed }
  }
  if (job === 'set-time' && fields.length === 2 && typeof time === 'string' && isBackupTime(time)) {
    return { job, time }
  }
  return null
}

/** The line the host reads for a request. Only the fields checked above reach it. */
export function backupJobFrame(request: BackupJobRequest): string {
  switch (request.job) {
    case 'check':
      return `check ${request.id}\n${request.password}\n`
    case 'setup':
      return `setup ${request.drive}\n${request.password}\n${request.typed}\n`
    case 'set-time':
      return `set-time ${request.time}\n`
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
    const [kind, id, size, ...extra] = line.split('\t')
    if (
      kind !== 'backup' ||
      !id ||
      !isBackupId(id) ||
      !/^[1-9]\d{0,14}$/.test(size) ||
      extra.length
    ) {
      throw new Error('Invalid backup list')
    }
    const [, place, stream, , year, month, day, hour, minute, second] = backupId.exec(id)!
    const at = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`
    if (!Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at || choices.has(id)) {
      throw new Error('Invalid backup date or duplicate backup')
    }
    choices.set(id, { id, place: place as BackupChoice['place'], stream, at, bytes: Number(size) })
  }
  return [...choices.values()].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
}
