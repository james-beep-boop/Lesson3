import { createHash } from 'crypto'
import { open } from 'fs/promises'
import { uptime } from 'node:os'
import { join } from 'path'

import { decodeCachedJson } from '../generator/cacheCodecs'
import { KENYA_TIME_ZONE } from './formatDate'
import { CLASSROOM_APP_NAME, PRODUCT_NAME } from './productName'
import { mb } from './systemFacts'
import { nairobiDay } from './termDates'

/**
 * Manage → System → Backups (design A2–A5, `docs/archive/DESIGN-backup-recovery-2026-10-21.md`).
 *
 * ⚑ FACTUAL STATEMENTS ONLY, AND NO OVERALL "PROTECTED". Each statement claims exactly what a record
 * or a setting shows, with its own state: up to date (`ok`), `attention`, or `unknown`. Nothing here
 * may say an installation is protected or recoverable: until Phase B's acceptance test has passed on a
 * clean machine, "Full recovery" reads "Not yet tested" (DECISIONS 2026-10-21).
 *
 * ⚑ REPORTED, NEVER CONTROLLED (DECISIONS 2026-10-04). The host's `backup-db.sh` is the sole writer
 * of the records and `restore-db.sh` of the restore journal; the app reads `out/ops` through a
 * read-only mount. Nothing here starts a backup or a restore.
 *
 * The derivation (`deriveBackupStatus`) is pure — records, settings and a clock in, statements out —
 * so every state is unit-tested without a filesystem; `collectBackupStatus` only reads and bounds.
 */

/** `failed`: something went wrong. `attention`: something still to do or to watch. `unknown`: no record. */
type StatementState = 'ok' | 'attention' | 'failed' | 'unknown'

/**
 * Text with instants in it. Statements carry ISO strings for the panel to display in Kenya time.
 */
export type Text = (string | { at: string; dayOnly?: boolean })[]

/**
 * `refusal` stands for the folder and installation ID, plus the USB volume UUID when this is a removable drive.
 * The host checks the same identity again under its backup lock before moving anything.
 */
export interface RefusedPlace {
  place: 'disk' | 'usb'
  refusal: string
}

export interface BackupStatement {
  key:
    | 'freshness'
    | 'routine'
    | 'lastAttempt'
    | 'recoveryTime'
    | 'fullRecovery'
    | 'contact'
    | 'recoveryKey'
    | 'restore'
    | `${BackupDestination}:${'freshness' | 'routine' | 'lastAttempt' | 'navigator'}`
  label: string
  state: StatementState
  value: Text
  detail?: Text
  /** The last backup was refused only because this place is marked for another installation (#1384). */
  moveOld?: RefusedPlace
}

type BackupDestination = 'disk' | 'usb' | 'remote'
const BACKUP_DESTINATIONS: readonly BackupDestination[] = ['disk', 'usb', 'remote']

export interface BackupStatus {
  statements: BackupStatement[]
  recentRoutineSuccessAt: string | null
  /** True when backups go to a mounted drive, which changes the action line a failure needs. */
  removable: boolean
  /** Shown under "Technical details (for the technician)", in Kenya time. */
  technical: { label: string; value: string }[]
}

// ─── Records ─────────────────────────────────────────────────────────────────────────────────────────

export const OPS_DIR = '/var/run/lesson3-ops'
const BACKUP_RECORD_DIR = join(OPS_DIR, 'backup')
const RESTORE_JOURNAL_FILE = join(OPS_DIR, 'restore-journal.json')
const MAX_RECORD_BYTES = 8_192
const READ_TIMEOUT_MS = 1_000

export const BACKUP_STREAMS = ['daily', 'weekly', 'monthly', 'premigrate'] as const
type BackupStream = (typeof BACKUP_STREAMS)[number]
const ROUTINE: readonly BackupStream[] = ['daily', 'weekly', 'monthly']

const FAILURE_STAGES = [
  'setup',
  'lock',
  'destination',
  'dump',
  'encrypt',
  'upload',
  'record',
  'space',
] as const
type FailureStage = (typeof FAILURE_STAGES)[number]

/**
 * `seq` orders attempts across every stream: `backup-db.sh` advances one counter under its lock, because
 * whole-second times can tie (review 2026-10-21). Records written before it existed have none.
 */
interface BackupSuccess {
  seq?: number
  coversUntil: string
  completedAt: string
  filename: string
  encryptedBytes: number
  destination: string
}

interface BackupFailure {
  seq?: number
  at: string
  stage: FailureStage
  reason: string
}

type BackupAttempt =
  | { seq?: number; at: string; outcome: 'success' | 'notConnected'; reason?: string }
  | { seq?: number; at: string; outcome: 'failure'; stage: FailureStage; reason: string }

/** Version 2: one per destination and stream, written by `backup-db.sh` under its lock. */
export interface StreamRecord {
  version: 2
  stream: BackupStream
  recordingSince: string
  lastSuccess: BackupSuccess | null
  lastAttempt: BackupAttempt | null
  history: string[]
}

/** Version 1: the single latest-success file written before per-stream records existed. */
interface LegacyRecord {
  version: 1
  completedAt: string
  stream: BackupStream
  destination: string
  filename: string
  encryptedBytes: number
}

const isBounded = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max

/**
 * ⚑ THREE TIMESTAMP CHECKS, THREE DIFFERENT CLASSES — do not "simplify" this to one. Measured:
 *   - `2026-08-21T10:00:00.500Z` / `…+00:00` — the REGEX is the only thing that rejects a shape the
 *     writer never emits (`date -u +%Y-%m-%dT%H:%M:%SZ`), and shape drift is how a contract rots.
 *   - `2026-02-30T10:00:00Z` — parses fine and is NOT NaN; JavaScript rolls it to March 2. Only the
 *     round-trip comparison notices, and "a backup completed on Feb 30" is exactly the kind of false
 *     record this whole file exists to refuse.
 *   - `2026-13-45T99:99:99Z` — passes the regex, IS NaN, and makes `toISOString()` throw `RangeError`.
 *     The NaN guard keeps that a `false` here instead of an exception inside a type predicate.
 * (Moved from `systemFacts.ts` with the version-1 reader, 2026-10-21.)
 */
export const isIsoUtcSeconds = (value: unknown): value is string => {
  if (!isBounded(value, 64)) return false
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return false
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  return date.toISOString() === value.replace('Z', '.000Z')
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isSeq = (value: unknown): boolean =>
  value === undefined || (Number.isSafeInteger(value) && (value as number) > 0)

const isSuccess = (value: unknown): value is BackupSuccess =>
  isObject(value) &&
  isSeq(value.seq) &&
  isIsoUtcSeconds(value.coversUntil) &&
  isIsoUtcSeconds(value.completedAt) &&
  isBounded(value.filename, 512) &&
  isBounded(value.destination, 1_024) &&
  Number.isSafeInteger(value.encryptedBytes) &&
  (value.encryptedBytes as number) > 0

const isFailure = (value: unknown): value is BackupFailure =>
  isObject(value) &&
  isSeq(value.seq) &&
  isIsoUtcSeconds(value.at) &&
  FAILURE_STAGES.includes(value.stage as FailureStage) &&
  typeof value.reason === 'string' &&
  value.reason.length <= 1_024

const isAttempt = (value: unknown): value is BackupAttempt =>
  isObject(value) &&
  isSeq(value.seq) &&
  isIsoUtcSeconds(value.at) &&
  (value.outcome === 'failure'
    ? isFailure(value)
    : (value.outcome === 'success' || value.outcome === 'notConnected') &&
      (value.reason === undefined || isBounded(value.reason, 1024)))

export const isStreamRecord = (value: unknown): value is StreamRecord =>
  isObject(value) &&
  value.version === 2 &&
  BACKUP_STREAMS.includes(value.stream as BackupStream) &&
  isIsoUtcSeconds(value.recordingSince) &&
  (value.lastSuccess === null || isSuccess(value.lastSuccess)) &&
  (value.lastAttempt === null || isAttempt(value.lastAttempt)) &&
  Array.isArray(value.history) &&
  value.history.length <= 31 &&
  value.history.every(isIsoUtcSeconds)

const isLegacyRecord = (value: unknown): value is LegacyRecord =>
  isObject(value) &&
  value.version === 1 &&
  isIsoUtcSeconds(value.completedAt) &&
  BACKUP_STREAMS.includes(value.stream as BackupStream) &&
  isBounded(value.destination, 1_024) &&
  isBounded(value.filename, 512) &&
  Number.isSafeInteger(value.encryptedBytes) &&
  (value.encryptedBytes as number) > 0

const NAVIGATOR_STAGES = [...FAILURE_STAGES, 'access', 'source'] as const

interface NavigatorFailure {
  at: string
  stage: (typeof NAVIGATOR_STAGES)[number]
  reason: string
}

/**
 * `navigator.json`: the copy of Classroom Navigator's own backup (issue 1331), on the disk and the USB
 * drive only. `newest` is what Navigator said about its backups when `backup-db.sh` last looked.
 */
interface NavigatorRecord {
  version: 1
  stream: 'navigator'
  lastSuccess: {
    completedAt: string
    filename: string
    createdAt: string
    sizeBytes: number
  } | null
  /** `seq` is the counter `BackupSuccess` describes: it says which destination was looked at last. */
  lastAttempt: { seq: number } & (
    | { at: string; outcome: 'success' | 'notConnected' | 'notInstalled' }
    | ({ outcome: 'failure' } & NavigatorFailure)
  )
  lastFailure: NavigatorFailure | null
  newest: { createdAt: string | null; lastError: string | null } | null
}

const isNavigatorFailure = (value: unknown): value is NavigatorFailure =>
  isObject(value) &&
  isIsoUtcSeconds(value.at) &&
  NAVIGATOR_STAGES.includes(value.stage as NavigatorFailure['stage']) &&
  typeof value.reason === 'string' &&
  value.reason.length <= 1_024

const isNavigatorRecord = (value: unknown): value is NavigatorRecord => {
  if (!isObject(value) || value.version !== 1 || value.stream !== 'navigator') return false
  const { lastSuccess, lastAttempt, lastFailure, newest } = value
  return (
    (lastSuccess === null ||
      (isObject(lastSuccess) &&
        isIsoUtcSeconds(lastSuccess.completedAt) &&
        isIsoUtcSeconds(lastSuccess.createdAt) &&
        isBounded(lastSuccess.filename, 512) &&
        Number.isSafeInteger(lastSuccess.sizeBytes) &&
        (lastSuccess.sizeBytes as number) > 0)) &&
    isObject(lastAttempt) &&
    lastAttempt.seq !== undefined &&
    isSeq(lastAttempt.seq) &&
    isIsoUtcSeconds(lastAttempt.at) &&
    (lastAttempt.outcome === 'failure'
      ? isNavigatorFailure(lastAttempt)
      : ['success', 'notConnected', 'notInstalled'].includes(lastAttempt.outcome as string)) &&
    (lastFailure === null || isNavigatorFailure(lastFailure)) &&
    (newest === null ||
      (isObject(newest) &&
        (newest.createdAt === null || isIsoUtcSeconds(newest.createdAt)) &&
        (newest.lastError === null || isBounded(newest.lastError, 1_024))))
  )
}

const JOURNAL_STATES = [
  'staging',
  'migrating',
  'checking',
  'checked',
  'approved',
  'writers-stopped',
  'swapped',
  'starting',
  'provisional',
  'live-check-failed',
  'accepted',
  'undo-approved',
  'undo-services-stopped',
  'undo-backed-up',
  'undo-swapped',
  'undone',
  'reversed',
  'closed',
] as const
type JournalState = (typeof JOURNAL_STATES)[number]

/** The fields of `out/ops/restore-journal.json` (written by `restore-db.sh`) that the page shows. */
interface RestoreJournal {
  state: JournalState
  backup?: unknown
  backupDate: string
  backupTime?: unknown
  startedAt: string
  updatedAt: string
  browserId?: string
  undoUntil?: string
  /** `1` when this restore went back to the version from before an update (#848). */
  goBack?: string
}

export const isRestoreJournal = (value: unknown): value is RestoreJournal =>
  isObject(value) &&
  JOURNAL_STATES.includes(value.state as JournalState) &&
  typeof value.backupDate === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value.backupDate) &&
  isIsoUtcSeconds(value.startedAt) &&
  isIsoUtcSeconds(value.updatedAt) &&
  (value.browserId === undefined ||
    value.browserId === '' ||
    (typeof value.browserId === 'string' && /^[0-9a-f]{32}$/.test(value.browserId))) &&
  (value.undoUntil === undefined || value.undoUntil === '' || isIsoUtcSeconds(value.undoUntil)) &&
  (value.goBack === undefined || value.goBack === '' || value.goBack === '1')

// ─── Settings: the school's agreement and who recovers (A3, A4) ──────────────────────────────────────

const UNIT_MS = { h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const
const UNIT_WORD = { h: 'hour', d: 'day', w: 'week' } as const

type Agreement =
  { kind: 'unset' } | { kind: 'invalid'; raw: string } | { kind: 'set'; ms: number; words: string }

/** `12h`, `1d`, `2w`. Anything else is "not understood" — never silently a default. */
export function parseAgreement(raw: string | undefined): Agreement {
  const value = raw?.trim()
  if (!value) return { kind: 'unset' }
  const match = /^([1-9][0-9]{0,3})([hdw])$/.exec(value)
  if (!match) return { kind: 'invalid', raw: value }
  const n = Number(match[1])
  const unit = match[2] as keyof typeof UNIT_MS
  return {
    kind: 'set',
    ms: n * UNIT_MS[unit],
    words: `${n} ${UNIT_WORD[unit]}${n === 1 ? '' : 's'}`,
  }
}

interface BackupSettings {
  diskDir?: string
  usbMaxAge?: string
  destinationKind?: BackupDestination
  destination?: string
  maxDataLoss?: string
  recoveryTarget?: string
  recoveryContact?: string
  keyHeldBy?: string
  schoolRecipient?: string
  keyLockedAt?: string
  schoolKeyDamaged?: boolean
}

/**
 * Read per request, like every other System row. ⚑ NOT `BACKUP_AGE_RECIPIENT` (ARES's key): the app
 * has no reason to read it, and declaring it in `.env.example` would put an empty
 * `BACKUP_AGE_RECIPIENT=` into new installs — which `scripts/deploy.sh` reads as "backups configured".
 */
/** `backup-db.sh`'s default disk folder. It skips this folder as "not set up" until it exists. */
const DEFAULT_DISK_DIR = '/var/lib/lesson3-backups'

const backupSettingsFromEnv = (): BackupSettings => ({
  diskDir:
    process.env.BACKUP_DISK_DIR === undefined
      ? DEFAULT_DISK_DIR
      : process.env.BACKUP_DISK_DIR.trim() || undefined,
  usbMaxAge: process.env.BACKUP_USB_MAX_AGE?.trim() || '30d',
  destination: process.env.BACKUP_RCLONE_REMOTE?.trim() || undefined,
  maxDataLoss: process.env.BACKUP_MAX_DATA_LOSS,
  recoveryTarget: process.env.RECOVERY_TARGET_TIME,
  recoveryContact: process.env.BACKUP_RECOVERY_CONTACT?.trim() || undefined,
  keyHeldBy: process.env.BACKUP_KEY_HELD_BY?.trim() || undefined,
  schoolRecipient: process.env.BACKUP_AGE_RECIPIENT_SCHOOL?.trim() || undefined,
})

// ─── Derivation (pure) ───────────────────────────────────────────────────────────────────────────────

export interface BackupInputs {
  records: StreamRecord[]
  legacy: LegacyRecord | null
  journal: RestoreJournal | null
  settings: BackupSettings
  now: Date
  hostUptimeSeconds?: number
}

const DAY_MS = 86_400_000
const STARTUP_GRACE_SECONDS = 2 * 60 * 60

/** How long ago an instant was, as a bare duration ("3 days"), independent of anyone's time zone. */
function age(iso: string, now: Date): string {
  const ms = now.getTime() - new Date(iso).getTime()
  if (ms < 3_600_000) return 'less than an hour'
  const hours = Math.floor(ms / 3_600_000)
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`
  return `${Math.floor(ms / DAY_MS)} days`
}

/** A relative age for an instant in the past ("3 days ago"). */
export const ago = (iso: string, now: Date): string => `${age(iso, now)} ago`

const latest = (values: string[]): string | null =>
  values.length ? values.reduce((a, b) => (a > b ? a : b)) : null

/**
 * ⚑ EVERY BACKUP LINE NAMES ITS KIND (Duet trial, 2026-12-22). An administrator read "work up to 13:00"
 * and a later "23:00 success" as a contradiction: 23:00 was the pre-update backup, which covers
 * different work. Every line that names a backup takes its name from here.
 */
const KIND_WORDS: Record<BackupStream, string> = {
  daily: 'daily backup',
  weekly: 'weekly backup',
  monthly: 'monthly backup',
  premigrate: 'pre-update backup (made before installing an update)',
}
const kindSuffix = (stream: BackupStream): string => ` · ${KIND_WORDS[stream]}`
const capitalised = (words: string): string => words[0]!.toUpperCase() + words.slice(1)
const joinWords = (words: string[]): string =>
  words.length > 1
    ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
    : words.join('')

/** The newest `coversUntil` across the routine streams, and the routine backup it belongs to. */
function newestRoutine(routine: StreamRecord[]): { at: string; stream: BackupStream } | null {
  let newest: { at: string; stream: BackupStream } | null = null
  for (const r of routine) {
    for (const at of [...r.history, ...(r.lastSuccess ? [r.lastSuccess.coversUntil] : [])]) {
      if (!newest || at > newest.at) newest = { at, stream: r.stream }
    }
  }
  return newest
}

/** A removable destination is anything but an rclone `name:path` remote — the scripts' one rule
 *  (`external_kind` in `scripts/lib/backup-common.sh`); `backup-db.sh` requires a separate, marked mount. */
const isRemovableDestination = (destination: string | undefined): boolean =>
  !!destination && (destination.startsWith('/') || !destination.includes(':'))

const STAGE_WORDS: Record<FailureStage, (removable: boolean) => string> = {
  setup: () => 'the backup is not set up correctly on the server',
  lock: () => 'another backup was still running',
  destination: (removable) =>
    removable ? 'the backup drive is not connected' : 'the backup location could not be used',
  dump: () => 'the database could not be read',
  encrypt: () => 'the backup could not be encrypted',
  upload: (removable) =>
    removable ? 'the backup could not be written to the drive' : 'the backup could not be sent',
  record: () => 'the result could not be recorded',
  space: (removable) =>
    removable ? 'the backup drive is nearly full' : 'the server disk is nearly full',
}

/**
 * `check_marker`'s refusal (scripts/lib/backup-destinations.sh), as the record's reason. Only with a readable
 * ID: a damaged marker may be this installation's own, and `backup-db.sh --move-old` leaves it alone too.
 */
const MARKED_FOR_ANOTHER =
  /^Backup folder (.+) belongs to another installation \(its ID ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}), [^)]*?(?:, USB volume ([0-9a-f-]{8,64}))?\)/i

/** The place a failure's reason refuses for its marker. Never an online place. */
function refusedPlace(reason: string, settings: BackupSettings): RefusedPlace | undefined {
  const { destinationKind: place, destination } = settings
  // Not every USB record: an old one can outlive the setting, which may now name an online place.
  if (place !== 'disk' && !(place === 'usb' && isRemovableDestination(destination)))
    return undefined
  const [, folder, id, volume] = MARKED_FOR_ANOTHER.exec(reason) ?? []
  if (!folder || !id) return undefined
  if (place === 'usb' && !volume) return undefined
  return {
    place,
    refusal: createHash('sha256')
      .update(`${folder}\n${id}\n${volume ? `${volume.toLowerCase()}\n` : ''}`)
      .digest('hex'),
  }
}

const DISK_CAVEAT =
  ' This backup is on the server’s own disk. It will not survive disk failure, theft, fire or a reinstall wipe.'

const shortKey = (key: string): string =>
  key.length > 20 ? `${key.slice(0, 10)}…${key.slice(-6)}` : key

export function deriveBackupStatus(input: BackupInputs): BackupStatus {
  const { records, legacy, journal, settings, now, hostUptimeSeconds } = input
  const justStarted =
    hostUptimeSeconds !== undefined &&
    hostUptimeSeconds >= 0 &&
    hostUptimeSeconds < STARTUP_GRACE_SECONDS
  const removable =
    settings.destinationKind === 'usb' ||
    (settings.destinationKind !== 'disk' && isRemovableDestination(settings.destination))
  const routine = records.filter((r) => ROUTINE.includes(r.stream))
  const haveRecords = records.length > 0
  const statements: BackupStatement[] = []

  // ── A restore that is open goes first: it changes what every other line means. ──
  if (journal) statements.push(restoreStatement(journal))

  // ── Backup up to date: judged by coversUntil, never by upload time (A2). ──
  const newest = newestRoutine(routine)
  const usb = settings.destinationKind === 'usb'
  const configuredLimit = parseAgreement(usb ? settings.usbMaxAge : settings.maxDataLoss)
  const limit =
    configuredLimit.kind === 'unset'
      ? {
          kind: 'set' as const,
          ms: usb ? 30 * DAY_MS : 7 * DAY_MS,
          words: usb ? '30 days' : '1 week',
        }
      : configuredLimit
  const freshness = (state: StatementState, value: Text, detail?: Text): BackupStatement => ({
    key: 'freshness',
    label: 'Backup up to date',
    state,
    value,
    detail: settings.destinationKind === 'disk' ? [...(detail ?? []), DISK_CAVEAT] : detail,
  })
  if (!haveRecords) {
    statements.push(
      legacy
        ? freshness(
            'unknown',
            ['Unknown — history incomplete'],
            [
              'The newest record predates this version of the backup script and does not say which ' +
                'work it holds. The next backup will say.',
            ],
          )
        : freshness('unknown', ['No backup recorded on this server yet']),
    )
  } else if (!newest) {
    // ⚑ NO ROUTINE RECORD YET IS NOT "NO ROUTINE BACKUPS". After an update the first new-format record
    // is often a pre-update snapshot, while routine backups are still described only by the older file
    // — or have simply not run since records began. Until the records cover the period being judged,
    // the honest answer is "Unknown — history incomplete" (design A2; review 2026-10-21).
    const begun = earliest(records.map((r) => r.recordingSince))
    const window = limit.kind === 'set' ? limit.ms : 7 * DAY_MS
    // ⚑ The older file suppresses the finding only during that window, not forever: it stays on disk
    // after the switch, so treating its presence alone as "history incomplete" would hide a month with
    // no routine backup (review 2026-10-22).
    if (begun && now.getTime() - new Date(begun).getTime() < window) {
      statements.push(
        freshness(
          'unknown',
          ['Unknown — history incomplete'],
          begun
            ? ['Records began ', { at: begun }, '; no routine backup has been recorded since.']
            : [],
        ),
      )
    } else {
      statements.push(
        freshness(
          'attention',
          ['No recent routine backup recorded'],
          ['Routine backups need to be set up, or they are failing: see Last attempt.'],
        ),
      )
    }
  } else {
    const covered: Text = [
      `${capitalised(KIND_WORDS[newest.stream])} · covers work up to `,
      { at: newest.at },
    ]
    if (limit.kind === 'invalid') {
      statements.push(
        freshness(
          'attention',
          ['Backup limit not understood'],
          [
            ...covered,
            ` The server setting reads “${limit.raw}”; it should look like 12h, 1d or 1w.`,
          ],
        ),
      )
    } else if (now.getTime() - new Date(newest.at).getTime() > limit.ms) {
      const copy = `the newest ${KIND_WORDS[newest.stream]} is ${age(newest.at, now)} old.`
      statements.push(
        justStarted
          ? freshness('unknown', [
              'The server has just been switched on. The next backup will run soon. Newest backup: ',
              { at: newest.at },
              '.',
            ])
          : freshness(
              'attention',
              [
                `Overdue — ${copy} ${usb ? 'Plug in the backup drive.' : 'Ask your technician to check.'}`,
              ],
              covered,
            ),
      )
    } else {
      statements.push(
        freshness('ok', covered, [
          usb
            ? `USB reminder limit: ${limit.words}.`
            : configuredLimit.kind === 'unset'
              ? `Default backup limit: ${limit.words}.`
              : `Agreed limit: no more than ${limit.words} of work lost.`,
        ]),
      )
    }
  }

  // ── Routine backups: what actually happened over the last 7 days, not what a schedule intends. ──
  const routineStatement = (
    state: StatementState,
    value: Text,
    detail?: Text,
  ): BackupStatement => ({
    key: 'routine',
    label: 'Routine backups',
    state,
    value,
    detail,
  })
  const since = earliest(routine.map((r) => r.recordingSince))
  if (!haveRecords || !since) {
    statements.push(routineStatement('unknown', ['Unknown — history incomplete']))
  } else if (now.getTime() - new Date(since).getTime() < 7 * DAY_MS) {
    statements.push(
      routineStatement('unknown', [
        'Started ',
        { at: since, dayOnly: true },
        '. The first week is not finished yet.',
      ]),
    )
  } else {
    const history = routine.flatMap((r) => r.history).map((iso) => new Date(iso).getTime())
    let days = 0
    for (let i = 0; i < 7; i++) {
      const end = now.getTime() - i * DAY_MS
      if (history.some((t) => t <= end && t > end - DAY_MS)) days++
    }
    // Which routine backups ran in the week, so the line names what it counted.
    const kinds = ROUTINE.filter((stream) =>
      routine.some(
        (r) =>
          r.stream === stream &&
          r.history.some((iso) => now.getTime() - new Date(iso).getTime() < 7 * DAY_MS),
      ),
    )
    statements.push(
      days === 0
        ? justStarted
          ? routineStatement('unknown', ['Waiting for the next backup'])
          : routineStatement('attention', ['No recent routine backup recorded'])
        : routineStatement('ok', [
            `Recorded on ${days} of the last 7 days · ${joinWords(kinds)} backups`,
          ]),
    )
  }

  // ── Last attempt: the newest event of any stream. ──
  const events: Attempt[] = records.flatMap<Attempt>((r) =>
    r.lastAttempt
      ? [
          {
            at: r.lastAttempt.at,
            seq: r.lastAttempt.seq,
            stream: r.stream,
            failure: r.lastAttempt.outcome === 'failure' ? r.lastAttempt : null,
            notConnected: r.lastAttempt.outcome === 'notConnected',
          },
        ]
      : [],
  )
  const last = events.length ? events.reduce((a, b) => (isLater(b, a) ? b : a)) : null
  const refused = last?.failure ? refusedPlace(last.failure.reason, settings) : undefined
  if (last?.notConnected) {
    statements.push({
      key: 'lastAttempt',
      label: 'Last attempt',
      state: 'unknown',
      value: ['Not connected ', { at: last.at }, kindSuffix(last.stream)],
      detail: ['The USB drive was away from the server. Backup age is shown separately.'],
    })
  } else if (last && refused) {
    statements.push({
      key: 'lastAttempt',
      label: 'Last attempt',
      state: 'failed',
      value: [
        'Failed ',
        { at: last.at },
        `${kindSuffix(last.stream)}: this place holds backups from another server or an earlier installation`,
      ],
      detail: [
        'Those backups were not changed. New backups can start here after the old ones are moved aside.',
      ],
      moveOld: refused,
    })
  } else if (last?.failure) {
    statements.push({
      key: 'lastAttempt',
      label: 'Last attempt',
      state: 'failed',
      value: [
        'Failed ',
        { at: last.at },
        `${kindSuffix(last.stream)}: ${STAGE_WORDS[last.failure.stage](removable)}`,
      ],
      detail:
        removable && ['destination', 'upload'].includes(last.failure.stage)
          ? [
              "Connect the school's backup drive and run the backup. Then take the drive away " +
                'from the server.',
            ]
          : ['The technician can see the reason under Technical details below.'],
    })
  } else if (last) {
    statements.push({
      key: 'lastAttempt',
      label: 'Last attempt',
      state: 'ok',
      value: ['Succeeded ', { at: last.at }, kindSuffix(last.stream)],
    })
  } else {
    statements.push({
      key: 'lastAttempt',
      label: 'Last attempt',
      state: 'unknown',
      value: legacy
        ? ['A backup succeeded ', { at: legacy.completedAt }, kindSuffix(legacy.stream)]
        : ['No backup attempt recorded'],
      detail: legacy
        ? ['Failed attempts were not recorded before this version of the backup script.']
        : undefined,
    })
  }

  // ── The school's agreement (A3): displayed in Phase A, measured by Phase B. ──
  const target = parseAgreement(settings.recoveryTarget)
  statements.push({
    key: 'recoveryTime',
    label: 'Agreed recovery time',
    state: target.kind === 'set' ? 'ok' : 'attention',
    value:
      target.kind === 'set'
        ? [`Service back within ${target.words}`]
        : target.kind === 'invalid'
          ? ['Not understood']
          : ['Not agreed'],
    detail:
      target.kind === 'invalid'
        ? [`The server setting reads “${target.raw}”; it should look like 12h, 1d or 1w.`]
        : undefined,
  })

  // ── Full recovery: only a demonstrated Phase B recovery may change this line. ──
  statements.push({
    key: 'fullRecovery',
    label: 'Full recovery',
    state: 'attention',
    value: ['Not yet tested'],
    detail: [
      'Rebuilding this installation on another machine from its backups has not been tested. A ' +
        'backup existing is not the same as a recovery that has been shown to work.',
    ],
  })

  // ── Who recovers (A4): recorded, not verified. ──
  statements.push({
    key: 'contact',
    label: 'Who recovers',
    state: settings.recoveryContact ? 'ok' : 'attention',
    value: settings.recoveryContact
      ? [`Recorded as: ${settings.recoveryContact}`]
      : ['Not recorded'],
  })

  // ── The recovery key: who can open these backups, and where the private key is kept. ──
  const heldBy: Text = settings.keyHeldBy
    ? [`Recorded as kept in: ${settings.keyHeldBy}`]
    : ['Where the private key is kept is not recorded.']
  statements.push(
    settings.schoolKeyDamaged
      ? {
          key: 'recoveryKey',
          label: 'School recovery key',
          state: 'failed',
          value: ['The school key beside the backups is damaged.'],
          detail: [
            "Ask the technician to copy the key back from this school's USB backup drive.",
            ' Then have them run backup setup again from the server terminal.',
          ],
        }
      : settings.schoolRecipient
        ? {
            key: 'recoveryKey',
            label: 'School recovery key',
            state: settings.keyLockedAt || settings.keyHeldBy ? 'ok' : 'attention',
            value: settings.keyLockedAt
              ? ['Password-locked (set up ', { at: settings.keyLockedAt, dayOnly: true }, ')']
              : ['School recovery key configured'],
            detail: [
              ...(settings.keyLockedAt
                ? [
                    'Recovery needs the encrypted backup, school-recovery-key.age and the backup password. Keep the recovery sheet away from the server.',
                  ]
                : heldBy),
              " Backups are encrypted to this school's key as well as ARES's. Backups written " +
                'before this key was configured need the earlier school key or ARES.',
            ],
          }
        : {
            key: 'recoveryKey',
            label: 'School recovery key',
            state: 'attention',
            value: ['Recovery needs ARES'],
            detail: [
              ...heldBy,
              ' Only ARES holds a key that opens these backups, so a recovery needs ARES.',
            ],
          },
  )

  const recentRoutineSuccessAt =
    limit.kind === 'set'
      ? latest(
          routine.flatMap(({ lastSuccess }) => {
            if (!lastSuccess) return []
            const coveredAge = now.getTime() - Date.parse(lastSuccess.coversUntil)
            const completedAge = now.getTime() - Date.parse(lastSuccess.completedAt)
            return coveredAge >= 0 &&
              coveredAge <= limit.ms &&
              completedAge >= 0 &&
              completedAge <= limit.ms
              ? [lastSuccess.completedAt]
              : []
          }),
        )
      : null
  return { statements, recentRoutineSuccessAt, removable, technical: technicalDetails(input) }
}

interface Attempt {
  at: string
  seq?: number
  stream: BackupStream
  failure: BackupFailure | null
  notConnected?: boolean
}

/**
 * Is `a` a later attempt than `b`? The attempt number decides when both have one. Otherwise time does,
 * and a TIE goes to the failure: whole seconds cannot say which came last, and "Succeeded" is the
 * reading that could hide a problem (review 2026-10-21).
 */
function isLater(a: Attempt, b: Attempt): boolean {
  if (a.seq !== undefined && b.seq !== undefined) return a.seq > b.seq
  if (a.at !== b.at) return a.at > b.at
  return a.failure !== null && b.failure === null
}

function earliest(values: string[]): string | null {
  return values.length ? values.reduce((a, b) => (a < b ? a : b)) : null
}

function restoreStatement(journal: RestoreJournal): BackupStatement {
  const from = `the backup of ${journal.backupDate}`
  const base = { key: 'restore' as const, label: 'Restore' }
  switch (journal.state) {
    case 'provisional':
      if (journal.browserId && journal.undoUntil) {
        return {
          ...base,
          state: 'ok',
          value: [`Restored from ${from}`],
          detail: ['The old data stays on the server for 30 days.'],
        }
      }
      return {
        ...base,
        state: 'attention',
        value: [`Restored from ${from} — provisional`],
        detail: [
          'The database was replaced ',
          { at: journal.updatedAt },
          '. The previous data is kept until the server operator confirms the restore or undoes ' +
            'it. Work saved now would be lost if it is undone.',
        ],
      }
    case 'live-check-failed':
      // Not "undo" after a go-back (#848, review 2026-12-17): restore-db.sh refuses to undo one, because
      // the data it replaced belongs to the newer version, which this version cannot run.
      if (journal.goBack === '1') {
        return {
          ...base,
          state: 'failed',
          value: [
            'Went back to the version from before the last update — its check failed after starting',
          ],
          detail: [
            'The data from before that update was put back ',
            { at: journal.updatedAt },
            ", but the check after starting failed. The newer version's data is kept on the server. " +
              'It cannot be put back on this version, so this cannot be undone. Call ARES.',
          ],
        }
      }
      return {
        ...base,
        state: 'failed',
        value: [`Restored from ${from} — its check failed after starting`],
        detail: [
          'The previous data is kept. The server operator should undo this restore. Work saved now ' +
            'would be lost by undoing it.',
        ],
      }
    case 'accepted':
      // A go-back put back the database of the version installed before an update. The database it
      // replaced belongs to the newer version, so restore-db.sh refuses to undo it (#848).
      if (journal.goBack === '1') {
        return {
          ...base,
          state: 'ok',
          value: ['Went back to the version from before the last update'],
          detail: [
            'The data from before that update was put back ',
            { at: journal.updatedAt },
            ". The newer version's data is kept on the server for a technician. It cannot be " +
              'put back on this version, so this cannot be undone.',
          ],
        }
      }
      return {
        ...base,
        state: 'ok',
        value: [`Restored from ${from}; confirmed`],
        detail: [
          'The previous data is still kept on the server until the operator removes it; until ' +
            'then the restore can still be undone, which would lose work saved since.',
        ],
      }
    case 'undone':
      return {
        ...base,
        state: 'ok',
        value: [`A restore from ${from} was undone`],
        detail: ['The data from before the restore is live again.'],
      }
    case 'reversed':
      return { ...base, state: 'ok', value: ['The interrupted restore was cleared'] }
    case 'closed':
      return { ...base, state: 'ok', value: ['The old data was removed'] }
    case 'undo-approved':
    case 'undo-services-stopped':
    case 'undo-backed-up':
    case 'undo-swapped':
      return { ...base, state: 'attention', value: [`Undoing the restore from ${from}`] }
    case 'approved':
    case 'writers-stopped':
    case 'swapped':
    case 'starting':
      return { ...base, state: 'attention', value: [`Replacing the database from ${from}`] }
    default:
      return {
        ...base,
        state: 'attention',
        value: [`Preparing a restore from ${from}`],
        detail: ['Nothing has been replaced yet.'],
      }
  }
}

const technicalTime = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: KENYA_TIME_ZONE,
})
const kenyaTime = (iso: string): string => `${technicalTime.format(new Date(iso))} (Kenya time)`

function technicalDetails({ records, legacy, settings }: BackupInputs): BackupStatus['technical'] {
  const rows: BackupStatus['technical'] = [
    {
      label:
        settings.destinationKind === 'disk'
          ? 'Destination (BACKUP_DISK_DIR)'
          : 'Destination (BACKUP_RCLONE_REMOTE)',
      value: settings.destination
        ? `${settings.destinationKind === 'disk' ? 'The server disk' : isRemovableDestination(settings.destination) ? 'A removable drive' : 'A cloud location'}: ${settings.destination}`
        : 'Not set — no backups can run until this is set',
    },
  ]
  for (const stream of BACKUP_STREAMS) {
    const record = records.find((r) => r.stream === stream)
    if (!record) continue
    const s = record.lastSuccess
    rows.push({
      label: `${stream}: last success`,
      value: s
        ? `holds work up to ${kenyaTime(s.coversUntil)}; completed ${kenyaTime(s.completedAt)}; ${s.filename}, ${mb(s.encryptedBytes)}`
        : 'none recorded',
    })
    const attempt = record.lastAttempt
    if (attempt) {
      rows.push({
        label: `${stream}: last attempt`,
        value: `${kenyaTime(attempt.at)}: ${attempt.outcome === 'notConnected' ? 'not connected' : attempt.outcome}${attempt.outcome === 'failure' ? ` at ${attempt.stage}: ${attempt.reason}` : ''}`,
      })
    }
  }
  if (legacy) {
    rows.push({
      label: 'Older record (backup-status.json)',
      value: `${legacy.stream} backup completed ${kenyaTime(legacy.completedAt)}; ${legacy.filename}`,
    })
  }
  rows.push({
    label: 'School recipient (BACKUP_AGE_RECIPIENT_SCHOOL)',
    value: settings.schoolRecipient ? shortKey(settings.schoolRecipient) : 'Not set',
  })
  rows.push({
    label: 'Agreement and contact settings',
    value:
      'BACKUP_MAX_DATA_LOSS, RECOVERY_TARGET_TIME, BACKUP_RECOVERY_CONTACT, BACKUP_KEY_HELD_BY',
  })
  return rows
}

// ─── Reading (bounded, never throws) ─────────────────────────────────────────────────────────────────

/**
 * ⚑ THE FILESYSTEM GETS A DEADLINE, exactly like the network probe. These read a bind mount of a host
 * directory, and a wedged mount with no bound would hang the whole Manage page for the Site
 * Administrator who most likely opened it BECAUSE something was already broken. Failure and timeout
 * both collapse to `null`; the operator's next step is the same either way.
 */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  return Promise.race([work.catch(() => null), deadline]).finally(() => clearTimeout(timer))
}

/**
 * ⚑ BOUNDED BEFORE IT IS READ, AND THEN AGAIN AFTER. `stat` short-circuits an oversized file so it is
 * never slurped; the second check exists because a reported size is not a promise — a pipe or a
 * synthetic file can stat as 0 and still stream.
 */
async function readJson<T>(path: string, guard: (v: unknown) => v is T) {
  const file = await open(path, 'r')
  try {
    const metadata = await file.stat()
    if (!metadata.isFile() || metadata.size > MAX_RECORD_BYTES) return null
    const bytes = await file.readFile()
    if (bytes.byteLength > MAX_RECORD_BYTES) return null
    const value = decodeCachedJson(bytes, guard)
    return value === null ? null : { value, mtimeMs: metadata.mtimeMs }
  } finally {
    await file.close()
  }
}

const readStamped = <T>(path: string, guard: (v: unknown) => v is T) =>
  withDeadline(readJson(path, guard), READ_TIMEOUT_MS)

const read = async <T>(path: string, guard: (v: unknown) => v is T) =>
  (await readStamped(path, guard))?.value ?? null

export const readOpsRecord = read
export async function readRestoreJournal() {
  const journal = await read(RESTORE_JOURNAL_FILE, isRestoreJournal)
  if (!journal || typeof journal.backupTime !== 'string') return journal
  // The host stores the UTC date and time separately. Older records may have only the date.
  const time = /^(\d{2}:\d{2}) UTC$/.exec(journal.backupTime)?.[1]
  const at = `${journal.backupDate}T${time}:00Z`
  return isIsoUtcSeconds(at) ? { ...journal, backupDate: nairobiDay(new Date(at)) } : journal
}

interface DestinationEvidence {
  kind: BackupDestination
  records: StreamRecord[]
  legacy: LegacyRecord | null
  /** Never for `remote`: Navigator's file holds learners' names and marks. */
  navigator: NavigatorRecord | null
}

/** Old files are relocated once by backup-db.sh. The app reads one directory layout only. */
export async function collectBackupEvidence(settings: BackupSettings) {
  const [destinations, journal, setup, schoolKey] = await Promise.all([
    Promise.all(
      BACKUP_DESTINATIONS.map(async (kind) => {
        const [files, legacy, navigator] = await Promise.all([
          Promise.all(
            BACKUP_STREAMS.map(async (stream) => {
              const record = await read(
                join(BACKUP_RECORD_DIR, kind, `${stream}.json`),
                isStreamRecord,
              )
              return record?.stream === stream ? record : null
            }),
          ),
          read(join(BACKUP_RECORD_DIR, kind, 'backup-status.json'), isLegacyRecord),
          kind === 'remote'
            ? null
            : read(join(BACKUP_RECORD_DIR, kind, 'navigator.json'), isNavigatorRecord),
        ])
        return {
          kind,
          records: files.filter((r): r is StreamRecord => r !== null),
          legacy,
          navigator,
        }
      }),
    ),
    readRestoreJournal(),
    readStamped(join(OPS_DIR, 'backup-setup.json'), isSetupReceipt),
    readStamped(join(BACKUP_RECORD_DIR, 'school-key.json'), isSchoolKeyRecord),
  ])
  return {
    grouped: destinations.filter((d) =>
      d.kind === 'disk'
        ? settings.diskDir || d.records.length || d.legacy
        : d.kind === 'usb' ||
          d.records.length ||
          d.legacy ||
          (settings.destination && !isRemovableDestination(settings.destination)),
    ),
    journal,
    setup: setup?.value ?? null,
    // A new setup checks the key with the password and supersedes an older check by the backup job.
    schoolKey: setup && schoolKey && schoolKey.mtimeMs >= setup.mtimeMs ? schoolKey.value : null,
  }
}

interface SetupReceipt {
  version: 1
  installationId: string
  recipient: string
  keyCreatedAt: string
  completedAt: string
  keySha256?: string
}
const isSha256 = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

const isSetupReceipt = (value: unknown): value is SetupReceipt =>
  isObject(value) &&
  value.version === 1 &&
  typeof value.installationId === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.installationId) &&
  isBounded(value.recipient, 128) &&
  /^age1[a-z0-9]+$/.test(value.recipient) &&
  isIsoUtcSeconds(value.keyCreatedAt) &&
  isIsoUtcSeconds(value.completedAt) &&
  (value.keySha256 === undefined || isSha256(value.keySha256))

interface SchoolKeyRecord {
  recipient: string
  keySha256: string | null
  observedSha256: string | null
}
const isSchoolKeyRecord = (value: unknown): value is SchoolKeyRecord =>
  isObject(value) &&
  isBounded(value.recipient, 128) &&
  (value.keySha256 === null || isSha256(value.keySha256)) &&
  (value.observedSha256 === null || isSha256(value.observedSha256))

const PER_DESTINATION = new Set<BackupStatement['key']>(['freshness', 'routine', 'lastAttempt'])

const NAVIGATOR_MAX_AGE_MS = 2 * DAY_MS
const ASK_TECHNICIAN = 'Ask the ARES technician.'

/** Why the last copy of Navigator's backup failed, in words for the school. */
function navigatorFailureWords(stage: NavigatorFailure['stage'], kind: BackupDestination): string {
  switch (stage) {
    case 'access':
      return `${PRODUCT_NAME}'s backup can't read ${CLASSROOM_APP_NAME}'s backups. ${ASK_TECHNICIAN}`
    case 'source':
      return `${CLASSROOM_APP_NAME}'s newest backup file is missing or damaged. ${ASK_TECHNICIAN}`
    case 'space':
      return kind === 'usb'
        ? `The backup drive is nearly full. ${ASK_TECHNICIAN}`
        : `The server disk is nearly full. ${ASK_TECHNICIAN}`
    default:
      return `${CLASSROOM_APP_NAME}'s backup could not be copied. ${ASK_TECHNICIAN}`
  }
}

/**
 * One line per destination for the copy of Classroom Navigator's backup, and none on a server without
 * Navigator. Problems are in the line itself, not under "More", so nobody has to open it to see them.
 *
 * ⚑ NAVIGATOR'S AGE IS JUDGED NOW, like our own backups', not at the last look: if our hourly job stops, the
 * line must still become overdue. After a weekend with the server off it can show until that job looks again.
 * The newest look counts for every line: a record for a USB drive no longer in use says nothing about today.
 */
function navigatorEvidence(
  destinations: DestinationEvidence[],
  usbMaxAge: string | undefined,
  now: Date,
): {
  statements: BackupStatement[]
  technical: BackupStatus['technical']
} {
  const found = destinations.flatMap(({ kind, navigator }) =>
    navigator ? [{ kind, record: navigator }] : [],
  )
  const statements: BackupStatement[] = []
  const technical: BackupStatus['technical'] = []
  if (!found.length) return { statements, technical }
  const { lastAttempt: look, newest } = found.reduce((a, b) =>
    b.record.lastAttempt.seq > a.record.lastAttempt.seq ? b : a,
  ).record
  if (look.outcome === 'notInstalled') return { statements, technical }

  const warnings: { state: StatementState; text: Text }[] = []
  const usbLimit = parseAgreement(usbMaxAge || '30d')
  const lastError = newest?.lastError?.replace(/\s+/g, ' ').trim()
  if (lastError)
    warnings.push({
      state: 'failed',
      text: [` ${CLASSROOM_APP_NAME}'s last backup failed: ${lastError.replace(/\.$/, '')}.`],
    })
  const navigatorIsOld =
    !!newest?.createdAt && now.getTime() - Date.parse(newest.createdAt) > NAVIGATOR_MAX_AGE_MS
  if (navigatorIsOld)
    warnings.push({
      state: 'attention',
      text: [
        ` ${CLASSROOM_APP_NAME} has not made a backup since `,
        { at: newest!.createdAt!, dayOnly: true },
        '. Leave the server on at lunchtime, or ask the ARES technician.',
      ],
    })

  for (const { kind, record } of found) {
    const { lastAttempt: attempt, lastSuccess: copy } = record
    if (attempt.outcome === 'notInstalled') continue
    const place = kind === 'disk' ? 'Disk' : 'USB'
    const copyAgeLimit =
      kind === 'disk' ? NAVIGATOR_MAX_AGE_MS : usbLimit.kind === 'set' ? usbLimit.ms : undefined
    const copyIsOld =
      !!copy &&
      copyAgeLimit !== undefined &&
      now.getTime() - Date.parse(copy.createdAt) > copyAgeLimit
    const problems = [
      ...(attempt.outcome === 'failure'
        ? [
            {
              state: 'failed' as const,
              text: [` The last try failed. ${navigatorFailureWords(attempt.stage, kind)}`],
            },
          ]
        : []),
      ...warnings,
      ...(copyIsOld && !(kind === 'disk' && navigatorIsOld)
        ? [
            {
              state: 'attention' as const,
              text:
                kind === 'disk'
                  ? [
                      ` The copy on the server disk is from `,
                      { at: copy!.createdAt, dayOnly: true },
                      `. ${ASK_TECHNICIAN}`,
                    ]
                  : [
                      ` The copy on the USB drive is from `,
                      { at: copy!.createdAt, dayOnly: true },
                      '. Plug in the backup drive.',
                    ],
            },
          ]
        : []),
      ...(kind === 'usb' && usbLimit.kind === 'invalid'
        ? [
            {
              state: 'attention' as const,
              text: [` The USB backup age limit is not understood. ${ASK_TECHNICIAN}`],
            },
          ]
        : []),
    ]
    statements.push({
      key: `${kind}:navigator`,
      label: `${place} copy of ${CLASSROOM_APP_NAME}`,
      state: problems.some(({ state }) => state === 'failed')
        ? 'failed'
        : problems.length
          ? 'attention'
          : copy
            ? 'ok'
            : 'unknown',
      value: [
        ...(copy
          ? [`${CLASSROOM_APP_NAME}: last copy `, { at: copy.completedAt }, '.']
          : [`${CLASSROOM_APP_NAME}: no copy yet.`]),
        ...problems.flatMap(({ text }) => text),
        ...(kind === 'usb' && attempt.outcome === 'notConnected'
          ? [
              ` The USB drive was not connected at the last try, `,
              { at: attempt.at, dayOnly: true },
              '.',
            ]
          : []),
      ],
      detail: copy
        ? [`This copy holds ${CLASSROOM_APP_NAME}'s work up to `, { at: copy.createdAt }, '.']
        : undefined,
    })
    if (copy)
      technical.push({
        label: `${place}: ${CLASSROOM_APP_NAME}: last copy`,
        value: `made by ${CLASSROOM_APP_NAME} ${kenyaTime(copy.createdAt)}; copied ${kenyaTime(copy.completedAt)}; ${copy.filename}, ${mb(copy.sizeBytes)}`,
      })
    technical.push({
      label: `${place}: ${CLASSROOM_APP_NAME}: last attempt`,
      value: `${kenyaTime(attempt.at)}: ${
        attempt.outcome === 'failure'
          ? `failure at ${attempt.stage}: ${attempt.reason}`
          : attempt.outcome === 'notConnected'
            ? 'not connected'
            : attempt.outcome
      }`,
    })
  }
  return { statements, technical }
}

/** Each destination has its own finding: a fresh disk never hides an overdue USB. */
function deriveDestinationBackupStatus(
  destinations: DestinationEvidence[],
  settings: BackupSettings,
  journal: RestoreJournal | null,
  now: Date,
  hostUptimeSeconds: number | undefined,
): BackupStatus {
  const common = deriveBackupStatus({ records: [], legacy: null, journal, settings, now })
  const statements = common.statements.filter((s) => s.key === 'restore')
  const technical: BackupStatus['technical'] = []
  const recentSuccesses: string[] = []
  for (const { kind, records, legacy } of destinations) {
    const label = kind === 'disk' ? 'Disk' : kind === 'usb' ? 'USB' : 'Remote'
    if (
      kind === 'usb' &&
      !isRemovableDestination(settings.destination) &&
      !records.length &&
      !legacy
    ) {
      statements.push({
        key: 'usb:freshness',
        label: 'USB backup',
        state: 'unknown',
        value: ['None set up. Add a USB drive for a backup that can leave the building.'],
      })
      continue
    }
    // The default folder is skipped until someone creates it (`backup-db.sh`), so no record yet means
    // the disk copy was never set up, not that it is failing. A folder someone chose is judged normally.
    if (kind === 'disk' && settings.diskDir === DEFAULT_DISK_DIR && !records.length && !legacy) {
      statements.push({
        key: 'disk:freshness',
        label: 'Disk backup',
        state: 'unknown',
        value: [
          'None set up. Ask the technician to create the disk backup folder (OPS.md, “After a program update”).',
        ],
      })
      continue
    }
    const destinationSettings = {
      ...settings,
      destinationKind: kind,
      destination: kind === 'disk' ? settings.diskDir : settings.destination,
    }
    const result = deriveBackupStatus({
      records,
      legacy,
      journal: null,
      settings: destinationSettings,
      now,
      hostUptimeSeconds,
    })
    if (result.recentRoutineSuccessAt) recentSuccesses.push(result.recentRoutineSuccessAt)
    for (const statement of result.statements.filter((s) => PER_DESTINATION.has(s.key))) {
      statements.push({
        ...statement,
        value:
          statement.key === 'freshness' && statement.state === 'ok'
            ? ['Up to date — ', ...statement.value]
            : statement.value,
        key: `${kind}:${statement.key}` as BackupStatement['key'],
        label:
          statement.key === 'freshness'
            ? `${label} backup`
            : `${label} ${statement.label.toLowerCase()}`,
      })
    }
    technical.push(...result.technical.map((row) => ({ ...row, label: `${label}: ${row.label}` })))
  }
  const navigator = navigatorEvidence(destinations, settings.usbMaxAge, now)
  statements.push(...navigator.statements)
  technical.push(...navigator.technical)
  statements.push(
    ...common.statements.filter((s) => s.key !== 'restore' && !PER_DESTINATION.has(s.key)),
  )
  return {
    statements,
    technical,
    recentRoutineSuccessAt: latest(recentSuccesses),
    removable: destinations.some((d) => d.kind === 'usb'),
  }
}

function readHostUptime(): number | undefined {
  // The Linux app container shares the host's boot clock. Process uptime resets on an app restart.
  try {
    return uptime()
  } catch {
    return undefined
  }
}

export async function collectBackupStatus(now = new Date()): Promise<BackupStatus> {
  const settings = backupSettingsFromEnv()
  const evidence = await collectBackupEvidence(settings)
  if (evidence.setup && evidence.setup.recipient === settings.schoolRecipient) {
    settings.keyLockedAt = evidence.setup.keyCreatedAt
    const check = evidence.schoolKey
    if (check && check.recipient === settings.schoolRecipient) {
      const expected = evidence.setup.keySha256 ?? check.keySha256
      settings.schoolKeyDamaged = expected === null || expected !== check.observedSha256
    }
  }
  return deriveDestinationBackupStatus(
    evidence.grouped,
    settings,
    evidence.journal,
    now,
    readHostUptime(),
  )
}
