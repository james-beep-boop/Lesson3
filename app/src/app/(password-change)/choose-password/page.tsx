import { redirect } from 'next/navigation'
import { getSessionBeforePasswordChange } from '@/lib/session'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { InitialPasswordForm } from './InitialPasswordForm'

export default async function ChoosePasswordPage() {
  const { payload, user } = await getSessionBeforePasswordChange()
  if (!user?.mustChangePassword) redirect('/login')
  // Greyed out while "Classroom Navigator is installed on this server" is on (issue 1088): this
  // account has not finished setting up, so it cannot go on to Classroom Navigator yet.
  const { classroomManager } = await systemFlagsForRender(payload)
  return <InitialPasswordForm email={user.email} classroomTick={classroomManager} />
}
