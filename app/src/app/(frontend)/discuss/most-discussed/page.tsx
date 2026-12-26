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
import { COUNTED_PERIODS, type SearchParams } from '@/lib/countedLists'
import { requireForum } from '@/lib/discussionPages'
import { postHref } from '@/lib/discussionPaging'
import { POST_TAGS } from '@/lib/discussionText'
import { formatDay } from '@/lib/formatDate'
import {
  DISCUSSED_LEVELS,
  DISCUSSED_ORDERS,
  DISCUSSED_STATUSES,
  discussedHref,
  discussedView,
  MOST_DISCUSSED_PATH,
  readMostDiscussed,
  topicsAboutHref,
} from '@/lib/mostDiscussed'
import { requireUser } from '@/lib/session'
import { schoolNameForRender } from '@/lib/systemFlags'

export const metadata = { title: 'Most discussed' }

/**
 * Most discussed (issue 1192): what teachers talk about most, for everyone who can read the forum.
 * While the forum is off this page is not found, for administrators too.
 */
export default async function MostDiscussedPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const { payload, user } = await requireUser()
  await requireForum(payload)
  const choices = await readFilterChoices(payload, user)
  const view = withListedGrade(discussedView(await searchParams), choices.grades)
  const result = await readMostDiscussed(payload, user, view)
  const rows = result?.rows ?? []

  const filters = [
    { name: 'level', label: 'Show', value: view.level, options: DISCUSSED_LEVELS },
    ...subjectAndGrade(view, choices),
    { name: 'period', label: 'Period', value: view.period, options: COUNTED_PERIODS },
    { name: 'tag', label: 'Tag', value: view.tag, any: 'All posts', options: POST_TAGS },
    { name: 'status', label: 'Status', value: view.status, options: DISCUSSED_STATUSES },
  ]

  return (
    <article className="disc">
      <PageHeader
        title="Discussions"
        actions={
          <Link href="/discuss/new" className="btn btn--primary">
            Start a discussion
          </Link>
        }
      />
      <SchoolName name={await schoolNameForRender(payload)} />
      <DiscussTabs current="most-discussed" forumEnabled />
      <Filters path={MOST_DISCUSSED_PATH} by={view.by} filters={filters} />
      <OrderTabs
        orders={DISCUSSED_ORDERS}
        current={view.by}
        href={(by) => discussedHref({ ...view, by, page: 1 })}
      />
      <p className="muted">
        {view.by === 'teachers'
          ? 'The items that the most different teachers wrote about come first.'
          : 'The items with the most topics and replies come first.'}{' '}
        Posts from {result?.periodName}.
      </p>
      {rows.length === 0 ? (
        <p className="muted disc-empty">
          No posts match. Try a longer period or fewer filters. Only posts with a lesson or
          presentation attached are counted.
        </p>
      ) : (
        <CountedTable
          columns={['Item', 'Different teachers', 'Topics', 'Replies', 'Newest post']}
          rows={rows.map((row) => {
            const href = topicsAboutHref(row.item)
            return {
              key: href,
              cells: [
                row.reply ? (
                  // Not `Link`: the reply is marked with CSS `:target`, which a browser sets only when
                  // it loads the address itself.
                  <a key="item" href={postHref(row.reply.topic, row.reply.seq)}>
                    {row.label}
                  </a>
                ) : (
                  <Link key="item" href={href}>
                    {row.label}
                  </Link>
                ),
                row.teachers,
                row.topics,
                row.replies,
                formatDay(row.newestAt),
              ],
            }
          })}
        />
      )}
      <Pager
        page={result?.page ?? 1}
        totalPages={result?.totalPages ?? 1}
        href={(page) => discussedHref({ ...view, page })}
        label="Pages"
      />
      {isSiteAdmin(user) && (
        <CountedDownload
          url={discussedHref(view, '/api/discussion-topics/most-discussed.csv')}
          name="most-discussed"
          label="Download this list (.csv)"
        />
      )}
    </article>
  )
}
