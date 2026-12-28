import type { Where } from 'payload'

/*
 * Which stored picture goes with a slide:
 *
 * - the editor's preview (`usePictures`, in the browser), which filters rows it has already read;
 * - the PowerPoint and PDF download (`findDeckArt`), which asks the database with `artWhere`.
 * - the school setup cache check, which filters a batch of rows with `artRowMatches`.
 *
 * Keep this file free of `node:` imports, so the browser can load it.
 */

/** The fields of a supporting-file row that decide which picture it is. */
export type ArtRow = {
  id: number
  title: string
  filename?: string | null
  lessonNumber?: number | null
  lessonKey?: string | null
}

/** The lesson a slide belongs to: its number, and its keys in the plan version. */
export type ArtLesson = { lessonNumber: number; lessonKeys?: string[] }

export type DeckArtKey = ArtLesson & {
  lessonPlan: number
  artId: string
}

/**
 * Whether a picture row is this lesson's picture. A row with no lesson key belongs to the lesson with
 * its number. A row with a key belongs to any lesson with that key, and must also have a number; a
 * row with a key and no number is left out (a retired or parked row).
 *
 * This must agree with `artWhere` below: change one, change the other, and keep the parity test
 * (`tests/unit/artMatch.spec.ts`) passing. The plan and kind are part of the query; the art id is the
 * title, and the caller groups rows by it.
 */
export function artRowMatches(row: ArtRow, { lessonNumber, lessonKeys }: ArtLesson): boolean {
  if (row.lessonKey == null) return row.lessonNumber === lessonNumber
  return row.lessonNumber != null && (lessonKeys?.includes(row.lessonKey) ?? false)
}

/**
 * The newest row by id, from rows that already match the lesson (`artRowMatches`). A picture is the
 * newest matching row, even if its file is missing; the caller then looks at that row's file only.
 */
export function pickNewestArt<T extends { id: number }>(rows: readonly T[]): T | undefined {
  let newest: T | undefined
  for (const row of rows) if (!newest || row.id > newest.id) newest = row
  return newest
}

/** `artRowMatches` for one art id in the database. Must agree with `artRowMatches` above. */
export const artWhere = ({ lessonPlan, lessonNumber, artId, lessonKeys }: DeckArtKey): Where => ({
  and: [
    { lessonPlan: { equals: lessonPlan } },
    {
      or: [
        { and: [{ lessonNumber: { equals: lessonNumber } }, { lessonKey: { exists: false } }] },
        ...(lessonKeys?.length
          ? [{ and: [{ lessonKey: { in: lessonKeys } }, { lessonNumber: { exists: true } }] }]
          : []),
      ],
    },
    { kind: { equals: 'deck-art' } },
    { title: { equals: artId } },
  ],
})
