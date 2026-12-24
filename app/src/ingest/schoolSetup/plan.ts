import type { PlanDestination } from '../aresUpload/types'

export const MATERIAL_TYPES = {
  plan: 'Lesson plans',
  deck: 'Presentations',
  picture: 'Presentation pictures',
  document: 'Supporting documents',
} as const

export type MaterialKind = keyof typeof MATERIAL_TYPES
export type MaterialDate = { date: string | null; guessed?: boolean }
export type MaterialMatch = {
  kind: MaterialKind
  plan: PlanDestination
  lesson?: number | null
  name?: string
  /** The ARES ID of a supporting document, and of the one it replaces (issue 1215). */
  documentId?: string | null
  replacesDocumentId?: string
}

export const legacyUnit = ({ subject, grade, substrandId }: PlanDestination) =>
  JSON.stringify([subject.trim().toLowerCase(), grade, substrandId])

export function materialKey({ kind, plan, lesson, name }: MaterialMatch) {
  const unit = plan.id > 0 ? plan.id : (plan.unitId ?? plan.setupUnitId ?? legacyUnit(plan))
  const lessonId = lesson == null ? null : (plan.lessonIds?.[lesson - 1] ?? lesson)
  return JSON.stringify([kind, unit, lessonId, name ?? null])
}

export type Material = MaterialDate & {
  match: MaterialMatch
  source: string
  row?: string
}

export const INSTALLED = 'installed'

function beats(item: Material, current: Material) {
  const [next, now] = [item.match, current.match]
  // A copy with an ARES document ID wins over one without, whatever their dates (issue 1215).
  if (Boolean(next.documentId) !== Boolean(now.documentId)) return Boolean(next.documentId)
  if (next.documentId && next.documentId === now.replacesDocumentId) return false
  if (now.documentId && now.documentId === next.replacesDocumentId) return true
  return (
    (item.date ?? '') > (current.date ?? '') ||
    (item.date === current.date && item.source === INSTALLED)
  )
}

export function newestMaterials(items: Iterable<Material>) {
  const winners = new Map<string, Material>()
  for (const item of items) {
    const key = materialKey(item.match)
    const current = winners.get(key)
    if (!current || beats(item, current)) winners.set(key, item)
  }
  return winners
}

/** Leaves out documents from a ZIP that a newer document taking part here says it replaces. */
export function withoutRetired(winners: Map<string, Material>) {
  const retired = new Set([...winners.values()].map(({ match }) => match.replacesDocumentId))
  return new Map(
    [...winners].filter(
      ([, { match, row }]) => !row || !match.documentId || !retired.has(match.documentId),
    ),
  )
}

export function missingPresentations(winners: Iterable<Material>) {
  const materials = [...winners]
  const decks = new Set(
    materials.filter(({ match }) => match.kind === 'deck').map(({ match }) => materialKey(match)),
  )
  return materials
    .filter(({ match }) => match.kind === 'plan')
    .flatMap(({ match: { plan } }) =>
      plan.lessons.some(({ number }) =>
        decks.has(materialKey({ kind: 'deck', plan, lesson: number })),
      )
        ? []
        : [`${plan.subject} Grade ${plan.grade} · ${plan.title}`],
    )
}

export function documentKey(kind: string, mimeType?: string | null) {
  return JSON.stringify([kind, mimeType])
}
