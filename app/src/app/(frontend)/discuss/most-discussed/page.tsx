import React from 'react'
import Link from 'next/link'

import { isSiteAdmin } from '@/access'
import DiscussTabs from '@/components/Discussions/DiscussTabs'
import MostDiscussedDownload from '@/components/Discussions/MostDiscussedDownload'
import Pager from '@/components/Discussions/Pager'
import PageHeader from '@/components/PageHeader'
import SchoolName from '@/components/SchoolName'
import { requireForum } from '@/lib/discussionPages'
import { postHref } from '@/lib/discussionPaging'
import { POST_TAGS } from '@/lib/discussionText'
import { formatDay } from '@/lib/formatDate'
import {
  DISCUSSED_LEVELS,
  DISCUSSED_ORDERS,
  DISCUSSED_PERIODS,
  DISCUSSED_STATUSES,
  discussedHref,
  discussedView,
  MOST_DISCUSSED_PATH,
  readMostDiscussed,
  topicsAboutHref,
  type SearchParams,
} from '@/lib/mostDiscussed'
import { requireUser } from '@/lib/session'
import { schoolNameForRender } from '@/lib/systemFlags'

export const metadata = { title: 'Most discussed' }

/**
 * Most discussed (issue 1192): what teachers talk about most, for everyone who can read the forum. A
 * plain server render, like the topic list: the filters are a GET form and the rest are links, so the
 * URL is the whole state. While the forum is off this page is not found, for administrators too.
 */
export default async function MostDiscussedPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const { payload, user } = await requireUser()
  await requireForum(payload)
  const read = { overrideAccess: false, user, pagination: false } as const
  // Only grades with a published plan: one with an Official version, as in the library.
  const { docs: plans } = await payload.find({
    collection: 'lesson-plans',
    where: { officialVersion: { exists: true } },
    depth: 1, // the subject-grade
    select: { subjectGrade: true },
    ...read,
  })
  const grades = [
    ...new Set(
      plans.flatMap(({ subjectGrade: at }) => (typeof at === 'object' && at ? [at.grade] : [])),
    ),
  ].sort((a, b) => a - b)
  const asked = discussedView(await searchParams)
  // A grade not in the list (an old link) must not filter while the list shows "All grades".
  const view = {
    ...asked,
    grade: asked.grade != null && grades.includes(asked.grade) ? asked.grade : null,
  }
  const [result, subjects] = await Promise.all([
    readMostDiscussed(payload, user, view),
    payload.find({
      collection: 'subjects',
      select: { name: true },
      sort: 'name',
      depth: 0,
      ...read,
    }),
  ])
  const rows = result?.rows ?? []

  const filters = [
    { name: 'level', label: 'Show', value: view.level, options: DISCUSSED_LEVELS },
    {
      name: 'subject',
      label: 'Subject',
      value: view.subject,
      any: 'All subjects',
      options: subjects.docs.map(({ id, name }) => ({ value: id, label: name })),
    },
    {
      name: 'grade',
      label: 'Grade',
      value: view.grade,
      any: 'All grades',
      options: grades.map((grade) => ({ value: grade, label: `Grade ${grade}` })),
    },
    { name: 'period', label: 'Period', value: view.period, options: DISCUSSED_PERIODS },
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
      <DiscussTabs current="most-discussed" />
      <form className="disc-filters" action={MOST_DISCUSSED_PATH} method="get">
        <input type="hidden" name="by" value={view.by} />
        {filters.map(({ name, label, value, any, options }) => (
          // Not `FormField`: it is a client component that takes a function, and a server page cannot
          // pass one.
          <div key={name} className="form-field">
            <label htmlFor={`disc-filter-${name}`}>{label}</label>
            {/* Keyed by its value: a followed link must reset what the browser shows as chosen. */}
            <select
              key={String(value)}
              id={`disc-filter-${name}`}
              name={name}
              defaultValue={value ?? ''}
            >
              {any && <option value="">{any}</option>}
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        ))}
        <button type="submit" className="btn">
          Show
        </button>
      </form>
      <nav className="disc-tabs" aria-label="Order by">
        {DISCUSSED_ORDERS.map(({ value, label }) => (
          <Link
            key={value}
            href={discussedHref({ ...view, by: value, page: 1 })}
            aria-current={value === view.by ? 'true' : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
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
        <div className="disc-table">
          <table className="guide-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Different teachers</th>
                <th scope="col">Topics</th>
                <th scope="col">Replies</th>
                <th scope="col">Newest post</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const href = topicsAboutHref(row.item)
                return (
                  <tr key={href}>
                    <td>
                      {row.reply ? (
                        // Not `Link`: the reply is marked with CSS `:target`, which a browser sets
                        // only when it loads the address itself.
                        <a href={postHref(row.reply.topic, row.reply.seq)}>{row.label}</a>
                      ) : (
                        <Link href={href}>{row.label}</Link>
                      )}
                    </td>
                    <td>{row.teachers}</td>
                    <td>{row.topics}</td>
                    <td>{row.replies}</td>
                    <td>{formatDay(row.newestAt)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        page={result?.page ?? 1}
        totalPages={result?.totalPages ?? 1}
        href={(page) => discussedHref({ ...view, page })}
        label="Pages"
      />
      {isSiteAdmin(user) && (
        <MostDiscussedDownload
          url={discussedHref(view, '/api/discussion-topics/most-discussed.csv')}
        />
      )}
    </article>
  )
}
