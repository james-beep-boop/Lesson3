import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { teachingMaterialsProgress } from '../../lib/setupProgress'
import { poolDb, rowsOf } from '../../lib/txDb'
import type { SystemSetting } from '../../payload-types'
import type { CleanupWarning } from '../aresUpload/types'
import { isObject } from '../resourceLinks'
import { newestMaterialsDate } from './installed'

type Preparation = {
  plans: unknown[]
  decks: unknown[]
  startedAt: string
  cleanupWarnings?: unknown
}

function hasPreparation(prep: unknown): prep is Preparation {
  return (
    isObject(prep) &&
    Array.isArray(prep.plans) &&
    Array.isArray(prep.decks) &&
    typeof prep.startedAt === 'string'
  )
}

export async function readSetupProgress(payload: Payload, initialSettings: SystemSetting) {
  let settings = initialSettings
  let importing = false
  if (settings.setupMaterialsJobId && !hasPreparation(settings.setupPreparation)) {
    const job = await payload.findByID({
      collection: 'payload-jobs',
      id: settings.setupMaterialsJobId,
      depth: 0,
      disableErrors: true,
      select: { hasError: true, completedAt: true },
    })
    importing = Boolean(job && !job.hasError && !job.completedAt)
    // Preparation is saved before the import job completes. The job may have completed (and
    // been removed) since the caller read settings. Check again before reporting a failure.
    if (!importing) {
      settings = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
      if (settings.setupMaterialsJobId !== initialSettings.setupMaterialsJobId)
        importing = Boolean(settings.setupMaterialsJobId)
    }
  }

  const [plans, decks] = await Promise.all([
    payload.count({ collection: 'lesson-plans', where: { officialVersion: { exists: true } } }),
    payload.count({ collection: 'decks', where: { officialVersion: { exists: true } } }),
  ])
  const base = {
    planCount: plans.totalDocs,
    deckCount: decks.totalDocs,
    finished: Boolean(settings.setupFinishedAt),
    skipped: Boolean(settings.setupMaterialsSkipped),
    teachers: settings.setupTeachersAdded ?? 0,
  }
  const prep = settings.setupPreparation
  if (hasPreparation(prep)) {
    const plans = new Set(prep.plans)
    const decks = new Set(prep.decks)
    const pending = new Set<string>()
    const failed = new Set<string>()
    const rows =
      plans.size || decks.size
        ? rowsOf(
            await poolDb(payload).execute(sql`
      SELECT task_slug AS task, input, has_error
      FROM payload_jobs
      WHERE task_slug IN ('generateVersionArtifact', 'prewarmDeckArtifacts')
        AND completed_at IS NULL
        AND (has_error IS NOT TRUE OR created_at >= ${prep.startedAt}::timestamptz)
    `),
          )
        : []
    for (const row of rows) {
      if (!isObject(row.input)) continue
      const plan = row.task === 'generateVersionArtifact'
      const id = plan ? row.input.versionId : row.input.deckVersionId
      if ((plan ? plans : decks).has(id))
        (row.has_error ? failed : pending).add(`${row.task}:${id}`)
    }
    const failedCount = [...failed].filter((id) => !pending.has(id)).length
    const total = plans.size + decks.size
    const done = total - pending.size - failedCount
    return {
      ...base,
      cleanupWarnings: prep.cleanupWarnings as CleanupWarning[] | undefined,
      state: failedCount ? 'renderFailed' : pending.size ? 'preparing' : 'ready',
      progress: teachingMaterialsProgress(done, total),
      done,
      total,
    } as const
  }
  if (!settings.setupMaterialsJobId) return { ...base, state: 'empty' } as const
  return {
    ...base,
    state: importing
      ? 'importing'
      : isObject(prep) && prep.installed === true
        ? 'ready'
        : 'importFailed',
  } as const
}

export async function setupStatus(payload: Payload, settings: SystemSetting) {
  const status = await readSetupProgress(payload, settings)
  if (status.state === 'importing' || status.state === 'preparing') return status
  // The phone check compares with the installed materials even if setup was skipped or failed.
  return { ...status, materialsDate: await newestMaterialsDate(payload) }
}

export type SetupStatus = Awaited<ReturnType<typeof setupStatus>>
export type SetupProgress = Awaited<ReturnType<typeof readSetupProgress>>
