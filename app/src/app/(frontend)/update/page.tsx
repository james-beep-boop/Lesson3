import { PRODUCT_NAME, UPDATE_GUIDE_SECTION } from '@/lib/productName'
import { notFound, redirect } from 'next/navigation'

import { isSiteAdmin } from '@/access'
import { TechnicianGuideLink } from '@/components/Guide/TechnicianGuideLink'
import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import { getSession } from '@/lib/session'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { updateBrowserEnabled } from '@/lib/updateJobs'

import { UpdateLesson3 } from './UpdateLesson3'
import styles from './update.module.css'

// The heading says "Update" and the product name; the layout already adds the product name to the
// tab.
export const metadata = { title: 'Update' }

export default async function UpdateLesson3Page() {
  if (!updateBrowserEnabled()) notFound()
  const { payload, user } = await getSession()
  if (!user) redirect('/login?next=%2Fupdate')
  if (!isSiteAdmin(user)) notFound()
  const { onlineSchool } = await systemFlagsForRender(payload)

  return (
    <article className={`guide ${styles.page}`}>
      <PageHeader
        title={`Update ${PRODUCT_NAME}`}
        actions={<PageBackLink href="/manage?open=system.update" label="Back to Manage" />}
      />
      <p>
        The steps, and what to do if an update goes wrong, are in the{' '}
        <TechnicianGuideLink section={UPDATE_GUIDE_SECTION} />.
      </p>
      <UpdateLesson3 online={onlineSchool} />
    </article>
  )
}
