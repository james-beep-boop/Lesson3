/**
 * The browser's calls to the backup control endpoints, and what their answers mean. Each screen
 * still writes its own messages; this file only says which kind of answer came back.
 */

import type { BackupJobRequest, BackupRecentResponse } from '../../lib/backupJobProtocol'

const runUrl = '/api/backup-control/run'
const recentUrl = '/api/backup-control/recent'

/**
 * Why the server did not start a job: `busy` (409, another job is running), `offline` (403, for
 * example off-site backup while the school is not online) or `unavailable` (anything else).
 */
export type RunRefusal = 'busy' | 'offline' | 'unavailable'

/**
 * `status` is the HTTP status. It is undefined when no usable answer came: the connection was lost
 * or the answer was not JSON.
 */
type RunReply<T> =
  | { ok: true; body: T }
  | { ok: false; refusal: RunRefusal; status?: number; teachingMaterialsBusy?: true }

export async function runBackupJob<T = unknown>(
  request: BackupJobRequest,
  signal?: AbortSignal,
): Promise<RunReply<T>> {
  let response: Response
  try {
    response = await fetch(runUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    })
  } catch {
    return { ok: false, refusal: 'unavailable' }
  }
  if (response.status === 409) {
    if (request.job === 'setup') {
      const body = await response.json().catch(() => null)
      if (body?.errors?.[0]?.data?.teachingMaterialsBusy === true) {
        return { ok: false, refusal: 'busy', status: 409, teachingMaterialsBusy: true }
      }
    }
    return { ok: false, refusal: 'busy', status: 409 }
  }
  if (response.status === 403) return { ok: false, refusal: 'offline', status: 403 }
  if (!response.ok) return { ok: false, refusal: 'unavailable', status: response.status }
  try {
    return { ok: true, body: (await response.json()) as T }
  } catch {
    return { ok: false, refusal: 'unavailable' }
  }
}

/** One answer from the recent endpoint. `status` is undefined when no answer came (a lost connection). */
export type RecentReply =
  { ok: true; status: number; data: BackupRecentResponse } | { ok: false; status?: number }

export async function readRecent(signal?: AbortSignal): Promise<RecentReply> {
  try {
    const response = await fetch(recentUrl, { signal })
    if (!response.ok) return { ok: false, status: response.status }
    return { ok: true, status: response.status, data: await response.json() }
  } catch {
    return { ok: false }
  }
}
