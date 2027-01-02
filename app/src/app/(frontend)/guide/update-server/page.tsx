import { notFound, redirect } from 'next/navigation'

import { isSiteAdmin } from '@/access'
import StepGuideArticle from '@/components/Guide/steps/StepGuideArticle'
import { updateContentManager } from '@/components/Guide/steps/updateContentManager'
import { getSession } from '@/lib/session'
import { updateBrowserEnabled } from '@/lib/updateJobs'

export const metadata = { title: updateContentManager.title }

/** Only where the update page itself is switched on. */
export default async function UpdateContentManagerGuidePage() {
  const { user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Fupdate-server')
  if (!isSiteAdmin(user) || !updateBrowserEnabled()) notFound()
  return <StepGuideArticle guide={updateContentManager} canEdit />
}
