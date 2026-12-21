import { rm } from 'node:fs/promises'
import { createLocalReq, type TaskConfig } from 'payload'

import { reassertSiteAdmin } from '../endpoints/respond'
import { matchesToken, signSetup } from '../ingest/aresUpload/tokens'
import {
  jobPhone,
  runSetupImport,
  SETUP_MATERIALS_TASK,
  setupZip,
  type SetupImport,
} from '../ingest/schoolSetup/run'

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
  handler: async ({ input: { selection, signature }, job, req: { payload } }) => {
    if (!matchesToken(signSetup(payload, selection), signature))
      throw new Error('Invalid setup selection')
    const settings = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
    if (settings.setupMaterialsJobId !== Number(job.id) || settings.setupPreparation)
      return { output: {} }
    try {
      const user = await payload.findByID({ collection: 'users', id: selection.owner, depth: 0 })
      const req = await createLocalReq({ user: { ...user, collection: 'users' } }, payload)
      await reassertSiteAdmin(req)
      await runSetupImport(req, selection, jobPhone(selection), async (setupPreparation, req) => {
        await payload.updateGlobal({
          slug: 'system-settings',
          data: { setupPreparation },
          overrideAccess: true,
          req,
        })
      })
    } finally {
      if (selection.phone)
        await rm(setupZip(selection.ticket), { force: true }).catch((err) => {
          payload.logger.error({ err }, 'Could not remove the temporary school setup ZIP')
        })
    }
    return { output: {} }
  },
}
