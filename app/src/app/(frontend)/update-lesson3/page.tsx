import { PRODUCT_NAME } from '@/lib/productName'
import { notFound, redirect } from 'next/navigation'

import { isSiteAdmin } from '@/access'
import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import { getSession } from '@/lib/session'
import { updateBrowserEnabled } from '@/lib/updateJobs'

import { UpdateLesson3 } from './UpdateLesson3'
import styles from './update.module.css'

export default async function UpdateLesson3Page() {
  if (!updateBrowserEnabled()) notFound()
  const { user } = await getSession()
  if (!user) redirect('/login?next=%2Fupdate-lesson3')
  if (!isSiteAdmin(user)) notFound()

  return (
    <article className={`guide ${styles.page}`}>
      <PageHeader
        title={`Update ${PRODUCT_NAME}`}
        actions={<PageBackLink href="/admin?open=system" label="Back to Manage" />}
      />
      <UpdateLesson3 />
    </article>
  )
}
