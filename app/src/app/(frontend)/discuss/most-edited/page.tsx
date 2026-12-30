import React from 'react'
import Link from 'next/link'

import { isSiteAdmin } from '@/access'
import CountedDownload from '@/components/Discussions/CountedDownload'
import {
  CountedTable,
  Filters,
  OrderTabs,
  readFilterChoices,
  subjectAndGrade,
  withListedGrade,
} from '@/components/Discussions/CountedList'
import DiscussTabs from '@/components/Discussions/DiscussTabs'
import Pager from '@/components/Discussions/Pager'
import PageHeader from '@/components/PageHeader'
import SchoolName from '@/components/SchoolName'
import { COUNTED_PERIODS, viewHref, type SearchParams } from '@/lib/countedLists'
import { POST_TAGS } from '@/lib/discussionText'
import { formatDay } from '@/lib/formatDate'
import { plural } from '@/lib/plural'
import {
  EDITED_ORDERS,
  EDITED_PLAN_PARTS,
  EDITED_SLIDES,
  editedView,
  MOST_EDITED_PATH,
  readMostEdited,
  type EditedSection,
  type EditedView,
} from '@/lib/mostEdited'
import { requireUser } from '@/lib/session'
import { schoolNameForRender, systemFlagsForRender } from '@/lib/systemFlags'

export const metadata = { title: 'Most edited' }

/**
 * Most edited (issues 1295 and 1296): what teachers changed most when they saved a new version, for everyone
 * signed in. It counts edits, not posts, so it stays while Discussions are switched off.
 */
export default async function MostEditedPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const { payload, user } = await requireUser()
  const { forumEnabled } = await systemFlagsForRender(payload)
  const choices = await readFilterChoices(payload, user)
  const view = withListedGrade(editedView(await searchParams), choices.grades)
  const [slides, plans] = await Promise.all(
    [EDITED_SLIDES, EDITED_PLAN_PARTS].map((section) =>
      readMostEdited(payload, user, section, view),
    ),
  )

  return (
    <article className="disc">
      <PageHeader
        title="Discussions"
        actions={
          forumEnabled && (
            <Link href="/discuss/new" className="btn btn--primary">
              Start a discussion
            </Link>
          )
        }
      />
      <SchoolName name={await schoolNameForRender(payload)} />
      <DiscussTabs current="most-edited" forumEnabled={forumEnabled} />
      <Filters
        path={MOST_EDITED_PATH}
        by={view.by}
        filters={[
          ...subjectAndGrade(view, choices),
          { name: 'period', label: 'Period', value: view.period, options: COUNTED_PERIODS },
          { name: 'tag', label: 'Reason', value: view.tag, any: 'All edits', options: POST_TAGS },
        ]}
      />
      <OrderTabs
        orders={EDITED_ORDERS}
        current={view.by}
        href={(by) => viewHref(MOST_EDITED_PATH, { ...view, by, page: 1, plansPage: 1 })}
      />
      <p className="muted">
        What teachers changed most when they saved a new version.{' '}
        {view.by === 'teachers'
          ? 'The items that the most different teachers changed come first.'
          : 'The items changed in the most saved versions come first.'}{' '}
        Edits from {slides?.periodName}.
      </p>
      <Section section={EDITED_SLIDES} list={slides} view={view} />
      <Section section={EDITED_PLAN_PARTS} list={plans} view={view} />
      {isSiteAdmin(user) && (
        <CountedDownload
          url={viewHref('/api/discussion-topics/most-edited.csv', view)}
          name="most-edited"
          label="Download as CSV"
        />
      )}
    </article>
  )
}

/** One kind of document's most edited parts: its heading, table and pages. */
function Section({
  section,
  list,
  view,
}: {
  section: EditedSection
  list: Awaited<ReturnType<typeof readMostEdited>>
  view: EditedView
}) {
  const { heading, column, noun, explains } = section
  const headingId = `disc-edited-${heading.toLowerCase().replaceAll(' ', '-')}`
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="disc-section-title">
        {heading}
      </h2>
      {!list || list.rows.length === 0 ? (
        <p className="muted disc-empty">No edits match. Try a longer period or fewer filters.</p>
      ) : (
        <>
          <CountedTable
            columns={[
              column,
              'Different teachers',
              'Edits',
              ...POST_TAGS.map(({ label }) => label),
              'Newest edit',
            ]}
            rows={list.rows.map((row) => ({
              key: Object.values(row.item).join(':'),
              cells: [
                row.href ? (
                  <Link key="item" href={row.href}>
                    {row.label}
                  </Link>
                ) : (
                  row.label
                ),
                row.teachers,
                row.edits,
                ...POST_TAGS.map(({ value }) => row.tags[value]),
                formatDay(row.newestAt),
              ],
            }))}
          />
          <p className="muted">
            Showing {list.rows.length} of {plural(list.total, noun)}. {explains}
          </p>
          <Pager
            page={list.page}
            totalPages={list.totalPages}
            // Back at this section, not at the top of the page.
            href={(page) =>
              `${viewHref(MOST_EDITED_PATH, { ...view, [section.page]: page })}#${headingId}`
            }
            label={`${heading} pages`}
          />
        </>
      )}
    </section>
  )
}
