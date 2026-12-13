import { createHmac, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { APIError, type PayloadRequest } from 'payload'

import { reassertSiteAdmin } from '../../endpoints/respond'
import { prewarmDeckArtifacts } from '../../jobs/prewarmDeckArtifacts'
import { prewarmVersionArtifacts } from '../../jobs/prewarmVersionArtifacts'
import { distinctIds, relId } from '../../lib/relId'
import { canonicalJson } from '../../lib/canonicalJson'
import { commitAresUpload, staleUpload } from '../aresUpload/commit'
import { sendReleaseMessages } from '../releaseMessages'
import { reviewTeachingMaterials } from './review'
import { chooseSources, incomingSources, readSetupZip, type SetupSource } from './sources'

export const SETUP_MATERIALS_TASK = 'setupTeachingMaterials' as const

export type SetupImport = {
  owner: number
  sources: string[]
  selected: string[]
  review: string
  ticket: string
  phone?: { id: string; label: string }
}

export function signSetup(payload: PayloadRequest['payload'], value: unknown) {
  return createHmac('sha256', payload.secret)
    .update(canonicalJson(['school-setup', value]))
    .digest('hex')
}

export function matchesSetupSignature(given: unknown, expected: string) {
  return (
    typeof given === 'string' &&
    /^[a-f0-9]{64}$/.test(given) &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  )
}

export function setupZip(ticket: string) {
  if (!/^[a-f0-9-]{36}$/.test(ticket)) throw new Error('Invalid school setup ticket')
  return join(process.env.ARTIFACT_CACHE_DIR ?? '/var/cache/lesson3', 'school-setup', ticket)
}

export async function runSetupImport(
  req: PayloadRequest,
  input: Omit<SetupImport, 'phone' | 'ticket'>,
  phone?: SetupSource,
  save?: (preparation: { plans: number[]; decks: number[]; startedAt: string }) => Promise<void>,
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
        after: () => reassertSiteAdmin(req),
        deferPrewarm: Boolean(save),
      })
    : undefined
  if (save) {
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
    await save({ plans: planIds, decks: deckIds, startedAt })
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
