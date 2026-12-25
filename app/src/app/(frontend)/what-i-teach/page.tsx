import Link from 'next/link'
import { redirect } from 'next/navigation'

import PageHeader from '@/components/PageHeader'
import { isSiteAdmin } from '@/access'
import { loadTeachingGrid, teachingGridDue } from '@/lib/editingAccessRequests'
import { distinctIds, relId } from '@/lib/relId'
import { getSession } from '@/lib/session'
import { safeReturnPath, signInHref } from '@/lib/signInReturn'
import { schoolPageMetadata } from '@/lib/schoolMetadata'
import { TEACHING_PATH } from '@/lib/teachingGrid'
import { CLASSROOM_MANAGER_HOP } from '@/lib/classroomManager'
import { TeachingForm } from './TeachingForm'

export const generateMetadata = () => schoolPageMetadata('What do you teach?')

export default async function TeachingPage({
  searchParams,
}: {
  searchParams: Promise<{ first?: string; next?: string | string[] }>
}) {
  const { user, payload } = await getSession()
  if (!user) redirect(signInHref(TEACHING_PATH))
  const params = await searchParams
  // `/login?then=classroom` is the one sign-in-page address allowed here: a first sign-in that asked
  // for Classroom Navigator goes on there after this grid (issue 1088). It is a fixed word, never
  // an address from the link, so it cannot send anyone off the site.
  const next =
    params.next === CLASSROOM_MANAGER_HOP
      ? CLASSROOM_MANAGER_HOP
      : (safeReturnPath(params.next) ?? '/')
  if (params.first === '1' && !teachingGridDue(user)) redirect(next)
  // A Site Administrator can already edit everything, so there is nothing to ask for (#856).
  if (isSiteAdmin(user)) {
    return (
      <section>
        <PageHeader title="What do you teach?" />
        <p>As Site Administrator you can already edit everything.</p>
        <Link className="btn btn--primary" href={next}>
          Continue
        </Link>
      </section>
    )
  }
  const grid = await loadTeachingGrid(payload)

  return (
    <TeachingForm
      {...grid}
      userId={user.id}
      teaches={distinctIds((user.teaches ?? []).map(relId))}
      next={next}
    />
  )
}
