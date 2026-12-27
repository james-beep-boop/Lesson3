'use client'

/**
 * Manage — a list of saved versions, used twice: "Your saved versions" (the caller's own, every role)
 * and "Delete individual versions" (an administrator's cleanup queue). The label opens the version in
 * the editor, with edit intent (`?edit=1` — click resumes editing, decided 2026-07-01) only where the
 * caller may edit; Compare to Official opens the existing saved-version comparison in a new tab; and
 * Delete removes it after a confirm (`DELETE /api/lesson-bundle-versions/:id` — the server access +
 * Official guard remain the authority) before refreshing the server view.
 *
 * ⚑ EVERY ACTION IS A PER-ROW DECISION THE SERVER MADE (Proposal B, 2026-10-22). The cleanup queue's
 * rows are all deletable, non-Official and editable by construction, but a person's own list mixes
 * Officials, revoked subject-grades and ordinary versions (`lib/personalVersions.ts`), so a role-wide
 * switch could not say what one row allows. `showContinueEditing` stays list-wide for one reason: on
 * the cleanup queue an administrator can edit every row, yet the duplicate button is omitted there.
 */
import React, { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from '@/components/Notices'

import { API_BASE } from '../../lib/apiBase'
import { CURATION_APPROVAL_LABEL } from '../../lib/curationApproval'
import { matchesTokenAnd, tokenise } from '../../lib/substrand'
import {
  caughtErrorMessage,
  documentLockedMessage,
  responseErrorMessage,
} from '../../lib/wireError'
import type { PresentationFavoriteRow } from '../../lib/personalVersions'
import FavoriteToggle from '../FavoriteToggle'
import NewerOfficialPresentationNotice from '../NewerOfficialPresentationNotice'
import CompareToOfficialLink from '../CompareToOfficialLink'
import { planSeries, type VersionSeries } from '../../lib/versionSeries'
import { editVersionHref } from '../../lib/editVersionHref'
import { useRestoreAfterDelete } from '../Manage/DeletedItemsRetention'
import { withUnsavedWarning } from '../EditRecovery/unsavedWarning'

export interface CandidateRow {
  presentationFavorite?: PresentationFavoriteRow
  id: number
  lessonPlanId: number | null
  /** The Compare to Official baseline, set by the server only for a KNOWN non-Official row
   *  (`versionActions`); null means no Compare. */
  officialVersionId: number | null
  label: string
  semver: string
  /** "Based on an older plan" / "… presentation" (issue 770), shown after the version number. */
  roundNote?: string | null
  sgLabel: string
  authorName: string | null
  savedAt: string
  /** Display only ("Official" in the details line). Never derive an action from it: the server
   *  decided `canDelete` and the baseline above with an unresolved plan permitting neither. */
  isOfficial: boolean
  curationApprovedAt?: string | null
  curationApprover?: string | null
  canDelete: boolean
  canEdit: boolean
}

const DELETE_FAILED = "Couldn't delete that version. Please try again."

export function CandidateList({
  rows,
  emptyText,
  showAuthor,
  showContinueEditing,
  searchLabel,
  collection = planSeries.versions,
}: {
  rows: CandidateRow[]
  emptyText: string
  showAuthor: boolean
  showContinueEditing: boolean
  /** The search box's accessible name — distinct per list, since an administrator's page has two. */
  searchLabel: string
  collection?: VersionSeries['versions']
}) {
  const restoreAfterDelete = useRestoreAfterDelete()
  const router = useRouter()
  const [busyId, setBusyId] = useState<number | null>(null)
  const [query, setQuery] = useState('')

  // Client-side, like the other bounded Manage lists (D11): these rows are already loaded and scoped
  // to what the caller may delete, so filtering them is a string comparison, not a round trip.
  //
  // The rule itself comes from `lib/substrand.ts` — the SAME one `DeletePlansPanel` reaches through
  // `filterRows`, so the two boxes on this page cannot disagree about what a query means. Tokenised
  // ONCE for the whole pass, per that module's own note about per-row re-splitting.
  const shown = useMemo(() => {
    const tokens = tokenise(query)
    if (tokens.length === 0) return rows
    return rows.filter((r) =>
      matchesTokenAnd(
        [r.label, r.sgLabel, `Version ${r.semver}`, r.authorName ?? ''].join(' '),
        tokens,
      ),
    )
  }, [rows, query])

  // The empty STATE (no candidates at all) is instructional copy and predates the search box; it is
  // not the same thing as "your search matched nothing", which is a dead end the reader can back out
  // of. Keeping them distinct means the instructional text never appears as the answer to a query.
  if (rows.length === 0) return <p className="lp-manage__empty">{emptyText}</p>

  const apiBase = API_BASE

  const onDelete = async (row: CandidateRow) => {
    if (busyId != null) return
    // Held across the warning lookup, so a second click cannot open a second confirmation.
    setBusyId(row.id)
    // Deleting a version discards the unsaved work kept on it (SPEC §5) — say so when there is some.
    const question = await withUnsavedWarning(
      `Delete “${row.label}” v${row.semver}? ${restoreAfterDelete}`,
      row.id,
      { apiBase, collection },
    )
    if (!window.confirm(question)) {
      setBusyId(null)
      return
    }
    try {
      const res = await fetch(`${apiBase}/${collection}/${row.id}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!res.ok)
        throw new Error(
          documentLockedMessage(res) ?? (await responseErrorMessage(res, DELETE_FAILED)),
        )
      toast.success(`Deleted “${row.label}” v${row.semver}.`)
      router.refresh()
    } catch (e) {
      toast.error(caughtErrorMessage(e, DELETE_FAILED))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <div className="lp-admin-list__bar">
        <input
          className="lp-admin-list__search"
          type="search"
          aria-label={searchLabel}
          placeholder={`${searchLabel}…`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {shown.length === 0 && (
        <p className="lp-manage__empty">No saved versions match “{query.trim()}”.</p>
      )}
      {shown.length > 0 && (
        <ul className="lp-manage__list">
          {shown.map((row) => {
            // Edit intent only where the caller may edit: elsewhere (a subject-grade whose editing
            // access was revoked) the title opens the version to read.
            const href = editVersionHref({
              collection,
              versionId: row.id,
              edit: row.canEdit,
            })
            // One metadata LINE, not a row of floating chips. The version is ordinary metadata here:
            // it used to render as `.lp-admin-list__badge`, which gave a piece of status the shape of a
            // control — exactly what the button system's "status is not a variant" rule forbids. For
            // the same reason "Official" is a word in that line, as in the Versions list, not a badge.
            const favorite = row.presentationFavorite
            const official = favorite?.official
            const meta = [
              row.sgLabel,
              `Version ${row.semver}`,
              row.roundNote ?? null,
              row.isOfficial ? 'Official' : null,
              row.curationApprovedAt ? CURATION_APPROVAL_LABEL : null,
              row.curationApprovedAt ? row.curationApprover : null,
              showAuthor ? (row.authorName ?? 'Unknown author') : null,
              row.savedAt ? `Saved ${row.savedAt}` : null,
            ].filter(Boolean)
            return (
              <li key={row.id} className="lp-manage__row">
                <div className="lp-manage__row-main">
                  <Link className="lp-manage__link" href={href}>
                    {row.label}
                  </Link>
                  <p className="lp-manage__meta">{meta.join(' · ')}</p>
                  {favorite && official && (
                    <NewerOfficialPresentationNotice
                      favorite={{ id: row.id, semver: row.semver, round: favorite.round }}
                      official={official}
                      href={editVersionHref({ collection, versionId: official.id, edit: false })}
                      className="lp-manage__meta"
                    />
                  )}
                </div>
                {/* "Your saved versions" gets a named return path to the caller's own work. The cleanup
                queue — other people's versions — omits that duplicate action; its title remains a
                quiet link to the same editor if an exceptional inspection is needed. */}
                <div className="lp-manage__row-actions">
                  {favorite && (
                    <FavoriteToggle
                      target="deckVersion"
                      versionId={row.id}
                      favoriteId={favorite.id}
                      showLabel
                    />
                  )}
                  {/* The server sets a baseline only for a KNOWN non-Official row: an Official
                      compared with itself says nothing, and an unknown state must not be guessed. */}
                  {row.officialVersionId != null && row.lessonPlanId != null && (
                    <CompareToOfficialLink
                      className="btn"
                      parentId={row.lessonPlanId}
                      officialVersionId={row.officialVersionId}
                      candidateVersionId={row.id}
                    />
                  )}
                  {showContinueEditing && row.canEdit && (
                    <Link className="btn" href={href}>
                      Continue editing
                    </Link>
                  )}
                  {row.canDelete && (
                    <button
                      type="button"
                      className="btn btn--danger"
                      disabled={busyId != null}
                      onClick={() => void onDelete(row)}
                    >
                      {busyId === row.id ? 'Deleting…' : 'Delete'}
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
