import { join } from 'node:path'
import { APIError, type PayloadRequest } from 'payload'

import { reassertSiteAdmin } from '../../endpoints/respond'
import { prewarmDeckArtifacts } from '../../jobs/prewarmDeckArtifacts'
import { prewarmVersionArtifacts } from '../../jobs/prewarmVersionArtifacts'
import { distinctIds, relId } from '../../lib/relId'
import { commitAresUpload, staleUpload } from '../aresUpload/commit'
import type { CleanupWarning } from '../aresUpload/types'
import { sendReleaseMessages } from '../releaseMessages'
import { reviewTeachingMaterials } from './review'
import { chooseSources, incomingSources, readSetupZip, type SetupSource } from './sources'
import { preparationJobs, type SetupPreparation } from './preparation'

export const SETUP_MATERIALS_TASK = 'setupTeachingMaterials' as const

export type SetupImport = {
  owner: number
  sources: string[]
  selected: string[]
  review: string
  ticket: string
  phone?: { id: string; label: string }
}

export function setupZip(ticket: string) {
  if (!/^[a-f0-9-]{36}$/.test(ticket)) throw new Error('Invalid school setup ticket')
  return join(process.env.ARTIFACT_CACHE_DIR ?? '/var/cache/lesson3', 'school-setup', ticket)
}

/** After the import has committed: queue the exports of every Official and return what to wait for. */
export async function prepareSetupFiles(
  req: PayloadRequest,
  startedAt: string,
  cleanupWarnings: CleanupWarning[] = [],
): Promise<SetupPreparation> {
  const preparation: SetupPreparation = { plans: [], decks: [], startedAt }
  if (cleanupWarnings.length) preparation.cleanupWarnings = cleanupWarnings
  try {
    // Seeded schools can already hold Official materials whose exports have not been built.
    const read = {
      where: { officialVersion: { exists: true } },
      select: { officialVersion: true },
      pagination: false,
      depth: 0,
    } as const
    const [plans, decks] = await Promise.all([
      req.payload.find({ collection: 'lesson-plans', ...read }),
      req.payload.find({ collection: 'decks', ...read }),
    ])
    const planIds = distinctIds(plans.docs.map(({ officialVersion }) => relId(officialVersion)))
    const deckIds = distinctIds(decks.docs.map(({ officialVersion }) => relId(officialVersion)))
    for (const id of planIds) await prewarmVersionArtifacts(req, id)
    await prewarmDeckArtifacts(req.payload, { versions: deckIds })
    preparation.plans = planIds
    preparation.decks = deckIds
    preparation.jobIds = (await preparationJobs(req.payload, preparation)).map(({ id }) => id)
  } catch (err) {
    req.payload.logger.error({ err }, 'Could not prepare files after school setup')
  }
  return preparation
}

export async function runSetupImport(
  req: PayloadRequest,
  input: Omit<SetupImport, 'phone' | 'ticket'>,
  phone?: SetupSource,
  save?: (
    preparation: SetupPreparation | { installed: true },
    req?: PayloadRequest,
  ) => Promise<void>,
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
          // Save the fact of installation with the materials. Setup can still show success if
          // saving the preparation details later fails and Payload removes the completed job.
          await save?.({ installed: true }, req)
        },
        deferPrewarm: Boolean(save),
      })
    : undefined
  if (save) {
    const preparation = await prepareSetupFiles(req, startedAt, tx?.cleanupWarnings)
    try {
      await save(preparation)
    } catch (err) {
      if (!tx) throw err
      req.payload.logger.error({ err }, 'Could not save preparation details after school setup')
    }
  }
  if (tx) await sendReleaseMessages(req.payload, input.owner, tx.messages)
}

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
