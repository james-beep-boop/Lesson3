import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { SETUP_RECHECK_MS, teachingMaterialsProgress } from '../../lib/setupProgress'
import { poolDb, poolTransaction, rowsOf } from '../../lib/txDb'
import type { SystemSetting } from '../../payload-types'
import { isObject } from '../resourceLinks'
import { newestMaterialsDate } from './installed'
import { checkPreparedItems } from './preparedItems'
import { hasPreparation, preparationJobs, type SetupPreparation } from './preparation'

function needsCacheCheck({ completion, startupFailed }: SetupPreparation) {
  return (
    !completion ||
    (!startupFailed &&
      (completion.notPreparedCount ?? 0) > 0 &&
      Date.now() - Date.parse(completion.at) >= SETUP_RECHECK_MS)
  )
}

async function preparationProgress(
  payload: Payload,
  settings: SystemSetting,
  prep: SetupPreparation,
) {
  const plans = [...new Set(prep.plans)]
  const decks = [...new Set(prep.decks)]
  const targetCount = plans.length + decks.length
  const jobId = settings.setupMaterialsJobId ?? null
  const prepForImport = sql`setup_materials_job_id IS NOT DISTINCT FROM ${jobId}`
  const matches = (value: SetupPreparation) =>
    sql`${prepForImport} AND setup_preparation = ${JSON.stringify(value)}::jsonb`
  const jobs =
    prep.completion || prep.startupFailed ? undefined : await preparationJobs(payload, prep)
  const pending = new Set(jobs?.filter(({ failed }) => !failed).map(({ item }) => item))
  const failed = new Set(jobs?.filter(({ failed }) => failed).map(({ item }) => item))
  const common = {
    cleanupWarnings: prep.cleanupWarnings,
    preparationId: `${jobId ?? ''}:${prep.startedAt}`,
  }

  if (pending.size) {
    if (!prep.jobIds && jobs) {
      // Older records are bound to the observed jobs on their first read.
      const saved = { ...prep, jobIds: jobs.map(({ id }) => id) }
      await poolDb(payload).execute(sql`
        UPDATE system_settings SET setup_preparation = ${JSON.stringify(saved)}::jsonb
        WHERE ${matches(prep)}
      `)
    }
    const done = targetCount - new Set([...pending, ...failed]).size
    return {
      ...common,
      state: 'preparing',
      progress: teachingMaterialsProgress(done, targetCount),
      total: targetCount,
      done,
      failedCount: failed.size,
    } as const
  }

  let checked = prep
  // Earlier releases that saved only job outcomes still have no measured count to refresh.
  if (needsCacheCheck(prep)) {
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
      if (!needsCacheCheck(current)) return current
      const cache = await checkPreparedItems(payload, plans, decks)
      // A failed job-list read can still confirm readiness, but missing files may have jobs in flight.
      if (!current.completion && jobs === null && cache.notPreparedCount > 0) return null
      const completion = {
        at: new Date().toISOString(),
        failedCount: current.completion?.failedCount ?? failed.size,
        ...cache,
      }
      const saved = { ...current, jobIds: current.jobIds ?? jobs?.map(({ id }) => id), completion }
      await db.execute(sql`
        UPDATE system_settings SET setup_preparation = ${JSON.stringify(saved)}::jsonb
        WHERE ${matches(current)}
      `)
      return saved
    })
    if (snapshot) checked = snapshot
  }
  const { completion } = checked
  if (!completion) {
    return {
      ...common,
      state: 'preparing',
      progress: 'Checking prepared items.',
      total: targetCount,
      done: undefined,
      failedCount: failed.size,
    } as const
  }

  const total = completion.total ?? targetCount
  const { notPreparedCount } = completion
  // A record left at queueing can already have jobs or files. Only an explicit startup
  // failure or a legacy failure before target discovery gives a definite startup warning.
  const startupFailed = checked.startupFailed || (checked.queueFailed && targetCount === 0)
  const state = startupFailed
    ? 'preparationFailed'
    : notPreparedCount === undefined
      ? completion.failedCount
        ? 'partlyReady'
        : 'completionUnknown'
      : targetCount === 0
        ? 'nothingToPrepare'
        : notPreparedCount
          ? 'partlyReady'
          : 'ready'
  return {
    ...common,
    state,
    total,
    progress: state === 'ready' ? teachingMaterialsProgress(total, total) : undefined,
    done: notPreparedCount === undefined ? undefined : total - notPreparedCount,
    notPreparedCount,
    failedCount: completion.failedCount,
    capacitySkipped: checked.capacitySkipped === true,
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
