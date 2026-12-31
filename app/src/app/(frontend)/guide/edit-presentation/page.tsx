import { redirect } from 'next/navigation'

import { editPresentation } from '@/components/Guide/steps/editPresentation'
import StepGuideArticle from '@/components/Guide/steps/StepGuideArticle'
import { canEditSomewhere } from '@/lib/editingTour'
import { getSession } from '@/lib/session'

export const metadata = { title: editPresentation.title }

/** For every signed-in staff user: a teacher without editing access reads how to ask for it. */
export default async function EditPresentationGuidePage() {
  const { user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Fedit-presentation')
  return <StepGuideArticle guide={editPresentation} canEdit={canEditSomewhere(user)} />
}
