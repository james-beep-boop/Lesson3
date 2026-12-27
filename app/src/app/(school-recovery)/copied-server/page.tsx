import { PRODUCT_NAME } from '@/lib/productName'
import { sql } from '@payloadcms/db-postgres'
import { redirect } from 'next/navigation'

import { isSiteAdmin } from '@/access'
import BrandIcon from '@/components/Brand/BrandIcon'
import { COPIED_SERVER_PATH, readCopiedSchool } from '@/lib/copiedServer'
import { formatDay } from '@/lib/formatDate'
import { getSessionBeforePasswordChange } from '@/lib/session'
import { poolDb, rowsOf } from '@/lib/txDb'
import { CopiedServerActions } from './CopiedServerActions'
import styles from './copiedServer.module.css'

export default async function CopiedServerPage() {
  const { payload, user } = await getSessionBeforePasswordChange()
  const db = poolDb(payload)
  const school = await readCopiedSchool(db, payload.secret)
  if (!school) redirect('/login')
  const [counts] = rowsOf(
    await db.execute(sql`
      SELECT (SELECT name FROM users WHERE id = ${school.setupBy}) AS setup_name,
        (SELECT count(*) FROM users) AS teachers,
        ((SELECT count(*) FROM lesson_bundle_versions) +
          (SELECT count(*) FROM deck_versions)) AS versions,
        (SELECT count(*) FROM discussion_topics) AS discussions
    `),
  )
  if (!counts) throw new Error('Could not read the copied school summary')
  const { setupAt } = school
  const setupDate =
    typeof setupAt === 'string' || setupAt instanceof Date ? formatDay(setupAt) : null

  return (
    <>
      <header className="app-header suite-header login-brandbar">
        <span className="brand">
          <BrandIcon />
          {PRODUCT_NAME}
        </span>
      </header>
      <main className={styles.page}>
        <h1 className="title-accent">This server was set up before</h1>
        <p>
          This server has records for a school that was set up on different hardware. Which school
          is this server for?
        </p>
        <section className={styles.summary} aria-label="School recorded on this server">
          <p>
            Set up as <strong>{school.schoolName ?? 'School name unavailable'}</strong>
          </p>
          <p>
            Set up on {setupDate ?? 'an unknown date'} by{' '}
            {String(counts.setup_name ?? 'an unknown person')}
          </p>
          <p>
            Holds {String(counts.teachers)} teachers · {String(counts.versions)} saved versions ·{' '}
            {String(counts.discussions)} discussions
          </p>
        </section>
        <CopiedServerActions
          path={COPIED_SERVER_PATH}
          schoolName={school.schoolName ?? 'the same school'}
          hasSchoolCode={Boolean(school.schoolCode)}
          decision={school.decision}
          session={isSiteAdmin(user) ? 'siteAdmin' : user ? 'teacher' : 'signedOut'}
        />
      </main>
    </>
  )
}
