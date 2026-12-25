import { planSeries, type VersionSeries } from '@/lib/versionSeries'

/**
 * The link that opens a saved version in the admin editor. Every screen that links to the editor
 * builds its URL here, so a new parameter cannot drift between them.
 *
 * The result is `/admin/collections/<collection>/<versionId>`, then `?edit=1` when editing is wanted,
 * then `combineWith`, `lesson` and `planVersion` when given, in that order. Values are encoded by
 * URLSearchParams. `lesson` is passed as a string when it comes from a URL hash, so its digits are
 * kept exactly.
 */
export function editVersionHref({
  collection,
  versionId,
  edit = true,
  combineWith,
  lesson,
  planVersion,
}: {
  /** The version collection. Defaults to lesson-plan versions. */
  collection?: VersionSeries['versions'] | null
  versionId: number
  /** Whether to ask the editor to open unlocked (`?edit=1`). Defaults to true. */
  edit?: boolean
  /** The version to combine this one with (`?combineWith=<id>`). Combine callers pass `edit: false`. */
  combineWith?: number
  lesson?: string | number
  planVersion?: number
}): string {
  const params = new URLSearchParams()
  if (edit) params.set('edit', '1')
  if (combineWith !== undefined) params.set('combineWith', String(combineWith))
  if (lesson !== undefined) params.set('lesson', String(lesson))
  if (planVersion !== undefined) params.set('planVersion', String(planVersion))
  const query = params.toString()
  return `/admin/collections/${collection ?? planSeries.versions}/${versionId}${query ? `?${query}` : ''}`
}
