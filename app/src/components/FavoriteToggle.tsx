'use client'

/**
 * Favorite star (SPEC §10) — toggles a per-user favorite on a saved lesson plan or presentation version via Payload's
 * default REST (POST /api/favorites / DELETE /api/favorites/:id; `user` is stamped server-side,
 * rows are own-only). Used on the library rows (keyed to the row's Official version) and the
 * lesson page (keyed to the viewed version). State-changing → JS-driven POST/DELETE
 * (CSRF-guarded by the SameSite=Lax cookie), like EditActions.
 *
 * The server renders the current favorite id (or null); the toggle updates it optimistically from
 * the response, then `router.refresh()` re-syncs the server-rendered sections (e.g. the library's
 * "My favorites" group).
 */
import React, { useState } from 'react'
import { useRouter } from 'next/navigation'

import { caughtErrorMessage, statusMessage } from '../lib/wireError'

const FAVORITE_FAILED = "Couldn't update your favourites. Please try again."

export default function FavoriteToggle({
  versionId,
  target = 'version',
  favoriteId: initialFavoriteId,
  showLabel = false,
  labelOnMobile = false,
  onChange,
}: {
  versionId: number | string
  target?: 'version' | 'deckVersion'
  /** The caller's favorite row id for this version, or null when not favorited. */
  favoriteId: number | null
  /** Render a text label beside the star (used on the lesson page, where the bare glyph is easy to
   *  miss). Library rows keep just the glyph — space is tight and the column reads as a toggle. */
  showLabel?: boolean
  /** Catalogue rows: keep the bare aligned glyph on desktop, but reveal the label at ≤640px, where a
   *  stacked card has room and a bare icon is most ambiguous on touch. The label text is always in
   *  the DOM and hidden with CSS on desktop, so it never affects the desktop column alignment. */
  labelOnMobile?: boolean
  /** Told the new favorite row id (null when removed) as soon as the server has saved the change. */
  onChange?: (favoriteId: number | null) => void
}) {
  const router = useRouter()
  const [favoriteId, setFavoriteId] = useState(initialFavoriteId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Re-sync to the server's value whenever it changes (router.refresh / navigation re-renders this
  // component with a fresh prop). Without this, a SECOND instance of the star for the same version (the
  // "My favorites" row and the catalogue row both render one) keeps its stale local id after the
  // other instance toggled — so its DELETE targets an already-removed row and 404s ("can't
  // unfavorite"), and its filled/empty state drifts from the server. This is React's sanctioned
  // "adjust state during render when a prop changes" pattern (no effect, applied before paint).
  const [syncedFrom, setSyncedFrom] = useState(initialFavoriteId)
  if (initialFavoriteId !== syncedFrom) {
    setSyncedFrom(initialFavoriteId)
    setFavoriteId(initialFavoriteId)
  }

  const isFavorite = favoriteId != null

  const onToggle = async () => {
    setBusy(true)
    setError(null)
    try {
      if (isFavorite) {
        const res = await fetch(`/api/favorites/${favoriteId}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        })
        if (!res.ok) throw new Error(statusMessage(res.status, FAVORITE_FAILED))
        setFavoriteId(null)
        onChange?.(null)
      } else {
        const res = await fetch('/api/favorites?depth=0', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [target]: versionId }),
        })
        if (!res.ok) throw new Error(statusMessage(res.status, FAVORITE_FAILED))
        const body = (await res.json()) as { doc?: { id?: number } }
        const savedId = body.doc?.id ?? null
        setFavoriteId(savedId)
        onChange?.(savedId)
      }
      router.refresh()
    } catch (e) {
      // Surface the failure instead of looking unresponsive (GPT review 2026-07-17): the star was
      // never optimistically flipped (state changes only after a 2xx), so there is nothing to roll
      // back — just tell the user why: offline, signed out, or a server fault (issue #632). The
      // message comes from the status alone, so the star frees itself as soon as the headers arrive.
      // role="alert" announces it.
      setError(caughtErrorMessage(e, FAVORITE_FAILED))
    }
    setBusy(false)
  }

  const label = isFavorite ? 'Remove from favourites' : 'Add to favourites'
  const withLabel = showLabel || labelOnMobile
  return (
    <>
      <button
        type="button"
        // The labelled (lesson-page) variant joins the shared button system — same geometry as Edit,
        // Share, Compare and Back beside it. Deliberately NOT `.btn--primary`: selected state is
        // carried by the filled star and the label, because a filled-accent "Favorited" would give a
        // minor preference action more visual weight than the more consequential actions next to it
        // (DESIGN-button-system-2026-07-30 §2). `aria-pressed` stays the semantic source of truth.
        // The icon-only variants keep the bare `.fav-toggle` glyph styling.
        className={`fav-toggle${isFavorite ? ' is-favorite' : ''}${showLabel ? ' btn fav-toggle--labeled' : ''}${
          labelOnMobile && !showLabel ? ' fav-toggle--label-mobile' : ''
        }`}
        aria-pressed={isFavorite}
        aria-label={label}
        title={label}
        disabled={busy}
        onClick={onToggle}
      >
        <span className="fav-toggle__star" aria-hidden="true">
          {isFavorite ? '★' : '☆'}
        </span>
        {withLabel && (
          <span className="fav-toggle__label">{isFavorite ? 'Favourited' : 'Favourite'}</span>
        )}
      </button>
      {error && (
        <span role="alert" className="inline-error fav-toggle__error">
          {error}
        </span>
      )}
    </>
  )
}
