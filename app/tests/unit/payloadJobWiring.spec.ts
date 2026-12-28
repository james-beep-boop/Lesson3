import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const QUEUED_FROM_CODE: Record<string, { sourceFile: string; slugConstant: string }> = {
  generateVersionArtifact: {
    sourceFile: 'src/endpoints/exportVersion.ts',
    slugConstant: 'GENERATE_VERSION_ARTIFACT_SLUG',
  },
  emailVersionArtifact: {
    sourceFile: 'src/endpoints/emailVersion.ts',
    slugConstant: 'EMAIL_VERSION_ARTIFACT_SLUG',
  },
  messagePing: {
    sourceFile: 'src/collections/Messages.ts',
    slugConstant: 'MESSAGE_PING_SLUG',
  },
  passwordResetEmail: {
    sourceFile: 'src/endpoints/forgotPassword.ts',
    slugConstant: 'PASSWORD_RESET_EMAIL_SLUG',
  },
  accountConfirmationEmail: {
    sourceFile: 'src/hooks/accountConfirmation.ts',
    slugConstant: 'ACCOUNT_CONFIRMATION_EMAIL_SLUG',
  },
  prewarmDeckArtifacts: {
    sourceFile: 'src/jobs/prewarmDeckArtifacts.ts',
    slugConstant: 'PREWARM_DECK_ARTIFACTS_SLUG',
  },
  warmLessonPlans: {
    sourceFile: 'src/jobs/warmLessonPlans.ts',
    slugConstant: 'WARM_LESSON_PLANS_SLUG',
  },
  setupTeachingMaterials: {
    sourceFile: 'src/endpoints/setupSteps.ts',
    slugConstant: 'SETUP_MATERIALS_TASK',
  },
  aresUpload: {
    sourceFile: 'src/ingest/aresUpload/backgroundJobs.ts',
    slugConstant: 'ARES_UPLOAD_TASK',
  },
}

const FAILURE_MESSAGE =
  'Registered but never scheduled or queued: add a schedule, or queue it from code and list it in QUEUED_FROM_CODE.'

describe('Payload task wiring', () => {
  // The runner takes the next waiting job at once (jobs/runner.ts), so a retry without a delay would
  // use up every try within the same short fault.
  it('waits before every retry', { timeout: 30_000 }, async () => {
    const config = await (await import('../../src/payload.config')).default
    for (const { slug, retries } of config.jobs?.tasks ?? []) {
      if (!retries) continue
      expect(retries, slug).toMatchObject({ backoff: { delay: expect.any(Number) } })
    }
  })

  // Importing the full Payload config takes longer than the default unit-test timeout in parallel runs.
  it('covers every registered task', { timeout: 30_000 }, async () => {
    const config = await (await import('../../src/payload.config')).default
    const tasks = config.jobs?.tasks ?? []
    const configuredAutoRun = config.jobs?.autoRun
    const autoRun = Array.isArray(configuredAutoRun) ? configuredAutoRun : []

    for (const task of tasks) {
      const hasRunnableSchedule = (task.schedule ?? []).some(({ queue }) =>
        autoRun.some((runner) => runner.allQueues === true || runner.queue === queue),
      )
      const queuedFromCode = QUEUED_FROM_CODE[task.slug]
      const hasQueueCaller = queuedFromCode
        ? (() => {
            const source = readFileSync(resolve(process.cwd(), queuedFromCode.sourceFile), 'utf8')
            return (
              new RegExp(`\\btask\\s*:\\s*${queuedFromCode.slugConstant}\\b`).test(source) &&
              /(?:jobs\.queue|enqueueDetached)\s*\(/.test(source)
            )
          })()
        : false

      expect(hasRunnableSchedule || hasQueueCaller, `${task.slug}: ${FAILURE_MESSAGE}`).toBe(true)
    }
  })
})
