/**
 * Manage → Replaced plans and presentations (issue 770): the imported versions an upload replaced
 * (`lib/replaceSeries.ts`), kept out of sight for `REPLACED_ITEMS_RETENTION_DAYS` (default 365) or
 * until a Site administrator empties the list.
 *
 * ⚑ SITE ADMINISTRATORS ONLY, decided by the callers (the Manage render and `endpoints/replacedItems`)
 * before anything here runs: these reads are system reads.
 *
 * ⚑ EVERY REMOVAL IS THE NORMAL DELETE (`payload.delete`), so a removed version is held in Recently
 * deleted for its own retention like any other deleted version, and a restore brings it back still
 * replaced, in its old round, where its number cannot clash. Only replaced versions are ever matched:
 * the `replacedAt` condition is part of every delete, never a filter applied afterwards.
 */
import type { PayloadRequest, Where } from 'payload'

import { positiveIntEnv } from './env'
import { distinctIds, relId } from './relId'
import { REPLACED_DELETE_CONTEXT } from './replaceSeries'
import { lessonDisplayName } from './substrand'
import { deckSeries, planSeries } from './versionSeries'

const defaultReplacedItemsRetentionDays = 365
const replacedItemsRetentionDays = positiveIntEnv(
  'REPLACED_ITEMS_RETENTION_DAYS',
  defaultReplacedItemsRetentionDays,
)

const DAY_MS = 86_400_000
export const replacedItemsCutoff = () => new Date(Date.now() - replacedItemsRetentionDays * DAY_MS)

export const replacedKinds = [planSeries.versions, deckSeries.versions] as const
export type ReplacedKind = (typeof replacedKinds)[number]

export type ReplacedItem = {
  id: number
  kind: ReplacedKind
  title: string
  version: string
  replacedAt: string
  daysLeft: number
  /** "Biology — Grade 10". */
  subjectGrade: string | null
  /** Read-only view with downloads, as for any version. */
  href: string
}

const isReplaced: Where = { replacedAt: { exists: true } }

/**
 * How many items `listReplacedItems` would list, without reading them: Manage shows the panel only
 * when this is not zero and loads the list when the panel opens (issue 958).
 */
export async function countReplacedItems(req: PayloadRequest): Promise<number> {
  const counts = await Promise.all(
    replacedKinds.map((collection) =>
      req.payload.count({ collection, where: isReplaced, overrideAccess: true, req }),
    ),
  )
  return counts.reduce((sum, { totalDocs }) => sum + totalDocs, 0)
}

export async function listReplacedItems(req: PayloadRequest): Promise<ReplacedItem[]> {
  const read = {
    depth: 0,
    pagination: false,
    overrideAccess: true,
    req,
    where: isReplaced,
  } as const
  const [{ docs: plans }, { docs: decks }] = await Promise.all([
    req.payload.find({
      ...read,
      collection: planSeries.versions,
      select: {
        lessonPlan: true,
        subjectGrade: true,
        title: true,
        semver: true,
        replacedAt: true,
        meta: { substrand_name: true },
      },
    }),
    req.payload.find({
      ...read,
      collection: deckSeries.versions,
      select: {
        deck: true,
        subjectGrade: true,
        semver: true,
        replacedAt: true,
        spec: { lesson_title_short: true },
      },
    }),
  ])
  const deckIds = distinctIds(decks.map((v) => relId(v.deck)))
  const { docs: parents } = deckIds.length
    ? await req.payload.find({
        ...read,
        collection: deckSeries.parent,
        where: { id: { in: deckIds } },
        select: { title: true, lessonNumber: true },
      })
    : { docs: [] }
  const { docs: grades } = await req.payload.find({
    ...read,
    collection: 'subject-grades',
    where: { id: { in: distinctIds([...plans, ...decks].map((v) => relId(v.subjectGrade))) } },
    select: { displayName: true },
  })
  const gradeName = new Map(grades.map(({ id, displayName }) => [id, displayName]))
  const subjectGrade = (v: { subjectGrade: unknown }) =>
    gradeName.get(relId(v.subjectGrade) ?? -1) ?? null
  const deckById = new Map(parents.map((deck) => [deck.id, deck]))
  const now = Date.now()
  const daysLeft = (replacedAt: string) =>
    Math.max(0, Math.ceil((Date.parse(replacedAt) - now) / DAY_MS + replacedItemsRetentionDays))
  const items: ReplacedItem[] = [
    ...plans.map((v) => ({
      id: v.id,
      kind: planSeries.versions,
      title: lessonDisplayName(v.meta?.substrand_name, v.title),
      version: v.semver ?? '',
      replacedAt: v.replacedAt!,
      daysLeft: daysLeft(v.replacedAt!),
      subjectGrade: subjectGrade(v),
      href: `/lessons/${relId(v.lessonPlan)}?version=${v.id}`,
    })),
    ...decks.map((v) => {
      const deck = deckById.get(relId(v.deck) ?? -1)
      const title = v.spec?.lesson_title_short || deck?.title || 'Presentation'
      return {
        id: v.id,
        kind: deckSeries.versions,
        title: deck?.lessonNumber != null ? `Lesson ${deck.lessonNumber} · ${title}` : title,
        version: v.semver ?? '',
        replacedAt: v.replacedAt!,
        daysLeft: daysLeft(v.replacedAt!),
        subjectGrade: subjectGrade(v),
        href: `/admin/collections/${deckSeries.versions}/${v.id}`,
      }
    }),
  ]
  return items.sort((a, b) => Date.parse(b.replacedAt) - Date.parse(a.replacedAt) || a.id - b.id)
}

/**
 * Delete the replaced versions of one kind that also match `where`, through the normal delete, in
 * the caller's transaction. Returns how many went. A version that is not replaced is never matched.
 */
export async function deleteReplaced(
  req: PayloadRequest,
  kind: ReplacedKind,
  where: Where = {},
): Promise<number> {
  const before = req.context[REPLACED_DELETE_CONTEXT]
  req.context[REPLACED_DELETE_CONTEXT] = true
  try {
    const { docs } = await req.payload.delete({
      collection: kind,
      where: Object.keys(where).length ? { and: [where, isReplaced] } : isReplaced,
      depth: 0,
      // Only what the result needs; a version carries the whole lesson bundle.
      select: { semver: true },
      overrideAccess: true,
      req,
    })
    return docs.length
  } finally {
    req.context[REPLACED_DELETE_CONTEXT] = before
  }
}
