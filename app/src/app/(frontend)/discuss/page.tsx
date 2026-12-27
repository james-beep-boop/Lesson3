import SharingNotice from '@/components/Discussions/SharingNotice'
import SchoolName from '@/components/SchoolName'
import { schoolNameForRender } from '@/lib/systemFlags'
import React from 'react'
import Link from 'next/link'

import DiscussTabs from '@/components/Discussions/DiscussTabs'
import NotesForLater from '@/components/Discussions/NotesForLater'
import Pager from '@/components/Discussions/Pager'
import PostTags from '@/components/Discussions/PostTags'
import PageHeader from '@/components/PageHeader'
import { localTimeText } from '@/components/Manage/LocalTime'
import { MAX_SEARCH_LENGTH } from '@/lib/discussions'
import { WITHDRAWN_TEXT } from '@/lib/discussionText'
import {
  listPageParam,
  listTopics,
  listTopicsAbout,
  requireForum,
  searchTopics,
  type TopicListPage,
  type TopicRow,
} from '@/lib/discussionPages'
import { listNotes } from '@/lib/feedbackNotePages'
import { firstParam } from '@/lib/firstParam'
import { formatShortDay } from '@/lib/formatDate'
import { itemFromParam, topicsAboutHref, type DiscussedItem } from '@/lib/mostDiscussed'
import { plural } from '@/lib/plural'
import { requireUser } from '@/lib/session'

export const metadata = { title: 'Discuss' }

/**
 * Discussions (`docs/archive/DESIGN-discussions-2026-10-09.md` §16.5, 4a): title search, Start a discussion, the
 * pinned block, then topics by latest activity, 20 a page. A plain server render — the search is an
 * ordinary GET form and pages are links, so the URL is the whole state. `?about=` (a Most discussed
 * row's link) shows only the topics about that item.
 */
export default async function DiscussionsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; page?: string; about?: string | string[] }>
}) {
  const { payload, user } = await requireUser()
  const forumEnabled = await requireForum(payload, user)
  const sp = await searchParams
  // Repeated query parameters arrive as an array, not the scalar submitted by the search form.
  const query =
    forumEnabled && typeof sp.q === 'string' ? sp.q.slice(0, MAX_SEARCH_LENGTH).trim() : ''
  const page = listPageParam(sp.page)
  const about = forumEnabled && !query ? itemFromParam(firstParam(sp.about)) : null

  // The viewer's own notes, on the plain first page only: a search or a later page is about topics.
  const notes =
    forumEnabled && !query && !about && page === 1 ? await listNotes(payload, user) : null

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
      <SharingNotice />
      {!forumEnabled && (
        <p className="disc-notice" role="status">
          Discussions are switched off. You can redact posts and delete threads here.
        </p>
      )}
      <DiscussTabs current="list" forumEnabled={forumEnabled} />
      {forumEnabled && (
        <form className="disc-search" action="/discuss" method="get" role="search">
          <label htmlFor="disc-q" className="visually-hidden">
            Search discussion titles
          </label>
          <input
            id="disc-q"
            type="search"
            name="q"
            defaultValue={query}
            placeholder="Search discussion titles"
            maxLength={MAX_SEARCH_LENGTH}
          />
          <button type="submit" className="btn">
            Search
          </button>
          {query && (
            <Link href="/discuss" className="btn btn--quiet">
              Clear
            </Link>
          )}
        </form>
      )}
      {notes && <NotesForLater {...notes} />}
      {query ? (
        <SearchResults query={query} results={await searchTopics(payload, user, query, page)} />
      ) : about ? (
        <TopicsAbout item={about} list={await listTopicsAbout(payload, user, about, page)} />
      ) : (
        <TopicList list={await listTopics(payload, user, page)} forumEnabled={forumEnabled} />
      )}
    </article>
  )
}

function SearchResults({
  query,
  results,
}: {
  query: string
  results: Awaited<ReturnType<typeof searchTopics>>
}) {
  if (!results || results.rows.length === 0) {
    return (
      <p className="muted disc-empty">
        No discussion titles match “{query}”. Search looks at titles only.
      </p>
    )
  }
  return (
    <section aria-label="Search results">
      <p className="muted">
        {plural(results.total, 'discussion')} with “{query}” in the title, newest activity first.
      </p>
      <TopicRows rows={results.rows} />
      <Pager
        page={results.page}
        totalPages={results.totalPages}
        href={(p) => `/discuss?${new URLSearchParams({ q: query, page: String(p) })}`}
        label="Result pages"
      />
    </section>
  )
}

function TopicsAbout({
  item,
  list,
}: {
  item: DiscussedItem
  list: Awaited<ReturnType<typeof listTopicsAbout>>
}) {
  return (
    <section aria-labelledby="disc-about">
      <h2 id="disc-about" className="disc-section-title">
        Discussions about {list?.label ?? 'this item'}
      </h2>
      <p>
        <Link href="/discuss">Show all discussions</Link>
      </p>
      {!list || list.rows.length === 0 ? (
        <p className="muted disc-empty">No discussions to show here.</p>
      ) : (
        <>
          <p className="muted">{plural(list.total, 'discussion')}, newest activity first.</p>
          <TopicRows rows={list.rows} />
          <Pager
            page={list.page}
            totalPages={list.totalPages}
            href={(p) => topicsAboutHref(item, p)}
            label="Pages"
          />
        </>
      )}
    </section>
  )
}

function TopicList({ list, forumEnabled }: { list: TopicListPage; forumEnabled: boolean }) {
  if (list.page === 1 && list.pinned.length === 0 && list.rows.length === 0) {
    return (
      <div className="disc-empty">
        <p>No discussions yet.</p>
        {forumEnabled && (
          <p className="muted">
            Ask a question about a lesson, or tell colleagues what you changed and why. Everyone
            signed in can read and reply.
          </p>
        )}
        {forumEnabled && (
          <Link href="/discuss/new" className="btn btn--primary">
            Start the first discussion
          </Link>
        )}
      </div>
    )
  }
  return (
    <>
      {list.pinned.length > 0 && (
        <section aria-labelledby="disc-pinned">
          <h2 id="disc-pinned" className="disc-section-title">
            Pinned
          </h2>
          <TopicRows rows={list.pinned} />
        </section>
      )}
      <section aria-labelledby="disc-latest">
        <h2 id="disc-latest" className="disc-section-title">
          Latest activity
        </h2>
        {list.rows.length === 0 ? (
          <p className="muted">No more discussions.</p>
        ) : (
          <TopicRows rows={list.rows} />
        )}
      </section>
      <Pager
        page={list.page}
        totalPages={list.totalPages}
        href={(p) => `/discuss?page=${p}`}
        label="Pages"
      />
    </>
  )
}

function TopicRows({ rows }: { rows: TopicRow[] }) {
  return (
    <ul className="disc-list">
      {rows.map((row) => (
        <li key={row.id} className={`disc-row${row.unread ? ' disc-row--unread' : ''}`}>
          <div className="disc-row__text">
            <p className="disc-row__title">
              {row.unread && (
                <>
                  <span className="disc-dot" aria-hidden="true" />
                  <span className="visually-hidden">Unread posts: </span>
                </>
              )}
              <Link href={`/discuss/${row.id}`}>
                {row.title ?? (
                  <em>{row.withdrawn ? WITHDRAWN_TEXT : 'Title removed by the administrator'}</em>
                )}
              </Link>
              <PostTags tags={row.tags} handled={row.handled} />
            </p>
            <p className="disc-row__meta">
              {row.authorName} · {row.about ?? 'General'}
            </p>
          </div>
          <p className="disc-row__activity">
            {plural(row.replyCount, 'reply', 'replies')} · <ActivityDay at={row.lastActivityAt} />
          </p>
        </li>
      ))}
    </ul>
  )
}

/** The day of the latest activity. The full date and time are its tooltip, and what is read aloud. */
function ActivityDay({ at }: { at: string }) {
  const full = localTimeText(at)
  return (
    <time dateTime={at} title={full}>
      <span aria-hidden="true">{formatShortDay(at)}</span>
      <span className="visually-hidden">latest activity {full}</span>
    </time>
  )
}
