'use client'

import { TEACHING_PATH } from '@/lib/teachingGrid'
import { CLASSROOM_MANAGER_HOP } from '@/lib/classroomManager'
import { CLASSROOM_APP_NAME } from '@/lib/productName'
import React, { useEffect, useRef, useState } from 'react'

import type { UserTypeLabel } from '../../access'
import { initials } from '../../lib/initials'
import { EXPLICIT_LOGOUT_HEADER } from '../IdleLogout/expiryLogoutGuard'
import { DisplayNameForm } from './DisplayNameForm'

/**
 * Top-right user menu — the two-letter initials avatar that opens a small dropdown:
 *   line 1: the user's type (Teacher / Subject-grade administrator / Site administrator)
 *   scope: "Administrator: …" when the user administers a subject-grade (DESIGN-user-model-language,
 *          2026-07-29). No "Editing access" line (issue 857): it repeats What I teach. "Editor" is no
 *          longer a type, so an editor-only user shows just "Teacher".
 *   next:  the login name (email)
 *   then:  "Go to Classroom Navigator" (issue 1088), a centred blue button, only while "Classroom
 *          Navigator is installed on this server" is on; greyed out until the account is set up
 *   then:  "Messages" (with the unread count) — moved here from the top nav
 *   then:  "What I teach", except for a Site administrator, who can already edit everything (#856)
 *   then:  "Log Out"
 *   foot:  the application version, quiet ("Version 1.14"), from the same source as the sign-in page
 *          and the Guide footer. It is the SOFTWARE's version — a lesson plan's own version ("Version
 *          1.0.0") belongs to the lesson page, never here.
 *
 * Shared by BOTH surfaces (frontend header + admin header) so they match exactly; each surface only
 * supplies the theme colors for the shared `.user-menu*` classes. Logout clears the shared auth cookie
 * and does a full navigation to the single login page (surface-agnostic — works from / and /admin).
 * A small unread badge sits on the avatar itself so a waiting message is visible without opening it.
 */
export function UserMenu({
  schoolName,
  typeLabel,
  scopeLines = [],
  displayName,
  loginName,
  unread,
  userId,
  appVersion,
  showTeaching = true,
  classroomManager,
}: {
  schoolName?: React.ReactNode
  typeLabel: UserTypeLabel
  /** Pre-formatted access-scope lines ("Administrator: …"), already filtered by
   *  `accountMenuScopeLines`; each renders as its own line beneath the type. Empty for teachers. */
  scopeLines?: string[]
  /** Source for the two-letter avatar (the user's name). */
  displayName: string
  /** Shown beneath the type/scope — the email they sign in with. */
  loginName: string
  /** Unread message count — badges the avatar and the Messages item (0 hides both). */
  unread: number
  /** The signed-in user's id — the PATCH target for the display-name edit. */
  userId: number
  /** Finished application-version label (`appVersionLabel`), computed on the server: the release
   *  environment is not readable in this client component. */
  appVersion: string
  /** Show "What I teach". False for a Site administrator, who has nothing to ask for (#856). */
  showTeaching?: boolean
  /** "Go to Classroom Navigator" (docs/CLASSROOM-MANAGER-API.md §4.1a): `ready`, greyed out while the
   *  account is `notReady`, or left out (the setting is off). */
  classroomManager?: 'ready' | 'notReady'
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        // Escape is a keyboard dismissal — return focus to the trigger so the user isn't dropped
        // at the top of the document (APG disclosure pattern). Outside-CLICK deliberately doesn't.
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const onLogout = async () => {
    try {
      // Marked as a person's Log out: Manage's expiry guard never holds it back (issue 1088).
      await fetch('/api/users/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { [EXPLICIT_LOGOUT_HEADER]: '1' },
      })
    } catch {
      // Ignore network errors — navigate away regardless so a failed request can't strand the user.
    } finally {
      // Logout deliberately reloads the document so no authenticated client state survives.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign('/login')
    }
  }

  return (
    <div className="user-menu" ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        className="user-menu__avatar"
        aria-expanded={open}
        aria-label={unread > 0 ? `Account menu, ${unread} unread messages` : 'Account menu'}
        title={loginName}
        onClick={() => setOpen((o) => !o)}
      >
        {initials(displayName)}
        {unread > 0 && (
          <span className="user-menu__avatar-badge" aria-hidden="true">
            {unread}
          </span>
        )}
      </button>
      {/* Disclosure pattern, NOT ARIA menu roles (D6): role="menu"/aria-haspopup promise arrow-key
          navigation this never implemented — for two items, plain tab order through a toggled
          region is the honest semantics (APG disclosure-navigation pattern). Escape + outside
          click close it above. */}
      {open && (
        <div className="user-menu__dropdown">
          {schoolName}
          <div className="user-menu__type">{typeLabel}</div>
          {scopeLines.map((line) => (
            <div key={line} className="user-menu__scope">
              {line}
            </div>
          ))}
          <div className="user-menu__name">{loginName}</div>
          {/* Through the sign-in page, which sends a signed-in person on to `/cbe/` on the host name
              the browser used (§3) and checks the setting and the account again on the server.
              In a new tab, so the Lesson3 page stays open (David, 2026-12-21). */}
          {classroomManager === 'ready' && (
            <a
              className="btn btn--primary user-menu__classroom"
              href={CLASSROOM_MANAGER_HOP}
              target="_blank"
              rel="noopener noreferrer"
            >
              Go to {CLASSROOM_APP_NAME}
            </a>
          )}
          {classroomManager === 'notReady' && (
            <button
              type="button"
              className="btn btn--primary user-menu__classroom"
              disabled
              title="You can use this after you have finished setting up your account."
            >
              Go to {CLASSROOM_APP_NAME}
            </button>
          )}
          <DisplayNameForm userId={userId} displayName={displayName} />
          {/* Cross-surface (admin → frontend) → a plain <a>, like the rest of the nav. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- existing plain link, kept as is; the rule flags every internal <a> since the [...missing] catch-all route (issue 631) */}
          <a className="user-menu__item" href="/messages">
            Messages
            {unread > 0 && <span className="user-menu__badge">{unread}</span>}
          </a>
          {showTeaching && (
            <a className="user-menu__item" href={TEACHING_PATH}>
              What I teach
            </a>
          )}
          <button type="button" className="user-menu__logout" onClick={onLogout}>
            Log Out
          </button>
          <div className="user-menu__version">{appVersion}</div>
        </div>
      )}
    </div>
  )
}
