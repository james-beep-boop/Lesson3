import { formatDay } from '../../lib/formatDate'
import type { VersionChoice } from './index'

/**
 * The picker's label for each version, distinct within the list (review of #795, R6): number and
 * note, then the save date where two would read the same, then their order where even that is
 * shared. `prefix` is put before the number ("Version " in the presentation switcher).
 */
export function choiceLabels(versions: VersionChoice[], prefix = ''): Map<number, string> {
  const base = (v: VersionChoice) =>
    [`${prefix}${v.semver ?? ''}`, v.note].filter(Boolean).join(' · ')
  const withDay = (v: VersionChoice) => {
    const label = base(v)
    const shared = versions.some((other) => other.id !== v.id && base(other) === label)
    return shared && v.createdAt ? `${label} · saved ${formatDay(v.createdAt)}` : label
  }
  const labels = new Map<number, string>()
  for (const v of versions) {
    const label = withDay(v)
    const same = versions
      .filter((other) => withDay(other) === label)
      .sort((x, y) => Date.parse(x.createdAt ?? '') - Date.parse(y.createdAt ?? '') || x.id - y.id)
    labels.set(
      v.id,
      same.length > 1
        ? `${label} (${same.findIndex((o) => o.id === v.id) + 1} of ${same.length})`
        : label,
    )
  }
  return labels
}
