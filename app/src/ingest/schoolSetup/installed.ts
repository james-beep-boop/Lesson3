import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { deckArtIds } from '../../decks/spec'
import { readDeckSpec } from '../../decks/storage'
import {
  attachedLessonNumber,
  deckOnPlanVersion,
  lessonAttachmentSelect,
  noAssessment,
} from '../../lib/derivedLessonEffects'
import { distinctIds, relId } from '../../lib/relId'
import { poolDb, rowsOf, txDb, type DrizzleHandle } from '../../lib/txDb'
import type { DeckVersion, LessonBundleVersion } from '../../payload-types'
import { loadOfficialPlans } from '../aresUpload/plans'
import type { IngestReq } from '../types'
import { isObject } from '../resourceLinks'
import { parseSupportingFileName } from '../supportingFileNames'
import { documentKey, INSTALLED, type Material, type MaterialDate } from './plan'

function recordedDate(record?: {
  aresReleaseDate?: string | null
  setupFileDate?: string | null
}): MaterialDate {
  if (record?.aresReleaseDate) return { date: record.aresReleaseDate }
  if (record?.setupFileDate) return { date: record.setupFileDate, guessed: true }
  return { date: null }
}

const dateSelect = { aresReleaseDate: true, setupFileDate: true } as const
const attachmentSelect = { lessonPlan: true, lessonNumber: true, lessonKey: true } as const
const deckSelect = { ...attachmentSelect, substrandId: true, officialVersion: true } as const

type DeckDate = Pick<DeckVersion, 'id' | 'deck' | 'author' | keyof typeof dateSelect>
type PlanDate = Pick<
  LessonBundleVersion,
  'lessonPlan' | 'aresIdentityReleaseDate' | keyof typeof dateSelect
>

function latestDeckDates(versions: DeckDate[]) {
  const dates = new Map<number, MaterialDate>()
  for (const version of versions) {
    const deck = relId(version.deck)
    if (deck == null || version.author) continue
    const date = recordedDate(version)
    if (date.date && date.date > (dates.get(deck)?.date ?? '')) dates.set(deck, date)
  }
  return dates
}

function latestPlanDates(versions: PlanDate[]) {
  const dates = new Map<number, MaterialDate>()
  for (const version of versions) {
    const plan = relId(version.lessonPlan)
    if (plan == null) continue
    const date = recordedDate({
      ...version,
      aresReleaseDate: [version.aresReleaseDate, version.aresIdentityReleaseDate]
        .filter(Boolean)
        .sort()
        .at(-1),
    })
    if (date.date && date.date > (dates.get(plan)?.date ?? '')) dates.set(plan, date)
  }
  return dates
}

/**
 * Payload's Postgres adapter joins nested arrays even when a group such as `spec` is omitted, so this
 * is a scalar read. Preserve Payload's default order for tied dates.
 */
const readDeckHistory = async (db: DrizzleHandle) =>
  rowsOf(
    await db.execute(sql`
      SELECT id, deck_id AS deck, author_id AS author, ares_release_date AS "aresReleaseDate",
             setup_file_date AS "setupFileDate"
      FROM deck_versions WHERE replaced_at IS NULL ORDER BY created_at DESC
    `),
  ) as DeckDate[]

/** How many presentations' whole specs are in memory at once (issue 1326). */
const SPECS_AT_ONCE = 8

export async function installedMaterials(req: IngestReq) {
  const plans = await loadOfficialPlans(req)
  const db = await txDb(req)
  const read = { pagination: false, depth: 0, req } as const
  const [planHistory, decks, versions, documents] = await Promise.all([
    req.payload.find({
      collection: 'lesson-bundle-versions',
      where: { replacedAt: { exists: false } },
      select: {
        lessonPlan: true,
        aresIdentityReleaseDate: true,
        ...dateSelect,
        meta: { substrand_id: true },
        ...lessonAttachmentSelect,
        ...noAssessment,
      },
      ...read,
    }),
    req.payload.find({ collection: 'decks', select: deckSelect, ...read }),
    readDeckHistory(db),
    req.payload.find({
      collection: 'supporting-files',
      select: {
        ...attachmentSelect,
        ...dateSelect,
        title: true,
        kind: true,
        mimeType: true,
        documentId: true,
      },
      ...read,
    }),
  ])
  const byId = new Map(plans.map((plan) => [plan.id, plan]))
  const layouts = new Map(planHistory.docs.map((version) => [version.id, version]))
  const deckVersions = new Map(versions.map((version) => [version.id, version]))
  const deckDates = latestDeckDates(versions)
  const planDates = latestPlanDates(planHistory.docs)
  const materials: Material[] = plans.map((plan) => ({
    match: { kind: 'plan', plan },
    source: INSTALLED,
    ...(planDates.get(plan.id) ?? { date: null }),
  }))
  const shown: { plan: (typeof plans)[number]; lesson: number; version: DeckDate }[] = []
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
    shown.push({ plan, lesson, version })
  }
  const arts = []
  for (let start = 0; start < shown.length; start += SPECS_AT_ONCE) {
    const group = shown.slice(start, start + SPECS_AT_ONCE)
    const { docs } = await req.payload.find({
      collection: 'deck-versions',
      where: { id: { in: group.map(({ version }) => version.id) } },
      select: { spec: true },
      ...read,
    })
    const specs = new Map(docs.map(({ id, spec }) => [id, spec]))
    for (const { plan, lesson, version } of group) {
      const spec = readDeckSpec(specs.get(version.id))
      if (isObject(spec) && isObject(spec.hero) && Array.isArray(spec.slides)) {
        arts.push({ plan, lesson, artIds: deckArtIds(spec), waiting: version.author != null })
      }
    }
  }
  const attachments: { item: Material; id: number; title: string }[] = []
  for (const doc of documents.docs) {
    const plan = byId.get(relId(doc.lessonPlan) ?? 0)
    const layout = layouts.get(plan?.official ?? 0)
    if (!plan || !layout) continue
    const lesson = attachedLessonNumber(doc, layout)
    if (lesson == null && (doc.lessonNumber != null || doc.lessonKey)) continue
    // Only files with an ARES ID or name occupy an ARES document slot. Other handouts can share its
    // kind.
    const aresName = parseSupportingFileName(doc.title)
    const document =
      doc.documentId || aresName?.kind === doc.kind
        ? documentKey(doc.kind, doc.mimeType)
        : `uploaded:${doc.id}`
    const match =
      doc.kind === 'deck-art'
        ? { kind: 'picture' as const, plan, lesson, name: doc.title }
        : {
            kind: 'document' as const,
            plan,
            lesson,
            name: document,
            documentId: doc.documentId,
          }
    const item = { match, source: INSTALLED, stored: doc.id, ...recordedDate(doc) }
    materials.push(item)
    attachments.push({ item, id: doc.id, title: doc.title })
  }
  return { materials, plans, arts, attachments }
}

/**
 * The newest ARES release date among what {@link installedMaterials} counts as on this server, so
 * items that setup's inventory leaves out (a presentation or document for a lesson no longer on the
 * Official plan) do not count. For "Check for newer versions from this phone" (issue 900). Null when
 * none has a release date. A date guessed from a file's date is not a release date, so it is left out.
 */
export async function newestMaterialsDate(payload: Payload): Promise<string | null> {
  const read = { pagination: false, depth: 0 } as const
  const officialPlans = payload.find({
    collection: 'lesson-plans',
    where: { officialVersion: { exists: true } },
    select: { officialVersion: true },
    ...read,
  })
  const officialLayouts = officialPlans.then(async ({ docs }) => {
    const ids = distinctIds(docs.map(({ officialVersion }) => relId(officialVersion)))
    if (!ids.length) return []
    const layouts = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { id: { in: ids } },
      select: {
        replacedAt: true,
        meta: { substrand_id: true },
        ...lessonAttachmentSelect,
        ...noAssessment,
      },
      ...read,
    })
    return layouts.docs
  })
  const db = poolDb(payload)
  // Scalar reads for the histories, as in readDeckHistory.
  const [{ docs: plans }, layouts, planHistory, { docs: decks }, deckVersions, { docs: files }] =
    await Promise.all([
      officialPlans,
      officialLayouts,
      db.execute(sql`
        SELECT lesson_plan_id AS "lessonPlan", ares_release_date AS "aresReleaseDate",
               ares_identity_release_date AS "aresIdentityReleaseDate",
               setup_file_date AS "setupFileDate"
        FROM lesson_bundle_versions WHERE replaced_at IS NULL ORDER BY created_at DESC
      `),
      payload.find({ collection: 'decks', select: deckSelect, ...read }),
      readDeckHistory(db),
      payload.find({
        collection: 'supporting-files',
        select: { ...attachmentSelect, ...dateSelect },
        ...read,
      }),
    ])

  const layoutsById = new Map(layouts.map((layout) => [layout.id, layout]))
  const planDates = latestPlanDates(rowsOf(planHistory) as PlanDate[])
  const deckDates = latestDeckDates(deckVersions)
  const deckVersionsById = new Map(deckVersions.map((version) => [version.id, version]))
  const layoutsByPlan = new Map<number, (typeof layouts)[number]>()
  let newest: string | null = null
  const consider = (record?: MaterialDate) => {
    if (record?.date && !record.guessed && record.date > (newest ?? '')) newest = record.date
  }
  for (const plan of plans) {
    const layout = layoutsById.get(relId(plan.officialVersion) ?? 0)
    if (!layout) continue
    consider(planDates.get(plan.id))
    if (!layout.replacedAt) layoutsByPlan.set(plan.id, layout)
  }
  for (const deck of decks) {
    const layout = layoutsByPlan.get(relId(deck.lessonPlan) ?? 0)
    const version = deckVersionsById.get(relId(deck.officialVersion) ?? 0)
    if (layout && version && deckOnPlanVersion(deck, layout)?.lessonNumber)
      consider(deckDates.get(deck.id) ?? recordedDate(version))
  }
  for (const file of files) {
    const layout = layoutsByPlan.get(relId(file.lessonPlan) ?? 0)
    if (!layout) continue
    const lesson = attachedLessonNumber(file, layout)
    if (lesson == null && (file.lessonNumber != null || file.lessonKey)) continue
    consider(recordedDate(file))
  }
  return newest
}
