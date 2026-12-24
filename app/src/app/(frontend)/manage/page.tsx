import { redirect } from 'next/navigation'
import { createLocalReq } from 'payload'

import { canUseAdminPanel } from '@/access'
import AdminDashboard from '@/components/AdminDashboard'
import ClearAtSessionEnd from '@/components/Manage/ClearAtSessionEnd'
import { getSession } from '@/lib/session'
import { sessionExpiry } from '@/lib/sessionExpiry'
import { signInHref } from '@/lib/signInReturn'

export const metadata = { title: 'Manage' }

/** Manage. `/admin` (Payload's own home) redirects here with its query (`next.config.ts`). */
export default async function ManagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const { payload, user } = await getSession()
  if (!user) {
    const query = new URLSearchParams(
      Object.entries(params).flatMap(([key, value]) =>
        [value ?? []].flat().map((item) => [key, item]),
      ),
    )
    redirect(signInHref(query.size ? `/manage?${query}` : '/manage'))
  }
  if (!canUseAdminPanel(user)) redirect('/')
  return (
    <ClearAtSessionEnd
      userId={user.id}
      expiresAt={sessionExpiry(user)}
      serverNow={new Date().getTime()}
    >
      <AdminDashboard req={await createLocalReq({ user }, payload)} searchParams={params} />
    </ClearAtSessionEnd>
  )
}
