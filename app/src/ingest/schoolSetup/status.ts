import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { teachingMaterialsProgress } from '../../lib/setupProgress'
import { poolDb, poolTransaction, rowsOf } from '../../lib/txDb'
import type { SystemSetting } from '../../payload-types'
import { isObject } from '../resourceLinks'
import { newestMaterialsDate } from './installed'
import { countNotPreparedItems } from './preparedItems'
import { hasPreparation, preparationJobs, type SetupPreparation } from './preparation'

async function preparationProgress(
  payload: Payload,
  settings: SystemSetting,
  prep: SetupPreparation,
) {
  const plans = [...new Set(prep.plans)]
  const decks = [...new Set(prep.decks)]
  const total = plans.length + decks.length
  const jobId = settings.setupMaterialsJobId ?? null
  const prepForImport = sql`setup_materials_job_id IS NOT DISTINCT FROM ${jobId}`
  const matches = (value: SetupPreparation) =>
    sql`${prepForImport} AND setup_preparation = ${JSON.stringify(value)}::jsonb`
  const jobs = prep.completion ? [] : await preparationJobs(payload, prep)
  const pending = new Set(jobs.filter(({ failed }) => !failed).map(({ item }) => item))
  const failed = new Set(jobs.filter(({ failed }) => failed).map(({ item }) => item))
  const failedCount = prep.completion?.failedCount ?? failed.size
  let completion = prep.completion
  let capacitySkipped = prep.capacitySkipped === true
  const queueFailed = prep.queueFailed === true || prep.queueing === true
  const common = {
    cleanupWarnings: prep.cleanupWarnings,
    total,
    preparationId: `${jobId ?? ''}:${prep.startedAt}`,
  }

  if (pending.size) {
    if (!prep.jobIds) {
      // Older records are bound to the observed jobs on their first read.
      const saved = { ...prep, jobIds: jobs.map(({ id }) => id) }
      await poolDb(payload).execute(sql`
        UPDATE system_settings SET setup_preparation = ${JSON.stringify(saved)}::jsonb
        WHERE ${matches(prep)}
      `)
    }
    const done = total - new Set([...pending, ...failed]).size
    return {
      ...common,
      state: 'preparing',
      progress: teachingMaterialsProgress(done, total),
      done,
      failedCount,
    } as const
  }

  // Earlier releases saved only job outcomes. The cache today cannot tell us what was there
  // when that import finished.
  if (!completion) {
    // Claim the current import before reading the cache. Concurrent polls can retry instead of
    // waiting on a connection while the winner batches the reads and saves the snapshot.
    const snapshot = await poolTransaction(payload, async (db) => {
      const [row] = rowsOf(
        await db.execute(sql`
        SELECT setup_preparation FROM system_settings
        WHERE ${prepForImport} AND setup_preparation ->> 'startedAt' = ${prep.startedAt}
        FOR UPDATE SKIP LOCKED
      `),
      )
      const current = row?.setup_preparation
      if (!hasPreparation(current)) return null
      if (current.completion) return current
      const missing = await countNotPreparedItems(payload, plans, decks)
      const completion = {
        at: new Date().toISOString(),
        failedCount,
        notPreparedCount: missing,
      }
      const saved = { ...current, jobIds: current.jobIds ?? jobs.map(({ id }) => id), completion }
      await db.execute(sql`
        UPDATE system_settings SET setup_preparation = ${JSON.stringify(saved)}::jsonb
        WHERE ${matches(current)}
      `)
      return saved
    })
    if (!snapshot?.completion) {
      return {
        ...common,
        state: 'preparing',
        progress: 'Checking prepared items.',
        done: 0,
        failedCount,
      } as const
    }
    completion = snapshot.completion
    capacitySkipped = snapshot.capacitySkipped === true
  }

  const { notPreparedCount } = completion
  const state = queueFailed
    ? 'preparationFailed'
    : notPreparedCount === undefined
      ? completion.failedCount
        ? 'partlyReady'
        : 'completionUnknown'
      : total === 0
        ? 'nothingToPrepare'
        : notPreparedCount
          ? 'partlyReady'
          : 'ready'
  return {
    ...common,
    state,
    progress: state === 'ready' ? teachingMaterialsProgress(total, total) : undefined,
    done: notPreparedCount === undefined ? undefined : total - notPreparedCount,
    notPreparedCount,
    failedCount: completion.failedCount,
    capacitySkipped,
  } as const
}

export async function readSetupProgress(payload: Payload, initialSettings: SystemSetting) {
  let settings = initialSettings
  let importing = false
  if (
    settings.setupMaterialsJobId &&
    (!hasPreparation(settings.setupPreparation) || settings.setupPreparation.queueing)
  ) {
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
  if (importing && (!hasPreparation(prep) || prep.queueing))
    return { ...base, state: 'importing' } as const
  if (hasPreparation(prep)) {
    return { ...base, ...(await preparationProgress(payload, settings, prep)) }
  }
  if (!settings.setupMaterialsJobId) return { ...base, state: 'empty' } as const
  if (isObject(prep) && prep.installed === true) {
    return {
      ...base,
      state: 'preparationFailed',
      preparationId: String(settings.setupMaterialsJobId),
      notPreparedCount: undefined,
      capacitySkipped: false,
    } as const
  }
  return { ...base, state: 'importFailed' } as const
}

export async function setupStatus(payload: Payload, settings: SystemSetting) {
  const status = await readSetupProgress(payload, settings)
  if (status.state === 'importing' || status.state === 'preparing') return status
  // The phone check compares with the installed materials even if setup was skipped or failed.
  return { ...status, materialsDate: await newestMaterialsDate(payload) }
}

export type SetupStatus = Awaited<ReturnType<typeof setupStatus>>
export type SetupProgress = Awaited<ReturnType<typeof readSetupProgress>>
