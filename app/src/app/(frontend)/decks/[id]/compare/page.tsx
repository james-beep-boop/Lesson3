import { notFound } from 'next/navigation'

import { diffDeckVersionsCached } from '@/decks/compareVersions'
import type { Deck } from '@/payload-types'
import { findReadableDeck, findReadableDeckVersions } from '@/lib/readBundle'
import { relId } from '@/lib/relId'
import { getSession, requireUserOrNotFound } from '@/lib/session'
import { deckSeries } from '@/lib/versionSeries'
import { renderComparePage, type CompareSearchParams } from '@/components/Compare/renderComparePage'

/** As Manage names a presentation. */
const deckName = (deck: Deck) => `Lesson ${deck.lessonNumber} · ${deck.title}`

/** The browser tab names the comparison as its heading does. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { payload, user } = await getSession()
  if (!user) return {}
  const deck = await findReadableDeck(payload, { id: (await params).id, user })
  return deck ? { title: `Compare: ${deckName(deck)}` } : {}
}

/**
 * Two versions of one presentation, slide by slide, words only (issue 1302): the lesson plan's Compare
 * page (`lessons/[id]/compare`) with one row per slide in place of one per document area.
 */
export default async function DeckCompareView({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: CompareSearchParams
}) {
  const { id } = await params
  const { payload, user } = await requireUserOrNotFound()

  // Every teacher can read every presentation's record, so the versions decide who sees this page.
  const deck = await findReadableDeck(payload, { id, user })
  if (!deck) notFound()
  const versions = await findReadableDeckVersions(payload, { deckIds: [deck.id], user })
  if (!versions.length) notFound()

  return renderComparePage({
    payload,
    userId: user.id,
    series: deckSeries,
    parent: deck,
    title: deckName(deck),
    backHref: `/lessons/${relId(deck.lessonPlan)}`,
    versions,
    searchParams,
    readGroups: (fromId, toId) => diffDeckVersionsCached(payload, fromId, toId),
    identicalText:
      'The words and teacher notes are the same in these two versions. Pictures and the fields under Details are not compared.',
  })
}
