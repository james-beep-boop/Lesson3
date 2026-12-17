import Link from 'next/link'
import { ReviewSetupItemsButton } from './ReviewSetupItemsButton'
import styles from './manageTitle.module.css'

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
  return (
    <div className={styles.row}>
      <h1 className="lp-admin-dash__title">Manage</h1>
      {siteAdmin && !setupFinished && (
        <Link className="btn lp-btn" href="/setup">
          Set up school
        </Link>
      )}
      {siteAdmin && panelHidden && !checklistFinished && <ReviewSetupItemsButton />}
    </div>
  )
}
