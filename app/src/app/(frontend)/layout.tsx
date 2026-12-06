import { schoolPageMetadata } from '@/lib/schoolMetadata'
import React from 'react'
import Link from 'next/link'

import { getSession } from '@/lib/session'
import { AppNav } from '@/components/AppNav'
import WelcomeDialog from '@/components/WelcomeDialog'
import AdminWelcomeDialog from '@/components/WelcomeDialog/AdminWelcomeDialog'
import { isSiteAdmin, isSubjectAdminForAny } from '@/access'
import { readAdminWelcome } from '@/lib/adminWelcome'
import { SITE_ICONS } from '@/app/siteIcons'

import '../app-tokens.scss'
import '../app-chrome.scss'
import '../app-dialog.scss'
import './styles.css'
import '../app-ares-upload.scss'

export const generateMetadata = async () => ({
  ...(await schoolPageMetadata()),
  description: 'Find, edit and print lesson plans.',
  icons: SITE_ICONS,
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

export default async function RootLayout({ children }: { children: React.ReactNode }) {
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

  return (
    <html lang="en">
      <body>
        {/* Header only for signed-in users; the logged-out /login route is a clean splash that
            supplies its own branding.
            ⚑ This conditional makes the layout's SHAPE depend on auth state, and Next's client
            router caches layout segments across soft navigations — so a `router.push`/`replace`
            into the app from a logged-out route reuses the headerless shell. Auth transitions must
            therefore be full document navigations (`window.location.replace`), as in LoginForm /
            ResetPasswordForm. See DECISIONS.md 2026-08-03 before adding a third one. */}
        {user && (
          <header className="app-header">
            <Link href="/" className="brand">
              ARES Lesson Plans
            </Link>
            {/* The ONE shared nav (Lessons · [Manage] · Guide · avatar). The admin surface renders the
                same <AppNav> via admin.components.header, so the two match exactly. */}
            <AppNav user={user} watchNavigation />
          </header>
        )}
        <main className="app-main">{children}</main>
        {user && !administrator && <WelcomeDialog user={user} />}
        {user && welcome && <AdminWelcomeDialog name={user.name} welcome={welcome} />}
      </body>
    </html>
  )
}
