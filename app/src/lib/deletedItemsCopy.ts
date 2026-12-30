import type { DeletedItem } from './deletedItems'
import { plural } from './plural'
import { SUPPORTING_FILE_KINDS } from './supportingFiles'

export const defaultDeletedItemsRetentionDays = 30
export const aresUnitInUse = 'An uploaded lesson plan already uses this ARES unit.'

export function deletedItemsPeriod(days: number) {
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

export function restoreAfterDelete(days: number) {
  return `You can restore it from Manage → Recently deleted for ${deletedItemsPeriod(days)}.`
}

/** The tables of Manage → Recently deleted, in order. */
export const deletedSections = [
  { id: 'plans', title: 'Lesson plans' },
  { id: 'presentations', title: 'Presentations' },
  { id: 'documents', title: 'Other documents' },
] as const
export type DeletedSection = (typeof deletedSections)[number]['id']

/** What was deleted: "Whole plan (3 versions)", "Version 1.2.0" or "Student Materials". */
export function deletedItemWhat({
  kind,
  version,
  versions,
  documentKind,
}: Pick<DeletedItem, 'kind' | 'version' | 'versions' | 'documentKind'>): string {
  if (kind === 'supporting-files')
    return SUPPORTING_FILE_KINDS.find(({ value }) => value === documentKind)?.label ?? 'Document'
  if (kind === 'lesson-plans' || kind === 'decks') {
    const whole = kind === 'decks' ? 'Whole presentation' : 'Whole plan'
    return versions === null ? whole : `${whole} (${plural(versions, 'version')})`
  }
  return version ? `Version ${version}` : 'Version'
}
