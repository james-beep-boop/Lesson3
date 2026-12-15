import { notFound, redirect } from 'next/navigation'

import { isSiteAdmin } from '@/access'
import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import { PRODUCT_NAME } from '@/lib/productName'
import { getSession } from '@/lib/session'

import { TECHNICIAN_GUIDE_HTML } from './content.generated'

export const metadata = { title: `Technician guide — ${PRODUCT_NAME}` }

/**
 * The technician part of the operations manual (docs/OPS.md Part 1), for Site administrators only
 * (issue 867). The HTML is generated from our own manual with raw HTML escaped (`render.ts`).
 */
export default async function TechnicianGuidePage() {
  const { user } = await getSession()
  if (!user) redirect('/login?next=%2Fguide%2Ftechnician')
  if (!isSiteAdmin(user)) notFound()

  return (
    <article className="guide">
      <PageHeader
        title="Technician guide"
        kicker={<p className="guide-kicker">Operations manual, Part 1</p>}
        actions={<PageBackLink href="/guide" label="Back to the Guide" />}
      />
      <div className="guide-manual" dangerouslySetInnerHTML={{ __html: TECHNICIAN_GUIDE_HTML }} />
    </article>
  )
}
