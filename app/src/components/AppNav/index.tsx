import React from 'react'
import { getPayload } from 'payload'
import config from '@payload-config'

import { canUseAdminPanel, isSiteAdmin, userTypeLabel } from '../../access'
import { accountMenuScopeLines, resolveAccessSummary } from '../../lib/accessScopes'
import { appVersionLabel, currentAppVersion } from '../../lib/appVersion'
import { countWaitingForApproval } from '../../lib/awaitingApproval'
import { hasUnread } from '../../lib/discussions'
import { loadEditingTourGrantsOrNone, replayTourScopeIds } from '../../lib/editingTour'
import { countWaitingNotes } from '../../lib/feedbackNotes'
import { MOST_EDITED_PATH } from '../../lib/mostEdited'
import { schoolNameForRender, systemFlagsForRender } from '../../lib/systemFlags'
import { readyForClassroomManager } from '../../lib/classroomManager'
import GuideMenu from '../GuideMenu'
import { STEP_PAGES } from '../GuideMenu/stepPages'
import SchoolName from '../SchoolName'
import { UserMenu } from '../UserMenu'
import NavigationFreshness, {
  DiscussBadges,
  LiveDiscussBadges,
  type NavState,
} from './NavigationFreshness'
import type { User } from '../../payload-types'

/**
 * The ONE top navigation, rendered identically on both surfaces (the frontend header and the admin
 * header) so they match — same items, order, and styling. Items:
 *
 *   Lessons · Discuss · [Manage] · Guide ▾ · {avatar dropdown}
 *
 * "Discuss" opens the forum, with a dot when something in a discussion you take part in is unread
 * (§16.1), and the number of your own notes for later still waiting (issue 1477). While the forum is switched off it opens Most edited instead, which counts edits, not posts,
 * and so stays (issue 1295). The switch is the render's one reading (`systemFlagsForRender`), the same
 * one the Discussions page gate uses.
 *
 * "Manage" appears only for users who can use the admin panel (anyone with editing access, a
 * subject-grade admin, or a site admin); plain Teachers do not see it. Plain `<a>`
 * links: this nav also renders above the editors under `/admin`, a separate Next app, and leaving it
 * is a full navigation. Using `<a>` for every item keeps the markup (and behavior) identical on both.
 *
 * "Guide" opens a dropdown (issue 1448). Its "Take the guided tour again" is offered on the frontend
 * only: someone in an editor does not need the tour (David, 2026-12-31).
 *
 * Messages lives INSIDE the avatar dropdown (below the email, above Log Out), not as a top-level item.
 * The unread badge is the in-app half of the §10 notification model (server-rendered per page load —
 * no websockets/polling; see DECISIONS 2026-07-02): counted here and passed to the menu, which shows
 * it both on the avatar (so unread is visible without opening the menu) and on the Messages item.
 */
export async function AppNav({
  user,
  frontend = false,
}: {
  user: User
  /** The frontend header, not the admin one: re-check the forum state after soft navigations
   *  (`NavigationFreshness`), and offer the guided tour in the Guide menu. */
  frontend?: boolean
}) {
  const payload = await getPayload({ config })
  // Independent reads → run concurrently, both best-effort so the nav can't break on a DB hiccup.
  // Truthfulness contract (decided 2026-07-29): the TYPE is always shown — it's pure, never queried,
  // so it can't be wrong. The scope-label *lines* need a read (subject-grade names), so on failure
  // they degrade to absent — the same posture as the unread count degrading to 0. This omits detail,
  // it does not misstate: editing access is server-enforced and unaffected, and the type is unchanged
  // (an editor is a "Teacher" with or without the line). A "(unavailable)" placeholder would be
  // uglier and no more useful, so we show the type alone.
  const [unread, summary, forum, schoolName, pendingApprovals, flags, tourGrants] =
    await Promise.all([
      countUnread(payload, user),
      resolveAccessSummary(payload, user).catch(() => ({
        typeLabel: userTypeLabel(user),
        lines: [],
      })),
      forumState(payload, user),
      schoolNameForRender(payload),
      // New accounts (Site admins) + editing requests in the administrator's scope; 0 for others.
      countWaitingForApproval(payload, user).catch(() => 0),
      // The render's one settings read (never throws; a failed read is "off").
      systemFlagsForRender(payload),
      // Best effort: a failed read replays the teacher tour alone.
      frontend ? loadEditingTourGrantsOrNone(payload, replayTourScopeIds(user)) : [],
    ])
  return (
    <nav className="app-nav" aria-label="Primary">
      {/* eslint-disable @next/next/no-html-link-for-pages */}
      <a className="app-nav__link" href="/">
        Lessons
      </a>
      <a className="app-nav__link" href={forum.forumEnabled ? '/discuss' : MOST_EDITED_PATH}>
        Discuss
        {frontend ? (
          // `useSearchParams` needs a Suspense boundary.
          <React.Suspense fallback={<DiscussBadges {...forum} />}>
            <NavigationFreshness rendered={forum} />
          </React.Suspense>
        ) : (
          <LiveDiscussBadges rendered={forum} />
        )}
      </a>
      {canUseAdminPanel(user) && (
        <a className="app-nav__link" href="/manage">
          Manage
          {pendingApprovals > 0 && (
            <>
              <span className="app-nav__badge" aria-hidden="true">
                {pendingApprovals}
              </span>
              <span className="visually-hidden"> ({pendingApprovals} waiting for approval)</span>
            </>
          )}
        </a>
      )}
      {/* eslint-enable @next/next/no-html-link-for-pages */}
      <GuideMenu
        steps={STEP_PAGES.filter(({ visibleTo }) => visibleTo(user, flags)).map(
          ({ label, href }) => ({
            label,
            href,
          }),
        )}
        showTechnicianGuide={isSiteAdmin(user)}
        tour={
          frontend
            ? {
                name: user.name,
                header: {
                  forumEnabled: forum.forumEnabled,
                  classroomManager: flags.classroomManager,
                  showManage: canUseAdminPanel(user),
                  typeLabel: summary.typeLabel,
                },
                editingGrants: tourGrants,
              }
            : undefined
        }
      />
      <UserMenu
        schoolName={<SchoolName name={schoolName} />}
        typeLabel={summary.typeLabel}
        scopeLines={accountMenuScopeLines(summary.lines)}
        displayName={user.name ?? user.email}
        loginName={user.email}
        unread={unread}
        userId={user.id}
        appVersion={appVersionLabel(currentAppVersion())}
        showTeaching={!isSiteAdmin(user)}
        classroomManager={
          flags.classroomManager
            ? readyForClassroomManager(user)
              ? 'ready'
              : 'notReady'
            : undefined
        }
      />
    </nav>
  )
}

/** The session user's unread-message count. A trusted server-side projection (overrideAccess with
 *  an explicit recipient filter — the recipient IS the session user, so nothing foreign leaks).
 *  Best-effort: navigation must never break on a counting hiccup, so failures render as 0. */
async function countUnread(
  payload: Awaited<ReturnType<typeof getPayload>>,
  user: User,
): Promise<number> {
  try {
    const { totalDocs } = await payload.count({
      collection: 'messages',
      where: {
        and: [{ recipient: { equals: user.id } }, { readAt: { exists: false } }],
      },
      overrideAccess: true,
    })
    return totalDocs
  } catch {
    return 0
  }
}

/** Is the forum on, is anything unread for this user, and how many of their notes are waiting?
 *  Best-effort, like the message count: a failed query shows no dot or number rather than breaking
 *  navigation. */
async function forumState(
  payload: Awaited<ReturnType<typeof getPayload>>,
  user: User,
): Promise<NavState> {
  // `systemFlagsForRender` never throws (a failed read is "off"); only the queries can.
  const { forumEnabled } = await systemFlagsForRender(payload)
  if (!forumEnabled) return { forumEnabled, unread: false, waitingNotes: 0 }
  const [unread, waitingNotes] = await Promise.all([
    hasUnread(payload, user.id).catch(() => false),
    countWaitingNotes(payload, user.id).catch(() => 0),
  ])
  return { forumEnabled, unread, waitingNotes }
}
