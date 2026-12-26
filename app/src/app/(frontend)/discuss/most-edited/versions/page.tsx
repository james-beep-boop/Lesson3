import React from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { CountedTable } from '@/components/Discussions/CountedList'
import PageHeader from '@/components/PageHeader'
import SchoolName from '@/components/SchoolName'
import type { SearchParams } from '@/lib/countedLists'
import { postTagLabels } from '@/lib/discussionText'
import { editVersionHref } from '@/lib/editVersionHref'
import { formatDay } from '@/lib/formatDate'
import { editedItem, editedView, MOST_EDITED_PATH, readMostEdited } from '@/lib/mostEdited'
import { requireUser } from '@/lib/session'
import { schoolNameForRender } from '@/lib/systemFlags'
import { userDisplayName } from '@/lib/widgetUser'

const titleOf = (noun: string) => `Versions that changed this ${noun}`

interface Props {
  searchParams: Promise<SearchParams>
}

export async function generateMetadata({ searchParams }: Props) {
  return { title: titleOf(editedItem(await searchParams)?.section.noun ?? 'part') }
}

/**
 * The versions behind one Most edited row (issue 1295), with each one's reason and note. Read as the
 * reader: a teacher who can see only the Official version does not find this page.
 */
export default async function EditedVersionsPage({ searchParams }: Props) {
  const { payload, user } = await requireUser()
  const about = editedItem(await searchParams)
  if (!about) notFound()
  const { section, item } = about
  const view = editedView({ period: 'all' })
  const row = (await readMostEdited(payload, user, section, view, { item }))?.rows[0]
  if (!row?.href) notFound()
  const { label: document, versions: collection } = section.series
  const { docs } = await payload.find({
    collection,
    where: { id: { in: row.versions } },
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
      <PageHeader title={titleOf(section.noun)} />
      <SchoolName name={await schoolNameForRender(payload)} />
      <p>
        <Link href={MOST_EDITED_PATH}>Back to Most edited</Link>
      </p>
      <h2 className="disc-section-title">{row.label}</h2>
      <p className="muted">
        Every saved version that changed this {section.noun}, newest first. Only people who can edit
        this {document} see this page.
      </p>
      <CountedTable
        columns={['Version', 'Saved by', 'Saved on', 'Why', 'Note']}
        rows={docs.map((version) => ({
          key: String(version.id),
          cells: [
            <Link
              key="version"
              href={editVersionHref({
                collection,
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
