import { getPayload } from 'payload'
import config from '@payload-config'
import { PRODUCT_NAME } from '@/lib/productName'
import { schoolPageMetadata } from '@/lib/schoolMetadata'
import { usesEmailedConfirmation } from '@/lib/accountConfirmation'
import React from 'react'
import Link from 'next/link'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'

import { teachingGridDue } from '@/lib/editingAccessRequests'
import { TEACHING_PATH } from '@/lib/teachingGrid'
import { getSession } from '@/lib/session'
import { signInReturnPath } from '@/lib/signInReturn'
import { hasRegisteredUsers } from '@/lib/firstUserBootstrap'
import {
  CLASSROOM_MANAGER_HOP,
  classroomManagerUrlFor,
  readyForClassroomManager,
  wantsClassroomManager,
} from '@/lib/classroomManager'
import { isPublicLibraryEnabled } from '@/lib/publicLibrary'
import { SchoolSetupForm } from './SchoolSetupForm'
import { AuthPanel } from './AuthPanel'
import SchoolName from '@/components/SchoolName'
import { systemFlagsForRender, systemSettingsForRender } from '@/lib/systemFlags'
import AppVersion from '@/components/AppVersion'
import OutsideSiteLink from '@/components/OutsideSiteLink'

/**
 * The browser tab names the tab on show. `/signup` redirects here with `?tab=create` (issue 672), so
 * the Create an account tab keeps its own name. Before anyone has registered, the same address shows
 * the first-run setup form instead, so that keeps the sign-in title.
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>
}) {
  if ((await searchParams).tab === 'create') {
    const payload = await getPayload({ config })
    if (await hasRegisteredUsers(payload)) {
      return { title: { absolute: `Create an account — ${PRODUCT_NAME}` } }
    }
  }
  return schoolPageMetadata(`Sign in — ${PRODUCT_NAME}`)
}

/**
 * The intro column: who the page belongs to and what the product is for. With a school name the name
 * is the page's h1, as it has been since the school-name work (SPEC §11); without one the
 * headline is. `children` is the forum invitation, which only the sign-in branch passes.
 */
function LoginIntro({
  schoolName,
  children,
}: {
  schoolName: string | null
  children?: React.ReactNode
}) {
  // The school name, when set, is the page's h1; otherwise the headline is.
  const Headline = schoolName ? 'p' : 'h1'
  return (
    <div className="login-intro">
      {schoolName ? (
        <SchoolName name={schoolName} heading />
      ) : (
        <p className="login-kicker">For your classroom</p>
      )}
      <Headline className="login-headline title-accent">
        Great lessons.
        <br />
        Ready to teach.
      </Headline>
      <p className="login-lead">
        Find, adapt, and download lesson plans and presentations for your classroom.
      </p>
      {children}
    </div>
  )
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string | string[]
    redirect?: string | string[]
    tab?: string | string[]
    then?: string | string[]
  }>
}) {
  const params = await searchParams
  const next = signInReturnPath(params)
  // `?tab=create` is where `/signup` lands (issue 672); anything else opens on Sign in.
  const initialTab = params.tab === 'create' ? 'create' : 'signin'
  // `?then=classroom` (issue 1088, docs/CLASSROOM-MANAGER-API.md §4.2): Classroom Navigator's Sign
  // in link, and where this form goes after a sign-in with "Go to Classroom Navigator" ticked.
  const toClassroom = wantsClassroomManager(params.then)
  // `getSession` has already sent an account that must choose a password to that page.
  const { payload, user } = await getSession()
  if (user) {
    // ⚑ THE ONLY PLACE LESSON3 SENDS ANYONE TO CLASSROOM NAVIGATOR: `/cbe/` on the scheme and host
    // name of this request, without Lesson3's port (§3). Nothing from the query becomes part of
    // the address, so this is no open redirect. With the setting off, or before the account is set
    // up, the word is ignored and the person lands on Lesson3 as usual.
    const classroom =
      toClassroom &&
      readyForClassroomManager(user) &&
      (await systemFlagsForRender(payload)).classroomManager
        ? classroomManagerUrlFor(await headers(), payload.config.serverURL)
        : null
    // The first-sign-in teaching grid still comes first (SPEC §8). Afterwards the grid goes back
    // through this page, which then sends the person on to Classroom Navigator.
    if (teachingGridDue(user)) {
      const afterGrid = classroom ? CLASSROOM_MANAGER_HOP : next === TEACHING_PATH ? '/' : next
      redirect(`${TEACHING_PATH}?first=1&next=${encodeURIComponent(afterGrid)}`)
    }
    if (classroom) redirect(classroom)
    redirect(next)
  }
  // One settings read carries both the school name and the forum flag (lib/systemFlags.ts); no
  // signed-out request has to be built for the flag, and nothing else from the row reaches the page.
  const [{ schoolName, flags }, initialized] = await Promise.all([
    systemSettingsForRender(payload),
    hasRegisteredUsers(payload),
  ])
  const emailEnabled = usesEmailedConfirmation(flags.emailConfirmation)
  return (
    <div className="login-page">
      {/*
        The signed-out brand strip lives HERE, not in the root layout: the layout's header is
        conditional on the session and auth transitions are full-document navigations (see the ⚑ in
        layout.tsx), so a signed-out header in the layout would change the shape it caches.
      */}
      <header className="app-header login-brandbar">
        <span className="brand">{PRODUCT_NAME}</span>
        <span className="login-brandbar__credit">
          {/* Plain text on an Offline school (issue 897). */}
          <OutsideSiteLink href="https://areseducation.org" online={flags.onlineSchool}>
            ARES Education
          </OutsideSiteLink>
          {' & '}
          <OutsideSiteLink href="https://www.seavuria.org" online={flags.onlineSchool}>
            Seavuria
          </OutsideSiteLink>
        </span>
      </header>
      {/*
        ⚑ ONE BRANCH, NOT A GUARD PER ELEMENT. "The setup screen shows the setup form and nothing
        else" is structural here; written as a chain of `initialized &&` prefixes it was a convention
        someone had to remember, and the next element added below would have leaked onto the
        first-run screen silently.
      */}
      {initialized ? (
        <div className="login-layout">
          <LoginIntro schoolName={schoolName}>
            {/* Only when the forum is on: an invitation to something switched off is a dead end. */}
            {flags.forumEnabled && (
              <p className="login-note-together">
                <strong>Better together.</strong>
                Discuss your lesson plans with other teachers. Share ideas, ask questions, and learn
                from one another in the discussion forum.
              </p>
            )}
          </LoginIntro>
          {/* The tabs name the box and its panel (AuthPanel), so it has no heading of its own. */}
          <section className="login-panel">
            <AuthPanel
              initialTab={initialTab}
              emailEnabled={emailEnabled}
              next={next}
              // Only while "Classroom Navigator is installed on this server" is on (§4.1).
              classroomTick={flags.classroomManager ? { requested: toClassroom } : null}
            />
            {/*
              Public discovery, when this deployment opts in. Deliberately SECONDARY and below the
              sign-in form: `/login` stays the restrained front door for the offline school
              installations too, and this must not grow into a marketing panel above the form.
              An offline/disabled deployment renders nothing here — and `/explore` 404s regardless,
              because the absent link is presentation, not the boundary (lib/publicLibrary.ts).
            */}
            {isPublicLibraryEnabled() && (
              <p className="login-explore">
                <Link href="/explore">Explore free lesson plans</Link>
              </p>
            )}
          </section>
        </div>
      ) : (
        <SchoolSetupForm />
      )}
      <footer className="login-footer">
        <AppVersion />
      </footer>
    </div>
  )
}
