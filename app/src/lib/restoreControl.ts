import { join } from 'node:path'

import {
  backupWithoutNotes,
  isBackupId,
  isRestoreId,
  type RestoreJobRequest,
  type RestoreJobResult,
} from './backupJobProtocol'
import { isIsoUtcSeconds, OPS_DIR, readOpsRecord, readRestoreJournal } from './backupStatus'

type RestoreReceipt = {
  id: string
  job: RestoreJobRequest['job']
  target: string
  actorId: number
  actorHex: string
  at: string
  result: RestoreJobResult
}

const results: readonly RestoreJobResult[] = [
  'incomplete',
  'restore-finished',
  'restore-failed',
  'refused',
  'busy',
  'list-failed',
  'key-missing',
]

function isReceipt(value: unknown): value is RestoreReceipt {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<RestoreReceipt>
  return (
    isRestoreId(row.id) &&
    typeof row.target === 'string' &&
    ((row.job === 'restore' && isBackupId(row.target)) ||
      ((row.job === 'undo' || row.job === 'resume') && isRestoreId(row.target))) &&
    Number.isSafeInteger(row.actorId) &&
    typeof row.actorHex === 'string' &&
    /^([0-9a-f]{2}){1,512}$/.test(row.actorHex) &&
    isIsoUtcSeconds(row.at) &&
    row.result !== undefined &&
    results.includes(row.result)
  )
}

export async function readRestoreControl() {
  const [journal, receipt] = await Promise.all([
    readRestoreJournal(),
    readOpsRecord(join(OPS_DIR, 'restore-browser-job.json'), isReceipt),
  ])
  return {
    journal: journal && {
      state: journal.state,
      id: journal.browserId || null,
      backupDate: journal.backupDate,
      undoUntil: journal.undoUntil || null,
      ...(typeof journal.backup === 'string' && backupWithoutNotes(journal.backup)
        ? { notesOmitted: true }
        : {}),
      canUndo:
        !!journal.browserId &&
        (journal.state === 'live-check-failed' ||
          ((journal.state === 'provisional' || journal.state === 'accepted') &&
            !!journal.undoUntil &&
            Date.parse(journal.undoUntil) > Date.now())),
    },
    receipt: receipt && {
      id: receipt.id,
      job: receipt.job,
      target: receipt.target,
      actorId: receipt.actorId,
      actor: Buffer.from(receipt.actorHex, 'hex').toString('utf8'),
      at: receipt.at,
      result: receipt.result,
    },
  }
}

export type RestoreControl = Awaited<ReturnType<typeof readRestoreControl>>
