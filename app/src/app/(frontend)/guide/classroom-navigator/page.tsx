import { notFound, redirect } from 'next/navigation'

import StepGuideArticle from '@/components/Guide/steps/StepGuideArticle'
import { classroomNavigator } from '@/components/Guide/steps/classroomNavigator'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { getSession } from '@/lib/session'

export const metadata = { title: classroomNavigator.title }

/** Only where the school has Classroom Navigator switched on. */
export default async function ClassroomNavigatorGuidePage() {
  const { payload, user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Fclassroom-navigator')
  const { classroomManager } = await systemFlagsForRender(payload)
  if (!classroomManager) notFound()
  return <StepGuideArticle guide={classroomNavigator} canEdit />
}
