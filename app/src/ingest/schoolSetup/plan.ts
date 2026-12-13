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

export function newestMaterials(items: Iterable<Material>) {
  const winners = new Map<string, Material>()
  for (const item of items) {
    const key = materialKey(item.match)
    const current = winners.get(key)
    if (
      !current ||
      (item.date ?? '') > (current.date ?? '') ||
      (item.date === current.date && item.source === INSTALLED)
    ) {
      winners.set(key, item)
    }
  }
  return winners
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
