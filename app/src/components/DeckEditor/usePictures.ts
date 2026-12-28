import { useEffect, useState } from 'react'

import {
  deckOnPlanVersion,
  lessonKeysAt,
  type DocumentSnapshot,
} from '../../lib/derivedLessonEffects'
import { artRowMatches, pickNewestArt } from '../../decks/artMatch'
import { relId } from '../../lib/relId'
import type { SupportingFile } from '../../payload-types'

/** The address of each of the lesson's stored presentation pictures, by art id. */
export type Pictures = ReadonlyMap<string, string>

const none: Pictures = new Map()

type StoredPicture = Pick<
  SupportingFile,
  'id' | 'title' | 'filename' | 'lessonNumber' | 'lessonKey'
>

const read = async (url: string) => {
  const res = await fetch(url, { credentials: 'same-origin' })
  return res.ok ? res.json() : null
}

/**
 * Finds the pictures through the supporting files' own list and file addresses, so their access rules
 * decide who sees one. A picture not in the answer keeps its placeholder: one never uploaded, one
 * drawn by the builder or kept beside its files, or any the reader may not see.
 *
 * A picture is the lesson's, and is chosen as in a download (`findDeckPictures`, through `artRowMatches`
 * and `pickNewestArt`): the newest matching row of each art id, and only that row's file is looked at.
 * `planVersion` is the one the editor was opened with; without it, the plan's Official version.
 */
export function usePictures(deck: unknown, planVersion: number | null): Pictures {
  const deckId = relId(deck)
  const [pictures, setPictures] = useState(none)
  useEffect(() => {
    if (deckId == null) return
    let cancelled = false
    const load = async () => {
      const found = await read(`/api/decks/${deckId}?depth=0`)
      const plan = relId(found?.lessonPlan)
      if (plan == null) return
      const versionId =
        planVersion ??
        relId(
          (await read(`/api/lesson-plans/${plan}?depth=0&select[officialVersion]=true`))
            ?.officialVersion,
        )
      if (versionId == null) return
      const [version, files]: [DocumentSnapshot | null, { docs: StoredPicture[] } | null] =
        await Promise.all([
          read(
            `/api/lesson-bundle-versions/${versionId}?depth=0&select[lessonKeys]=true` +
              '&select[meta][substrand_id]=true&select[lessons][lessonId]=true' +
              '&select[lessons][number]=true&select[lessons][title]=true',
          ),
          read(
            `/api/supporting-files?where[lessonPlan][equals]=${plan}` +
              '&where[kind][equals]=deck-art&sort=id&depth=0&pagination=false' +
              '&select[title]=true&select[filename]=true' +
              '&select[lessonNumber]=true&select[lessonKey]=true',
          ),
        ])
      const shown = version && deckOnPlanVersion(found, version)
      if (cancelled || !shown || !files) return
      const keys = lessonKeysAt(
        version,
        version.lessons!.findIndex(({ number }) => number === shown.lessonNumber),
      )
      const lesson = { lessonNumber: shown.lessonNumber, lessonKeys: keys }
      const matching = files.docs.filter((row) => artRowMatches(row, lesson))
      setPictures(
        new Map(
          [...new Set(matching.map(({ title }) => title))].flatMap((artId) => {
            const newest = pickNewestArt(matching.filter(({ title }) => title === artId))
            return newest?.filename
              ? [
                  [
                    artId,
                    `/api/supporting-files/file/${encodeURIComponent(newest.filename)}`,
                  ] as const,
                ]
              : []
          }),
        ),
      )
    }
    // No answer means placeholders, never a broken editor.
    load().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [deckId, planVersion])
  return pictures
}
