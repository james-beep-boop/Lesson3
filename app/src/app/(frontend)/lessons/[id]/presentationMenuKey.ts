/**
 * Not a `'use client'` module: the lesson page (a server component) calls this, and Next.js throws
 * when the server calls a function exported from a client module (issue 654 review R6). The client
 * list (`PresentationMenu.tsx`) imports it from here too.
 */
import { relId } from '@/lib/relId'
import type { SlideDeck } from './PresentationMenu'

/**
 * The React key of a lesson's Presentation menu. Following a link that changes only the query (another
 * plan version, another presentation of the same lesson) keeps the page's client state, and the menu
 * reads `initiallyOpen` only when it mounts. So the key changes with everything the menu is opened on,
 * and such a link mounts a new menu, open when it asks to be.
 */
export function presentationMenuKey(planVersionId: number, deck: SlideDeck, open: boolean): string {
  return [planVersionId, deck.id, relId(deck.officialVersion), deck.planVersionId ?? '', open].join(
    ':',
  )
}
