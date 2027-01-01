import { notFound, redirect } from 'next/navigation'

import { manageColleaguesAudience } from '@/components/Guide/availability'
import StepGuideArticle from '@/components/Guide/steps/StepGuideArticle'
import { manageColleagues } from '@/components/Guide/steps/manageColleagues'
import { getSession } from '@/lib/session'

export const metadata = { title: manageColleagues.title }

export default async function ManageColleaguesGuidePage() {
  const { user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Fmanage-colleagues')
  const audience = manageColleaguesAudience(user)
  if (!audience) notFound()

  const steps = manageColleagues.steps.filter((step) => step.who?.includes(audience))
  return <StepGuideArticle guide={{ ...manageColleagues, steps }} canEdit />
}
