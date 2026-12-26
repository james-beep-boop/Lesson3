import React from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { CountedTable } from '@/components/Discussions/CountedList'
import PageHeader from '@/components/PageHeader'
import SchoolName from '@/components/SchoolName'
import type { SearchParams } from '@/lib/countedLists'
import { postTagLabels } from '@/lib/discussionText'
import { editVersionHref } from '@/lib/editVersionHref'
import { firstParam } from '@/lib/firstParam'
import { formatDay } from '@/lib/formatDate'
import { EDITED_SLIDES, editedView, MOST_EDITED_PATH, readMostEdited } from '@/lib/mostEdited'
import { relId } from '@/lib/relId'
import { requireUser } from '@/lib/session'
import { schoolNameForRender } from '@/lib/systemFlags'
import { userDisplayName } from '@/lib/widgetUser'

export const metadata = { title: 'Versions that changed this slide' }

/**
 * The versions behind one Most edited row (issue 1295), with each one's reason and note. Read as the
 * reader: a teacher who can see only the Official version does not find this page.
 */
export default async function EditedVersionsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const { payload, user } = await requireUser()
  const params = await searchParams
  const [parent, release, part] = ['presentation', 'release', 'slide'].map((name) =>
    relId(firstParam(params[name])),
  )
  if (parent == null || release == null || part == null) notFound()
  const edited = await readMostEdited(payload, user, EDITED_SLIDES, editedView({ period: 'all' }), {
    item: { parent, release, part },
  })
  const row = edited?.rows[0]
  if (!row?.href) notFound()
  const { docs } = await payload.find({
    collection: 'deck-versions',
    where: {
      deck: { equals: parent },
      releaseBase: { equals: release },
      changedSlides: { in: [part] },
    },
    sort: ['-createdAt', '-id'],
    select: { semver: true, author: true, createdAt: true, changeTags: true, changeNote: true },
    populate: { users: { name: true } },
    depth: 1, // the author's name
    pagination: false,
    overrideAccess: false,
    user,
  })

  return (
    <article className="disc">
      <PageHeader title="Versions that changed this slide" />
      <SchoolName name={await schoolNameForRender(payload)} />
      <p>
        <Link href={MOST_EDITED_PATH}>Back to Most edited</Link>
      </p>
      <h2 className="disc-section-title">{row.label}</h2>
      <p className="muted">
        Every saved version that changed this slide, newest first. Only people who can edit this
        presentation see this page.
      </p>
      <CountedTable
        columns={['Version', 'Saved by', 'Saved on', 'Why', 'Note']}
        rows={docs.map((version) => ({
          key: String(version.id),
          cells: [
            <Link
              key="version"
              href={editVersionHref({
                collection: 'deck-versions',
                versionId: version.id,
                edit: false,
              })}
            >
              v{version.semver}
            </Link>,
            version.author && typeof version.author === 'object'
              ? userDisplayName(version.author)
              : 'Deleted User',
            formatDay(version.createdAt),
            postTagLabels(version.changeTags).join(', '),
            version.changeNote,
          ],
        }))}
      />
    </article>
  )
}
