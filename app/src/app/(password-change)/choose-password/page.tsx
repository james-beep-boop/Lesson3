import { redirect } from 'next/navigation'
import { wantsClassroomManager } from '@/lib/classroomManager'
import { getSessionBeforePasswordChange } from '@/lib/session'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { InitialPasswordForm } from './InitialPasswordForm'

export default async function ChoosePasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ then?: string | string[] }>
}) {
  const { payload, user } = await getSessionBeforePasswordChange()
  if (!user?.mustChangePassword) redirect('/login')
  const { classroomManager } = await systemFlagsForRender(payload)
  return (
    <InitialPasswordForm
      email={user.email}
      classroomEnabled={classroomManager}
      classroomRequested={wantsClassroomManager((await searchParams).then)}
    />
  )
}
