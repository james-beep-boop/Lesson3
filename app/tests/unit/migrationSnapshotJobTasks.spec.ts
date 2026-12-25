/**
 * Payload writes each new migration from the difference between the schema and the NEWEST Drizzle
 * snapshot (`src/migrations/*.json`). A hand-written migration that changes the schema must
 * therefore also leave a snapshot that includes its change, or the next `payload migrate:create`
 * writes the change a second time and that migration fails on deploy (issue 653: the job task enums
 * were extended by `20261207_050000_prewarm_deck_artifacts_task` without one).
 *
 * This pins the job task enums, the part of the schema the job tasks own: both enums in the newest
 * snapshot list `inline` and every configured task, in the configuration's order.
 */
import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

import { accountConfirmationEmailTask } from '../../src/jobs/accountConfirmationEmail'
import { aresUploadTask } from '../../src/jobs/aresUpload'
import { emailVersionArtifactTask } from '../../src/jobs/emailVersionArtifact'
import { expireEditRecoveryTask } from '../../src/jobs/expireEditRecovery'
import { generateVersionArtifactTask } from '../../src/jobs/generateVersionArtifact'
import { messagePingTask } from '../../src/jobs/messagePing'
import { passwordResetEmailTask } from '../../src/jobs/passwordResetEmail'
import { purgeDeletedItemsTask } from '../../src/jobs/purgeDeletedItems'
import { prewarmDeckArtifactsTask } from '../../src/jobs/prewarmDeckArtifacts'
import { setupTeachingMaterialsTask } from '../../src/jobs/setupTeachingMaterials'
import { usageCountsTask } from '../../src/jobs/usageCounts'
import { warmLessonPlansTask } from '../../src/jobs/warmLessonPlans'

// The order of `jobs.tasks` in `payload.config.ts`.
const tasks = [
  generateVersionArtifactTask,
  emailVersionArtifactTask,
  expireEditRecoveryTask,
  purgeDeletedItemsTask,
  messagePingTask,
  passwordResetEmailTask,
  accountConfirmationEmailTask,
  prewarmDeckArtifactsTask,
  warmLessonPlansTask,
  setupTeachingMaterialsTask,
  aresUploadTask,
  usageCountsTask,
]

const migrations = new URL('../../src/migrations/', import.meta.url)

describe('the newest migration snapshot', () => {
  it.each(['enum_payload_jobs_task_slug', 'enum_payload_jobs_log_task_slug'])(
    'lists every job task in %s',
    async (name) => {
      const snapshots = (await readdir(migrations)).filter((file) => file.endsWith('.json')).sort()
      const newest = JSON.parse(await readFile(new URL(snapshots.at(-1)!, migrations), 'utf8')) as {
        enums: Record<string, { values: string[] }>
      }
      expect(newest.enums[`public.${name}`]?.values).toEqual([
        'inline',
        ...tasks.map(({ slug }) => slug),
      ])
    },
  )

  it('follows the snapshot before it', async () => {
    const snapshots = (await readdir(migrations)).filter((file) => file.endsWith('.json')).sort()
    const [before, newest] = await Promise.all(
      snapshots.slice(-2).map(
        async (file) =>
          JSON.parse(await readFile(new URL(file, migrations), 'utf8')) as {
            id: string
            prevId: string
          },
      ),
    )
    expect(newest!.prevId).toBe(before!.id)
  })
})
