import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { APIError, type PayloadRequest } from 'payload'

import { reassertSiteAdmin } from '../../endpoints/respond'
import { prewarmDeckArtifacts } from '../../jobs/prewarmDeckArtifacts'
import { prewarmVersionArtifacts } from '../../jobs/prewarmVersionArtifacts'
import { commitAresUpload, staleUpload } from '../aresUpload/commit'
import type { CleanupWarning } from '../aresUpload/types'
import { sendReleaseMessages } from '../releaseMessages'
import { reviewTeachingMaterials } from './review'
import { chooseSources, incomingSources, readSetupZip, type SetupSource } from './sources'
import { preparationJobs, type SetupPreparation } from './preparation'
import { readPreparationTargets } from './preparedItems'

export const SETUP_MATERIALS_TASK = 'setupTeachingMaterials' as const

export type SetupImport = {
  owner: number
  sources: string[]
  selected: string[]
  review: string
  ticket: string
  phone?: { id: string; label: string; snapshot?: string }
}

type SetupPersistence = {
  jobId: number
  save: (preparation: SetupPreparation | { installed: true }, req?: PayloadRequest) => Promise<void>
}

const ticketPattern = /^[a-f0-9-]{36}$/
const setupZips = () => join(process.env.ARTIFACT_CACHE_DIR ?? '/var/cache/lesson3', 'school-setup')

export function setupZip(ticket: string) {
  if (!ticketPattern.test(ticket)) throw new Error('Invalid school setup ticket')
  return join(setupZips(), ticket)
}

/** Remove the ZIPs kept for jobs that no longer wait. The folder also holds the online downloads. */
export async function removeOtherSetupZips(waiting: Set<unknown>) {
  const names = await readdir(setupZips()).catch((error: NodeJS.ErrnoException): string[] => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const name of names)
    if (ticketPattern.test(name) && !waiting.has(name)) await rm(setupZip(name), { force: true })
}

/** After the import has committed, queue the exports staff can open and return what to wait for. */
export async function prepareSetupFiles(
  req: PayloadRequest,
  startedAt: string,
  cleanupWarnings: CleanupWarning[] = [],
  setup?: SetupPersistence,
): Promise<SetupPreparation> {
  const preparation: SetupPreparation = { plans: [], decks: [], startedAt }
  if (cleanupWarnings.length) preparation.cleanupWarnings = cleanupWarnings
  try {
    Object.assign(preparation, await readPreparationTargets(req.payload))
    await setup?.save({ ...preparation, queueing: true })
  } catch (err) {
    preparation.startupFailed = true
    req.payload.logger.error({ err }, 'Could not start preparing files after school setup')
    return preparation
  }
  for (const id of preparation.plans) await prewarmVersionArtifacts(req, id, setup?.jobId)
  await prewarmDeckArtifacts(req.payload, {
    versions: preparation.decks,
    setupMaterialsJobId: setup?.jobId,
  })
  const jobs = await preparationJobs(req.payload, preparation)
  if (jobs) preparation.jobIds = jobs.map(({ id }) => id)
  return preparation
}

export async function runSetupImport(
  req: PayloadRequest,
  input: Omit<SetupImport, 'phone' | 'ticket'>,
  phone?: SetupSource,
  save?: SetupPersistence['save'],
  jobId?: number,
) {
  const available = await incomingSources()
  if (phone) available.push(phone)
  const sources = chooseSources(available, input.sources)
  const recheck = () => reviewTeachingMaterials(req, sources, input.selected)
  const checked = await recheck()
  if (checked.report.checkToken !== input.review) throw new APIError(staleUpload, 409)
  const startedAt = new Date().toISOString()
  const tx = checked.selectedRows.size
    ? await commitAresUpload(checked, checked.selectedRows, recheck, {
        before: () => reassertSiteAdmin(req),
        after: async () => {
          await reassertSiteAdmin(req)
          // Save the fact of installation with the materials so an interrupted job can resume
          // preparation without importing twice.
          await save?.({ installed: true }, req)
        },
        deferPrewarm: Boolean(save),
      })
    : undefined
  if (save) {
    const preparation = await prepareSetupFiles(
      req,
      startedAt,
      tx?.cleanupWarnings,
      jobId == null ? undefined : { jobId, save },
    )
    try {
      await save(preparation)
    } catch (err) {
      if (!tx) throw err
      req.payload.logger.error({ err }, 'Could not save preparation details after school setup')
    }
  }
  if (tx) await sendReleaseMessages(req.payload, input.owner, tx.messages)
}

/** Older queued jobs still read and verify their on-disk ZIP. */
export function jobPhone(input: SetupImport): SetupSource | undefined {
  const phone = input.phone
  return (
    phone && {
      id: phone.id,
      label: phone.label,
      read: () => readSetupZip(setupZip(input.ticket), phone.label),
    }
  )
}
