import Link from 'next/link'
import { redirect } from 'next/navigation'

import { isSiteAdmin } from '@/access'
import { loadTeachingGrid, teachingGridDue } from '@/lib/editingAccessRequests'
import { getSession } from '@/lib/session'
import { safeReturnPath, signInHref } from '@/lib/signInReturn'
import { schoolPageMetadata } from '@/lib/schoolMetadata'
import { TEACHING_PATH } from '@/lib/teachingGrid'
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
  const next = safeReturnPath(params.next) ?? '/'
  if (params.first === '1' && !teachingGridDue(user)) redirect(next)
  // A Site Administrator can already edit everything, so there is nothing to ask for (#856).
  if (isSiteAdmin(user)) {
    return (
      <section className="teaching-page">
        <h1>What do you teach?</h1>
        <p>As Site Administrator you can already edit everything.</p>
        <Link className="btn btn--primary" href={next}>
          Continue
        </Link>
      </section>
    )
  }
  const grid = await loadTeachingGrid(payload, user)

  return (
    <section className="teaching-page">
      <h1>What do you teach?</h1>
      <p>
        Tick your subjects and grades to ask for editing access. You can use the lesson plans while
        you wait.
      </p>
      <TeachingForm {...grid} next={params.first === '1' ? next : null} />
    </section>
  )
}
