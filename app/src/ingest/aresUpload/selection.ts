import type { UploadChoices, UploadRow } from './types'

export function selectedRows(
  rows: Pick<UploadRow, 'id' | 'status' | 'individual' | 'requires'>[],
  choices: UploadChoices,
) {
  const individual = new Set(choices.replace)
  const selected = new Set(
    rows.flatMap((row) => {
      if (
        row.status === 'new' ||
        (row.status === 'replace' &&
          (row.individual ? individual.has(row.id) : choices.replaceAll === true))
      )
        return [row.id]
      return []
    }),
  )
  // A plan, spec and its companions can occupy any order in the report.
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) {
      if (selected.has(row.id) && row.requires?.some((id) => !selected.has(id))) {
        selected.delete(row.id)
        changed = true
      }
    }
  }
  return selected
}

export function includesReplacement(rows: UploadRow[], selected: ReadonlySet<string>) {
  return rows.some(({ id, status }) => status === 'replace' && selected.has(id))
}

/** Changed files that one answer covers: every replacement not ticked on its own. */
export const changedTogether = <Row extends Pick<UploadRow, 'status' | 'individual'>>(
  rows: Row[],
) => rows.filter(({ status, individual }) => status === 'replace' && !individual)

/** The check found changed files, and the choices don't say whether to update them. */
export const changedUnanswered = (
  rows: Pick<UploadRow, 'status' | 'individual'>[],
  choices: UploadChoices,
) => choices.replaceAll === undefined && changedTogether(rows).length > 0

/** A selected row takes over an Official, and the choices don't say Replace or Add. */
export function versionUnanswered(
  rows: Pick<UploadRow, 'id' | 'status' | 'individual' | 'requires' | 'planUpdate'>[],
  choices: UploadChoices,
  selected?: ReadonlySet<string>,
) {
  if (choices.planUpdate !== undefined) return false
  const picked = selected ?? selectedRows(rows, choices)
  return rows.some(({ id, planUpdate }) => planUpdate && picked.has(id))
}
