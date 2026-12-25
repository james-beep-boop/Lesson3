import { getPayload } from 'payload'
import config from '@payload-config'
import { CLASSROOM_APP_NAME, PRODUCT_NAME, SUITE_NAME } from '@/lib/productName'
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
import AuthPageFrame from '@/components/AuthPageFrame'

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
      return { title: { absolute: `Create an account — ${SUITE_NAME}` } }
    }
  }
  return { title: { absolute: `Sign in — ${SUITE_NAME}` } }
}

function LoginIntro({
  schoolName,
  classroomEnabled,
}: {
  schoolName: string | null
  classroomEnabled: boolean
}) {
  const Headline = schoolName ? 'p' : 'h1'
  return (
    <div className="login-intro">
      <Headline className="login-headline title-accent">
        Great lessons.
        <br />
        Ready to teach.
      </Headline>
      {classroomEnabled && (
        <div className="login-app">
          <h2>{CLASSROOM_APP_NAME}</h2>
          <p>Teach your classes, check what learners understand, and track their progress.</p>
        </div>
      )}
      <div className="login-app">
        <h2>{PRODUCT_NAME}</h2>
        <p>Find lesson plans and presentations, improve them, and share your changes.</p>
      </div>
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
  // in link, and where the form goes after a sign-in directed there.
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
  // One settings read carries the school name and the feature flags (lib/systemFlags.ts); no
  // signed-out request has to be built for the flags, and nothing else from the row reaches the page.
  const [{ schoolName, flags }, initialized] = await Promise.all([
    systemSettingsForRender(payload),
    hasRegisteredUsers(payload),
  ])
  const emailEnabled = usesEmailedConfirmation(flags.emailConfirmation)
  return (
    <AuthPageFrame online={flags.onlineSchool}>
      {/*
        ⚑ ONE BRANCH, NOT A GUARD PER ELEMENT. "The setup screen shows the setup form and nothing
        else" is structural here; written as a chain of `initialized &&` prefixes it was a convention
        someone had to remember, and the next element added below would have leaked onto the
        first-run screen silently.
      */}
      {initialized ? (
        <div className="login-layout">
          <div className="login-identity">
            {schoolName ? (
              <SchoolName name={schoolName} heading />
            ) : (
              <p className="login-kicker">For your classroom</p>
            )}
          </div>
          {/* The tabs name the box and its panel (AuthPanel), so it has no heading of its own. */}
          <section className="login-panel">
            <AuthPanel
              initialTab={initialTab}
              emailEnabled={emailEnabled}
              next={next}
              // Only while "Classroom Navigator is installed on this server" is on (§4.1).
              classroomEnabled={flags.classroomManager}
              classroomRequested={toClassroom}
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
          <LoginIntro schoolName={schoolName} classroomEnabled={flags.classroomManager} />
        </div>
      ) : (
        <SchoolSetupForm />
      )}
    </AuthPageFrame>
  )
}
