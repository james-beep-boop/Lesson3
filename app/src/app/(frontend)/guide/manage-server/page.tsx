import { notFound, redirect } from 'next/navigation'

import { adminAudience } from '@/components/Guide/availability'
import StepGuideArticle from '@/components/Guide/steps/StepGuideArticle'
import { manageServer } from '@/components/Guide/steps/manageServer'
import { getSession } from '@/lib/session'

export const metadata = { title: manageServer.title }

export default async function ManageServerGuidePage() {
  const { user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Fmanage-server')
  const audience = adminAudience(user)
  if (!audience) notFound()

  const steps = manageServer.steps.filter((step) => step.who?.includes(audience))
  return <StepGuideArticle guide={{ ...manageServer, steps }} canEdit />
}
