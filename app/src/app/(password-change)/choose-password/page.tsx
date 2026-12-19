import { redirect } from 'next/navigation'
import { getSessionBeforePasswordChange } from '@/lib/session'
import { InitialPasswordForm } from './InitialPasswordForm'

export default async function ChoosePasswordPage() {
  const { user } = await getSessionBeforePasswordChange()
  if (!user?.mustChangePassword) redirect('/login')
  return <InitialPasswordForm email={user.email} />
}
