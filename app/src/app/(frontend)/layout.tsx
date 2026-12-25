import { pageTitle } from '@/lib/productName'
import { schoolPageMetadata } from '@/lib/schoolMetadata'
import { robotsMetadata } from '@/lib/searchEngineIndexing'
import React from 'react'
import Link from 'next/link'

import { teachingGridDue } from '@/lib/editingAccessRequests'
import { getSession } from '@/lib/session'
import { AppNav } from '@/components/AppNav'
import AppMain from '@/components/AppMain'
import Wordmark from '@/components/Brand/Wordmark'
import { DeletedItemsRetention } from '@/components/Manage/DeletedItemsRetention'
import SiteShellBoundary from '@/components/SiteShellBoundary'
import WelcomeDialog, { type ToursSeen } from '@/components/WelcomeDialog'
import {
  canUseAdminPanel,
  isSiteAdmin,
  isSubjectAdminForAny,
  userTypeLabel,
  type UserTypeLabel,
} from '@/access'
import { readAdminWelcome } from '@/lib/adminWelcome'
import {
  editingTourScopeIds,
  loadEditingTourGrantsOrNone,
  type EditingTourGrant,
} from '@/lib/editingTour'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { deletedItemsRetentionDays } from '@/lib/deletedItemsRetention'
import { SITE_ICONS } from '@/app/siteIcons'

import '../app-frontend.scss'
import '../app-ares-upload.scss'
import '../app-teaching-grid.scss'
import '../app-manage.scss'

export const generateMetadata = async () => ({
  // One rule for every page's tab. Pages with no title of their own show the default.
  title: {
    template: pageTitle('%s'),
    default: (await schoolPageMetadata()).title.absolute,
  },
  description: 'Find, edit and print lesson plans.',
  icons: SITE_ICONS,
  ...robotsMetadata(),
})

// Explicit mobile viewport (was relying on Next's implicit default). The App is reading-first on a
// phone — declare it so the responsive rules in styles.css engage on real devices, not just the
// desktop-emulated viewport. `viewport` is the Next 15/16 way (separate from `metadata`).
export const viewport = {
  width: 'device-width',
  initialScale: 1,
}

// The App is authenticated and per-request (Payload auth + live data) — never statically
// prerendered. Set at the route-group root so it applies to every page below. Without this,
// `next build` tries to prerender and hits the DB at build time (no DB → build fails).
export const dynamic = 'force-dynamic'

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {/* A failure in the shell (the header above all) shows a friendly error page, not a blank
            one. It must sit outside the work it guards, hence the split (issue 631). */}
        <SiteShellBoundary>
          <SiteShell>{children}</SiteShell>
        </SiteShellBoundary>
      </body>
    </html>
  )
}

async function SiteShell({ children }: { children: React.ReactNode }) {
  // The session gate also sends accounts that need a new password to Choose your password.
  const { payload, user } = await getSession()
  const administrator = isSiteAdmin(user) || isSubjectAdminForAny(user)
  let welcome = null
  if (user && administrator) {
    try {
      welcome = await readAdminWelcome(payload, user)
    } catch (error) {
      // Losing a welcome reminder must not take down the page.
      console.error('Could not read administrator welcome state', error)
    }
  }
  // Every signed-in user gets the teacher tour first (issue 642). The editing-access tour names no
  // subject-grades for an administrator (`editingTourScopeIds`), who gets their checklist after the tour.
  let tour: {
    forumEnabled: boolean
    classroomManager: boolean
    showManage: boolean
    typeLabel: UserTypeLabel
    editingGrants: EditingTourGrant[]

    toursSeen: ToursSeen
  } | null = null
  if (user && !teachingGridDue(user)) {
    const [{ forumEnabled, classroomManager }, editingGrants] = await Promise.all([
      systemFlagsForRender(payload),
      // Losing the editing-access tour must not take down the page either; it shows another time.
      loadEditingTourGrantsOrNone(payload, editingTourScopeIds(user)),
    ])
    // The drawn top menu shows what the real header shows this user (`AppNav`, issue 644).
    tour = {
      forumEnabled,
      classroomManager,
      showManage: canUseAdminPanel(user),
      typeLabel: userTypeLabel(user),
      editingGrants,
      // Remembered on the account, so a finished or skipped tour counts on every device (issue 730).
      toursSeen: {
        teacher: Boolean(user.tourSeenAt),
        subjectGradeIds: (user.editingToursSeen ?? []).map((row) => row.subjectGradeId),
      },
    }
  }

  return (
    <>
      {/* Header only for signed-in users; the logged-out /login route is a clean splash that
          supplies its own branding.
          ⚑ This conditional makes the layout's SHAPE depend on auth state, and Next's client
          router caches layout segments across soft navigations — so a `router.push`/`replace`
          into the app from a logged-out route reuses the headerless shell. Auth transitions must
          therefore be full document navigations (`window.location.replace`), as in LoginForm /
          ResetPasswordForm. See DECISIONS.md 2026-08-03 before adding a third one. */}
      {user && (
        <header className="app-header suite-header">
          <Link href="/" className="brand">
            <Wordmark />
          </Link>
          {/* The ONE shared nav (Lessons · [Manage] · Guide · avatar). The admin surface renders the
             same <AppNav> via admin.components.header, so the two match exactly. */}
          <AppNav user={user} watchNavigation />
        </header>
      )}
      <DeletedItemsRetention days={deletedItemsRetentionDays}>
        <AppMain>{children}</AppMain>
      </DeletedItemsRetention>
      {user && tour && <WelcomeDialog user={user} {...tour} checklist={welcome} />}
    </>
  )
}
