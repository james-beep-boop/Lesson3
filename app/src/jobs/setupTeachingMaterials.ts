import { rm } from 'node:fs/promises'
import { sql } from '@payloadcms/db-postgres'
import { APIError, createLocalReq, type TaskConfig } from 'payload'

import { reassertSiteAdmin } from '../endpoints/respond'
import { staleUpload } from '../ingest/aresUpload/commit'
import { matchesToken, signSetup } from '../ingest/aresUpload/tokens'
import { isObject } from '../ingest/resourceLinks'
import { hasPreparation } from '../ingest/schoolSetup/preparation'
import {
  jobPhone,
  prepareSetupFiles,
  runSetupImport,
  SETUP_MATERIALS_TASK,
  setupZip,
  type SetupImport,
} from '../ingest/schoolSetup/run'
import { takeSetupSnapshot } from '../ingest/schoolSetup/zipSnapshot'
import { poolDb } from '../lib/txDb'

// The list of older copies to move was in the stopped process's memory. (Older pictures left behind do
// not show: the newest one is used.)
const interruptedCleanup =
  'Your materials are installed, but the server stopped before it finished tidying up. If they replaced older supporting documents, the older copies may still be listed. Delete them in Manage.'

export const setupTeachingMaterialsTask: TaskConfig<{
  input: { selection: SetupImport; signature: string }
  output: object
}> = {
  slug: SETUP_MATERIALS_TASK,
  retries: 0,
  inputSchema: [
    { name: 'selection', type: 'json', required: true },
    { name: 'signature', type: 'text', required: true },
  ],
  handler: async ({ input: { selection, signature }, job, req: taskReq }) => {
    const { payload } = taskReq
    if (!matchesToken(signSetup(payload, selection), signature))
      throw new Error('Invalid setup selection')
    const jobId = Number(job.id)
    const save: NonNullable<Parameters<typeof runSetupImport>[3]> = async (
      setupPreparation,
      req,
    ) => {
      if (hasPreparation(setupPreparation)) {
        // Prewarm jobs can finish while the import is still queueing them. Keep their capacity
        // evidence when publishing the job list, and write only to this import's preparation.
        await poolDb(payload).execute(sql`
          UPDATE system_settings
          SET setup_preparation = ${JSON.stringify(setupPreparation)}::jsonb ||
            CASE WHEN setup_preparation ? 'capacitySkipped'
              THEN '{"capacitySkipped": true}'::jsonb ELSE '{}'::jsonb END
          WHERE setup_materials_job_id = ${jobId}
        `)
        return
      }
      await payload.updateGlobal({
        slug: 'system-settings',
        data: { setupPreparation },
        overrideAccess: true,
        req,
      })
    }
    const setup = { jobId, save }
    const { phone, owner, ticket } = selection
    const snapshot = phone?.snapshot
      ? takeSetupSnapshot(ticket, owner, phone.id, phone.snapshot)
      : undefined
    let installed = false
    try {
      const settings = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
      if (settings.setupMaterialsJobId !== jobId) return { output: {} }
      const done = settings.setupPreparation
      if (done) {
        // The server stopped after this job's import was committed (`jobs/interruptedJobs.ts` runs it
        // again). Never import twice: only queue the file preparation, unless that was done too.
        if (hasPreparation(done) ? done.queueing : isObject(done) && done.installed === true)
          await save(
            await prepareSetupFiles(
              taskReq,
              new Date().toISOString(),
              hasPreparation(done) ? done.cleanupWarnings : [{ message: interruptedCleanup }],
              setup,
            ),
          )
        return { output: {} }
      }
      const user = await payload.findByID({ collection: 'users', id: selection.owner, depth: 0 })
      const req = await createLocalReq({ user: { ...user, collection: 'users' } }, payload)
      await reassertSiteAdmin(req)
      if (phone?.snapshot && !snapshot) throw new APIError(staleUpload, 409)
      await runSetupImport(req, selection, snapshot?.source ?? jobPhone(selection), save, jobId)
      installed = true
    } finally {
      if (snapshot) await snapshot.finish(installed)
      if (phone && !phone.snapshot)
        await rm(setupZip(selection.ticket), { force: true }).catch((err) => {
          payload.logger.error({ err }, 'Could not remove the temporary school setup ZIP')
        })
    }
    return { output: {} }
  },
}
