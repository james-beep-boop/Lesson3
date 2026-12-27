import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { teachingMaterialsProgress } from '../../lib/setupProgress'
import { poolDb } from '../../lib/txDb'
import type { SystemSetting } from '../../payload-types'
import { isObject } from '../resourceLinks'
import { newestMaterialsDate } from './installed'
import { hasPreparation, preparationJobs, type SetupPreparation } from './preparation'

async function preparationProgress(
  payload: Payload,
  settings: SystemSetting,
  prep: SetupPreparation,
) {
  const total = new Set(prep.plans).size + new Set(prep.decks).size
  let pendingCount = 0
  let failedCount = prep.completion?.failedCount ?? 0
  let done = total - failedCount

  if (!prep.completion) {
    const jobs = await preparationJobs(payload, prep)
    const pending = new Set(jobs.filter(({ failed }) => !failed).map(({ file }) => file))
    const failed = new Set(jobs.filter(({ failed }) => failed).map(({ file }) => file))
    pendingCount = pending.size
    failedCount = failed.size
    done = total - new Set([...pending, ...failed]).size
    if (!prep.jobIds || !pendingCount) {
      // Older records are bound to the observed jobs on their first read. Once work ends, keep
      // the result even after job pruning. The conditional write cannot replace a newer import
      // or another request's snapshot. Match only this setup field so school settings stay intact.
      const saved: SetupPreparation = { ...prep, jobIds: prep.jobIds ?? jobs.map(({ id }) => id) }
      if (!pendingCount) saved.completion = { at: new Date().toISOString(), failedCount }
      await poolDb(payload).execute(sql`
        UPDATE system_settings
        SET setup_preparation = ${JSON.stringify(saved)}::jsonb
        WHERE setup_materials_job_id IS NOT DISTINCT FROM ${settings.setupMaterialsJobId ?? null}
          AND setup_preparation = ${JSON.stringify(prep)}::jsonb
      `)
    }
  }

  return {
    cleanupWarnings: prep.cleanupWarnings,
    state: pendingCount ? 'preparing' : failedCount ? 'renderFailed' : 'ready',
    progress: teachingMaterialsProgress(done, total),
    done,
    total,
    failedCount,
    preparationId: `${settings.setupMaterialsJobId ?? ''}:${prep.startedAt}`,
  } as const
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
    return { ...base, ...(await preparationProgress(payload, settings, prep)) }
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
