import type { TaskConfig } from 'payload'

import { ARES_UPLOAD_TASK } from '../ingest/aresUpload/backgroundJobs'
import { runBackgroundUpload } from '../ingest/aresUpload/background'
import { matchesToken, signJob } from '../ingest/aresUpload/tokens'

/** Checks or imports a ZIP sent in parts. The upload's state and files live in this process. */
export const aresUploadTask: TaskConfig<{
  input: { uploadId: string; signature: string }
  output: object
}> = {
  slug: ARES_UPLOAD_TASK,
  retries: 0,
  inputSchema: [
    { name: 'uploadId', type: 'text', required: true },
    { name: 'signature', type: 'text', required: true },
  ],
  handler: async ({ input: { uploadId, signature }, req: { payload } }) => {
    if (!matchesToken(signJob(payload, uploadId), signature))
      throw new Error('Invalid ARES upload job')
    await runBackgroundUpload(payload, uploadId)
    return { output: {} }
  },
}
