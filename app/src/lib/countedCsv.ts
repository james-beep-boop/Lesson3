/**
 * What the Most discussed and Most edited CSV files share. ARES and Seavuria staff put files from
 * several schools in one sheet, so each file's columns and their order are fixed.
 */
import { csvCell } from './csvCell'
import { lessonKeysAt } from './derivedLessonEffects'
import type { PlanVersion } from './mostDiscussed'
import { PRODUCT_FILE_PREFIX } from './productName'
import { nairobiDay } from './termDates'

export interface CsvSchool {
  name: string | null
  code: string | null
}

/**
 * The lesson with `key`. Its number and title are from the first of the plan's versions that has it (the
 * Official first, then the newest), looked up by its ARES ID when it has one, because an older version
 * can know it by another key. No number or title when no version has it any more.
 */
export function lessonByKey(
  key: string,
  versions: PlanVersion[],
): { number?: number | null; title?: string | null; id: string | null } {
  const find = (wanted: string) => {
    for (const version of versions) {
      const lesson = version.lessons?.find((_, i) => lessonKeysAt(version, i).includes(wanted))
      if (lesson) return lesson
    }
  }
  const known = find(key)
  const id = known?.lessonId || (key.startsWith('ares:') ? key.slice('ares:'.length) : null)
  const lesson = (id && find(`ares:${id}`)) || known
  return { number: lesson?.number, title: lesson?.title?.trim(), id }
}

export const csvText = (columns: readonly string[], rows: Parameters<typeof csvCell>[0][][]) =>
  [...[[...columns], ...rows].map((row) => row.map(csvCell).join(',')), ''].join('\r\n')

/** `<prefix>-<list>-ARES-S0035-2026-12-23.csv`: the code, else the name in plain letters. */
export function csvFilename(list: string, { name, code }: CsvSchool, now = new Date()): string {
  const plain = (name ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return `${PRODUCT_FILE_PREFIX}-${list}-${code ?? (plain || 'school')}-${nairobiDay(now)}.csv`
}
