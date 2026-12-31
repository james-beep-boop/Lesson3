import { redirect } from 'next/navigation'

import { editLessonPlan } from '@/components/Guide/steps/editLessonPlan'
import StepGuideArticle from '@/components/Guide/steps/StepGuideArticle'
import { canEditSomewhere } from '@/lib/editingTour'
import { getSession } from '@/lib/session'

export const metadata = { title: editLessonPlan.title }

/** For every signed-in staff user: a teacher without editing access reads how to ask for it. */
export default async function EditLessonPlanGuidePage() {
  const { user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Fedit-lesson-plan')
  return <StepGuideArticle guide={editLessonPlan} canEdit={canEditSomewhere(user)} />
}
