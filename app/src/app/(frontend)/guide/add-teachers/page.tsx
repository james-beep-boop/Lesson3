import { notFound, redirect } from 'next/navigation'

import { adminAudience } from '@/components/Guide/availability'
import StepGuideArticle from '@/components/Guide/steps/StepGuideArticle'
import { addTeachers } from '@/components/Guide/steps/addTeachers'
import { getSession } from '@/lib/session'

export const metadata = { title: addTeachers.title }

/** Only a Site administrator can add people or approve new accounts. */
export default async function AddTeachersGuidePage() {
  const { user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Fadd-teachers')
  if (adminAudience(user) !== 'site') notFound()
  return <StepGuideArticle guide={addTeachers} canEdit />
}
