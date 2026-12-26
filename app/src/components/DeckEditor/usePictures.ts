import { useEffect, useState } from 'react'

import { relId } from '../../lib/relId'

/** The address of each of the lesson's stored presentation pictures, by art id. */
export type Pictures = ReadonlyMap<string, string>

const none: Pictures = new Map()

const read = async (url: string) => {
  const res = await fetch(url, { credentials: 'same-origin' })
  return res.ok ? res.json() : null
}

/**
 * Finds the pictures through the supporting files' own list and file addresses, so their access rules
 * decide who sees one. A picture not in the answer keeps its placeholder: one never uploaded, one
 * drawn by the builder or kept beside its files, or any the reader may not see.
 */
export function usePictures(deck: unknown): Pictures {
  const deckId = relId(deck)
  const [pictures, setPictures] = useState(none)
  useEffect(() => {
    if (deckId == null) return
    let cancelled = false
    const load = async () => {
      const found = await read(`/api/decks/${deckId}?depth=0`)
      const plan = relId(found?.lessonPlan)
      if (plan == null || found.lessonNumber == null) return
      const files = await read(
        `/api/supporting-files?where[lessonPlan][equals]=${plan}` +
          `&where[lessonNumber][equals]=${found.lessonNumber}&where[kind][equals]=deck-art` +
          '&sort=id&depth=0&pagination=false&select[title]=true&select[filename]=true',
      )
      if (cancelled || !files) return
      // Oldest first, so the newest of two files with one art id wins, as in a download.
      const rows = files.docs as { title: string; filename?: string | null }[]
      setPictures(
        new Map(
          rows.flatMap(({ title, filename }) =>
            filename
              ? [[title, `/api/supporting-files/file/${encodeURIComponent(filename)}`] as const]
              : [],
          ),
        ),
      )
    }
    // No answer means placeholders, never a broken editor.
    load().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [deckId])
  return pictures
}
