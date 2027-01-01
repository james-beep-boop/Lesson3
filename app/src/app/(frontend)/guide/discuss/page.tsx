import { redirect } from 'next/navigation'

import StepGuideArticle from '@/components/Guide/steps/StepGuideArticle'
import { discuss, discussGuideForForumState } from '@/components/Guide/steps/discuss'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { getSession } from '@/lib/session'

export const metadata = { title: discuss.title }

/** Messages and Most edited stay available when the forum is switched off. */
export default async function DiscussGuidePage() {
  const { payload, user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Fdiscuss')
  const { forumEnabled } = await systemFlagsForRender(payload)
  return <StepGuideArticle guide={discussGuideForForumState(forumEnabled)} canEdit />
}
