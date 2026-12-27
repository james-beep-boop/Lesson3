import { rm } from 'node:fs/promises'
import { createLocalReq, type TaskConfig } from 'payload'

import { reassertSiteAdmin } from '../endpoints/respond'
import { matchesToken, signSetup } from '../ingest/aresUpload/tokens'
import { isObject } from '../ingest/resourceLinks'
import {
  jobPhone,
  prepareSetupFiles,
  runSetupImport,
  SETUP_MATERIALS_TASK,
  setupZip,
  type SetupImport,
} from '../ingest/schoolSetup/run'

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
    const save: NonNullable<Parameters<typeof runSetupImport>[3]> = async (
      setupPreparation,
      req,
    ) => {
      await payload.updateGlobal({
        slug: 'system-settings',
        data: { setupPreparation },
        overrideAccess: true,
        req,
      })
    }
    const settings = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
    if (settings.setupMaterialsJobId !== Number(job.id)) return { output: {} }
    try {
      const done = settings.setupPreparation
      if (done) {
        // The server stopped after this job's import was committed (`jobs/interruptedJobs.ts` runs it
        // again). Never import twice: only queue the file preparation, unless that was done too.
        if (isObject(done) && done.installed === true)
          await save(
            await prepareSetupFiles(taskReq, new Date().toISOString(), [
              { message: interruptedCleanup },
            ]),
          )
        return { output: {} }
      }
      const user = await payload.findByID({ collection: 'users', id: selection.owner, depth: 0 })
      const req = await createLocalReq({ user: { ...user, collection: 'users' } }, payload)
      await reassertSiteAdmin(req)
      await runSetupImport(req, selection, jobPhone(selection), save)
    } finally {
      if (selection.phone)
        await rm(setupZip(selection.ticket), { force: true }).catch((err) => {
          payload.logger.error({ err }, 'Could not remove the temporary school setup ZIP')
        })
    }
    return { output: {} }
  },
}
