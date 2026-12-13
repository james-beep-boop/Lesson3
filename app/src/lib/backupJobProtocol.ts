export const backupJobNames = ['backup-now', 'list', 'check'] as const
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
] as const
export type BackupJobResult = (typeof backupJobResults)[number]

export type BackupProgress = 'backup' | 'verify' | 'remove' | 'check'
export type BackupJobRequest =
  { job: 'backup-now' | 'list' } | { job: 'check'; id: string; password: string }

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

export function parseBackupJob(body: unknown): BackupJobRequest | null {
  if (!body || typeof body !== 'object') return null
  const fields = Object.keys(body)
  const { job, id, password } = body as Record<string, unknown>
  if ((job === 'backup-now' || job === 'list') && fields.length === 1) return { job }
  if (
    job === 'check' &&
    fields.length === 3 &&
    typeof id === 'string' &&
    isBackupId(id) &&
    typeof password === 'string' &&
    password.length > 0 &&
    new TextEncoder().encode(password).length <= 1024 &&
    !/[\u0000-\u001f\u007f]/u.test(password)
  ) {
    return { job, id, password }
  }
  return null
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
