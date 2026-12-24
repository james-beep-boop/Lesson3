import { redirect } from 'next/navigation'
import { getSessionBeforePasswordChange } from '@/lib/session'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { InitialPasswordForm } from './InitialPasswordForm'

export default async function ChoosePasswordPage() {
  const { payload, user } = await getSessionBeforePasswordChange()
  if (!user?.mustChangePassword) redirect('/login')
  const { classroomManager } = await systemFlagsForRender(payload)
  return <InitialPasswordForm email={user.email} classroomEnabled={classroomManager} />
}
