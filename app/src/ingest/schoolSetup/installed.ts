import type { Payload, PayloadRequest } from 'payload'

import { deckArtIds } from '../../decks/spec'
import { readDeckSpec } from '../../decks/storage'
import {
  attachedLessonNumber,
  deckOnPlanVersion,
  lessonAttachmentSelect,
} from '../../lib/derivedLessonEffects'
import { relId } from '../../lib/relId'
import { loadOfficialPlans } from '../aresUpload/plans'
import { isObject } from '../resourceLinks'
import { parseSupportingFileName } from '../supportingFileNames'
import { documentKey, INSTALLED, type Material, type MaterialDate } from './plan'

export function recordedDate(record?: {
  aresReleaseDate?: string | null
  setupFileDate?: string | null
}): MaterialDate {
  if (record?.aresReleaseDate) return { date: record.aresReleaseDate }
  if (record?.setupFileDate) return { date: record.setupFileDate, guessed: true }
  return { date: null }
}

export async function installedMaterials(req: PayloadRequest) {
  const plans = await loadOfficialPlans(req)
  const read = { pagination: false, depth: 0, req } as const
  const [planHistory, decks, versions, documents] = await Promise.all([
    req.payload.find({
      collection: 'lesson-bundle-versions',
      where: { replacedAt: { exists: false } },
      select: {
        lessonPlan: true,
        aresReleaseDate: true,
        aresIdentityReleaseDate: true,
        setupFileDate: true,
        meta: { substrand_id: true },
        ...lessonAttachmentSelect,
      },
      ...read,
    }),
    req.payload.find({ collection: 'decks', ...read }),
    req.payload.find({
      collection: 'deck-versions',
      where: { replacedAt: { exists: false } },
      select: { deck: true, spec: true, author: true, aresReleaseDate: true, setupFileDate: true },
      ...read,
    }),
    req.payload.find({ collection: 'supporting-files', ...read }),
  ])
  const byId = new Map(plans.map((plan) => [plan.id, plan]))
  const layouts = new Map(planHistory.docs.map((version) => [version.id, version]))
  const deckVersions = new Map(versions.docs.map((version) => [version.id, version]))
  const deckDates = new Map<number, MaterialDate>()
  for (const version of versions.docs) {
    const deck = relId(version.deck)
    if (deck == null || version.author) continue
    const date = recordedDate(version)
    if (date.date && date.date > (deckDates.get(deck)?.date ?? '')) deckDates.set(deck, date)
  }
  const planDates = new Map<number, MaterialDate>()
  for (const version of planHistory.docs) {
    const plan = relId(version.lessonPlan)
    if (plan == null) continue
    const date = recordedDate({
      ...version,
      aresReleaseDate: [version.aresReleaseDate, version.aresIdentityReleaseDate]
        .filter(Boolean)
        .sort()
        .at(-1),
    })
    if (date.date && date.date > (planDates.get(plan)?.date ?? '')) planDates.set(plan, date)
  }
  const materials: Material[] = plans.map((plan) => ({
    match: { kind: 'plan', plan },
    source: INSTALLED,
    ...(planDates.get(plan.id) ?? { date: null }),
  }))
  const arts = []
  for (const deck of decks.docs) {
    const plan = byId.get(relId(deck.lessonPlan) ?? 0)
    const layout = layouts.get(plan?.official ?? 0)
    const lesson = layout && deckOnPlanVersion(deck, layout)?.lessonNumber
    const version = deckVersions.get(relId(deck.officialVersion) ?? 0)
    if (!plan || !lesson || !version) continue
    materials.push({
      match: { kind: 'deck', plan, lesson },
      source: INSTALLED,
      ...(deckDates.get(deck.id) ?? recordedDate(version)),
    })
    const spec = readDeckSpec(version.spec)
    if (isObject(spec) && isObject(spec.hero) && Array.isArray(spec.slides)) {
      arts.push({ plan, lesson, artIds: deckArtIds(spec), waiting: version.author != null })
    }
  }
  const attachments: { item: Material; id: number }[] = []
  for (const doc of documents.docs) {
    const plan = byId.get(relId(doc.lessonPlan) ?? 0)
    const layout = layouts.get(plan?.official ?? 0)
    if (!plan || !layout) continue
    const lesson = attachedLessonNumber(doc, layout)
    if (lesson == null && (doc.lessonNumber != null || doc.lessonKey)) continue
    // Only ARES-named files occupy an ARES document slot. Other handouts can share its kind.
    const aresName = parseSupportingFileName(doc.title)
    const document =
      aresName?.kind === doc.kind ? documentKey(doc.kind, doc.mimeType) : `uploaded:${doc.id}`
    const match =
      doc.kind === 'deck-art'
        ? { kind: 'picture' as const, plan, lesson, name: doc.title }
        : { kind: 'document' as const, plan, lesson, name: document }
    const item = { match, source: INSTALLED, ...recordedDate(doc) }
    materials.push(item)
    attachments.push({ item, id: doc.id })
  }
  return { materials, plans, arts, attachments }
}

/**
 * The newest ARES release date among what {@link installedMaterials} counts as on this server: the
 * current (not replaced) lesson plan and presentation versions, and the supporting documents and
 * presentation pictures. For "Check for newer versions from this phone" (issue 900). Null when none
 * has a release date.
 */
export async function newestMaterialsDate(payload: Payload): Promise<string | null> {
  const newest = async (
    collection: 'lesson-bundle-versions' | 'deck-versions' | 'supporting-files',
    field: 'aresReleaseDate' | 'aresIdentityReleaseDate',
  ) => {
    const { docs } = await payload.find({
      collection,
      where: {
        [field]: { exists: true },
        ...(collection === 'supporting-files' ? {} : { replacedAt: { exists: false } }),
      },
      sort: `-${field}`,
      limit: 1,
      depth: 0,
      select: { [field]: true },
    })
    const date = (docs[0] as unknown as Record<string, unknown> | undefined)?.[field]
    return typeof date === 'string' ? date : ''
  }
  const dates = await Promise.all([
    newest('lesson-bundle-versions', 'aresReleaseDate'),
    newest('lesson-bundle-versions', 'aresIdentityReleaseDate'),
    newest('deck-versions', 'aresReleaseDate'),
    newest('supporting-files', 'aresReleaseDate'),
  ])
  return dates.sort().at(-1) || null
}
