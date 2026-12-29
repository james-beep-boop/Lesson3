/**
 * Start-up recovery for jobs a dead app process left behind (issue 1324): power cut, reboot, crash.
 *
 * PAYLOAD GAP: the runner sets `processing` when it claims a job and clears it only when the job ends
 * (installed `queues/operations/runJobs/index.js`, `runJob/index.js`, `errors/handleTaskError.js`). It
 * claims only rows where `processing` is false and has no timeout, so a job whose process died is
 * never run again and never fails. School setup then says "importing" for ever, and the scheduler
 * never queues a nightly task again, because its unfinished row still counts as running.
 *
 * ⚑ SAFE ONLY WITH ONE APP CONTAINER, before its job runner starts. Payload runs `onInit` to the end
 * before it starts the `autoRun` crons (`BasePayload.init`), and only the app container runs jobs, so
 * at that moment every unfinished `processing` row belongs to an earlier process. The caller must skip
 * this outside the Next server: `payload run` scripts also run `onInit`, while the app is live. A
 * second app container would need a lease on each job instead.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload, TaskType } from 'payload'

import { removeAbandonedFiles } from '../ingest/importSupportingFiles'
import { SETUP_MATERIALS_TASK } from '../ingest/schoolSetup/run'
import { removeOtherSetupZips } from '../ingest/schoolSetup/zipSnapshot'
import { poolDb, rowsOf } from '../lib/txDb'

/** What to do with each task's interrupted job. The type makes a new task choose. */
const AFTER_INTERRUPTION: Record<Exclude<TaskType, 'inline'>, 'run again' | 'fail'> = {
  // The Site Administrator decides: "Start again" checks the ZIPs afresh, or they skip. The import is
  // one transaction, so an interrupted one left nothing in the database. The exception, an import that
  // had already committed, is run again: see `committedImport` below.
  setupTeachingMaterials: 'fail',
  // The upload's state was in the dead process's memory, so there is nothing left to run.
  aresUpload: 'fail',
  // The email may have gone out just before the stop, and a send is never repeated (`retries: 0`).
  // The sender can send it again; a message still shows as unread in the app.
  emailVersionArtifact: 'fail',
  messagePing: 'fail',
  // Start-up queues a scan itself (`enqueueWarmLessonPlans`). This job may already have queued its next
  // step, so running it again could leave two scans going.
  warmLessonPlans: 'fail',
  // These only fill the file cache, under keys made from the content, and skip files already there.
  generateVersionArtifact: 'run again',
  prewarmDeckArtifacts: 'run again',
  // Without the link a person cannot sign in. Both tasks retry already, and a second email is harmless:
  // it carries the account's current link, or is not sent when the link was used.
  passwordResetEmail: 'run again',
  accountConfirmationEmail: 'run again',
  // Nightly clean-up and counts: each pass works from what is still in the database.
  expireEditRecovery: 'run again',
  purgeDeletedItems: 'run again',
  usageCounts: 'run again',
}

/** A job that itself brings the server down must not do so at every start. */
const MAX_TRIES = 3

const interrupted = sql`
  "processing" IS TRUE AND "completed_at" IS NULL AND "has_error" IS NOT TRUE
`

export async function recoverInterruptedJobs(payload: Payload): Promise<void> {
  const db = poolDb(payload)
  const failTasks = Object.entries(AFTER_INTERRUPTION)
    .filter(([, action]) => action === 'fail')
    .map(([task]) => sql`${task}`)
  // The import saves `setupPreparation` in its own transaction ("Use these" clears it), so once it is
  // there the materials are installed. Failing that job would report them ready with their Word, PDF
  // and PowerPoint files never queued. Run again, the job only does what was left.
  const settings = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
  const committedImport = (settings.setupPreparation && settings.setupMaterialsJobId) || 0
  const error = JSON.stringify({ message: 'Interrupted: the server stopped during this job' })
  const failed = rowsOf(
    await db.execute(sql`
      UPDATE "payload_jobs"
      SET "processing" = false, "has_error" = true, "error" = ${error}::jsonb,
        "total_tried" = COALESCE("total_tried", 0) + 1, "updated_at" = now()
      WHERE ${interrupted}
        AND (("task_slug" IN (${sql.join(failTasks, sql`, `)}) AND "id" <> ${committedImport})
          OR COALESCE("total_tried", 0) + 1 >= ${MAX_TRIES})
      RETURNING "id", "task_slug" AS "task",
        extract(epoch FROM "created_at") * 1000 AS "queuedAt"
    `),
  )
  const released = rowsOf(
    await db.execute(sql`
      UPDATE "payload_jobs"
      SET "processing" = false, "total_tried" = COALESCE("total_tried", 0) + 1, "updated_at" = now()
      WHERE ${interrupted}
      RETURNING "id", "task_slug" AS "task"
    `),
  )
  // A ZIP sent from a phone stays on disk until its import ends. A dead import never reached its own
  // clean-up, and the ZIP can fill the disk before the next one.
  try {
    const waiting = rowsOf(
      await db.execute(sql`
        SELECT "input" -> 'selection' ->> 'ticket' AS "ticket" FROM "payload_jobs"
        WHERE "task_slug" = ${SETUP_MATERIALS_TASK}
          AND "completed_at" IS NULL AND "has_error" IS NOT TRUE
      `),
    )
    await removeOtherSetupZips(new Set(waiting.map(({ ticket }) => ticket)))
  } catch (err) {
    payload.logger.error({ err }, 'Could not remove old school setup ZIPs')
  }
  if (!failed.length && !released.length) return
  payload.logger.warn(
    { failed: failed.map(({ id, task }) => ({ id, task })), released },
    'Recovered jobs interrupted when the server stopped',
  )
  // The same goes for the documents and pictures a dead import stored.
  for (const { task, queuedAt } of failed) {
    if (task !== 'setupTeachingMaterials' && task !== 'aresUpload') continue
    try {
      await removeAbandonedFiles(payload, Number(queuedAt))
    } catch (err) {
      payload.logger.error({ err, task }, 'Could not remove the files of an interrupted import')
    }
  }
}
