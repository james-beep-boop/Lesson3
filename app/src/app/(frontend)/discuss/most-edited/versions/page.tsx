import React from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { CountedTable } from '@/components/Discussions/CountedList'
import Pager from '@/components/Discussions/Pager'
import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import SchoolName from '@/components/SchoolName'
import type { SearchParams } from '@/lib/countedLists'
import { pageNumberParam } from '@/lib/discussionPaging'
import { postTagLabels } from '@/lib/discussionText'
import { readEditedVersions } from '@/lib/editedVersions'
import { editVersionHref } from '@/lib/editVersionHref'
import { firstParam } from '@/lib/firstParam'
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
  return { title: titleOf(editedItem(await searchParams)?.section.noun ?? 'section') }
}

/**
 * The versions behind one Most edited row (issue 1295), with each one's reason and note, a page at a
 * time. Read as the reader: a teacher who can see only the Official version does not find this page.
 */
export default async function EditedVersionsPage({ searchParams }: Props) {
  const { payload, user } = await requireUser()
  const params = await searchParams
  const about = editedItem(params)
  if (!about) notFound()
  const { section, item } = about
  const view = editedView({ period: 'all' })
  const row = (await readMostEdited(payload, user, section, view, { item }))?.rows[0]
  const href = row?.href
  if (!href) notFound()
  const { label: document, versions: collection } = section.series
  const { versions, page, totalPages, total } = await readEditedVersions(
    payload,
    user,
    section.series,
    row.versions,
    pageNumberParam(firstParam(params.page)) ?? 1,
  )

  return (
    <article className="disc">
      <PageHeader
        title={titleOf(section.noun)}
        actions={<PageBackLink href={MOST_EDITED_PATH} label="Back to Most edited" />}
      />
      <SchoolName name={await schoolNameForRender(payload)} />
      <h2 className="disc-section-title">{row.label}</h2>
      <p className="muted">
        Every saved version that changed this {section.noun}, newest first. Only people who can edit
        this {document} see this page.
      </p>
      <CountedTable
        columns={['Version', 'Saved by', 'Saved on', 'Why', 'Note']}
        rows={versions.map((version) => ({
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
            version.author ? userDisplayName(version.author) : 'Deleted User',
            formatDay(version.savedAt),
            postTagLabels(version.tags).join(', '),
            version.note,
          ],
        }))}
      />
      <p className="muted">
        Showing {versions.length} of {total} versions.
      </p>
      <Pager
        page={page}
        totalPages={totalPages}
        href={(to) => `${href}&page=${to}`}
        label="Versions pages"
      />
    </article>
  )
}
