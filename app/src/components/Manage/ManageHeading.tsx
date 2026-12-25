import Link from 'next/link'

import PageHeader from '@/components/PageHeader'

import { ReviewSetupItemsButton } from './ReviewSetupItemsButton'

export function ManageHeading({
  siteAdmin,
  setupFinished,
  panelHidden,
  checklistFinished,
}: {
  siteAdmin: boolean
  setupFinished: boolean
  panelHidden: boolean
  checklistFinished: boolean
}) {
  const setUp = siteAdmin && !setupFinished
  const review = siteAdmin && panelHidden && !checklistFinished
  return (
    <PageHeader
      title="Manage"
      actions={
        (setUp || review) && (
          <>
            {setUp && (
              <Link className="btn" href="/setup">
                Set up school
              </Link>
            )}
            {review && <ReviewSetupItemsButton />}
          </>
        )
      }
    />
  )
}
