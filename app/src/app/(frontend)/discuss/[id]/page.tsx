import React from 'react'
import { notFound } from 'next/navigation'

import SharingNotice from '@/components/Discussions/SharingNotice'
import AuthorControls from '@/components/Discussions/AuthorControls'
import MarkThreadRead from '@/components/Discussions/MarkThreadRead'
import ModerationControls from '@/components/Discussions/ModerationControls'
import { isSiteAdmin } from '@/access'
import PostReferenceFrame from '@/components/Discussions/PostReferenceFrame'
import PostTags from '@/components/Discussions/PostTags'
import { PostText } from '@/components/Discussions/PostText'
import { LocalTime } from '@/components/Manage/LocalTime'
import ReplyArea from '@/components/Discussions/ReplyArea'
import Pager from '@/components/Discussions/Pager'
import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import { markRangeFor, postAnchor, postedIdParam } from '@/lib/discussionPaging'
import { findReadableTopic, loadThread, requireForum, type PostView } from '@/lib/discussionPages'
import { WITHDRAWN_TEXT } from '@/lib/discussionText'
import { plural } from '@/lib/plural'
import { relId } from '@/lib/relId'
import { getSession, requireUserOrNotFound } from '@/lib/session'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { thisServerAddresses } from '@/lib/thisServer'

/**
 * The browser tab names the discussion by its title. The same forum gate and topic read as the page,
 * but a refusal keeps the default title: the page itself 404s, and a tab must not name what the
 * viewer cannot read.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { payload, user } = await getSession()
  const topicId = relId((await params).id)
  if (!user || topicId == null) return {}
  // requireForum's switch, without its 404.
  const { forumEnabled } = await systemFlagsForRender(payload)
  if (!forumEnabled && !isSiteAdmin(user)) return {}
  const topic = await findReadableTopic(payload, user, topicId)
  // A removed title shows as "Title removed by the administrator" on the page; the tab keeps the default.
  return topic?.title && !topic.titleRedactedAt ? { title: topic.title } : {}
}

/**
 * One discussion: the opening post, then replies oldest to newest, 50 a page (§16.5, 4a).
 *
 * With no `?page=` it opens at the page holding the viewer's first unread post (`entryPage`). After
 * render, `MarkThreadRead` marks exactly the range this page displayed — the opening post only on page 1 —
 * so a page opened out of order marks nothing the reader skipped.
 *
 * `?posted=<id>` (set by the composers) shows "Your post is up." where the reply box would be (`ReplyArea`).
 */
export default async function ThreadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ page?: string; posted?: string | string[] }>
}) {
  const { payload, user } = await requireUserOrNotFound()
  const forumEnabled = await requireForum(payload, user)
  const moderator = isSiteAdmin(user)
  const topicId = relId((await params).id)
  if (topicId == null) notFound()
  const query = await searchParams
  const thread = await loadThread(payload, user, topicId, query.page, forumEnabled)
  // Only a participant has a marker to move, and only when this page shows something past it — so
  // revisiting a thread you have read sends nothing.
  const range = thread.lastReadSeq == null ? null : markRangeFor(thread.page, thread.lastSeq)
  const markRange = range && thread.lastReadSeq! < range.throughSeq ? range : null
  const pageHref = (p: number) => `/discuss/${thread.id}?page=${p}`
  // An Offline school (issue 897) labels links away from this server "needs internet".
  const offlineAddresses = (await systemFlagsForRender(payload)).onlineSchool
    ? undefined
    : await thisServerAddresses(payload)

  return (
    <article className="disc disc-thread">
      {markRange && <MarkThreadRead topicId={thread.id} {...markRange} />}
      <PageHeader
        kicker={
          <div className="disc-thread__bar">
            <PageBackLink href="/discuss" label="Back to discussions" showLabel />
            {moderator && (
              <ModerationControls
                key={`topic-${thread.id}-${thread.pinned}-${thread.handled}-${thread.title === null}-${thread.opening.body === null}`}
                target={{
                  kind: 'topic',
                  id: thread.id,
                  pinned: thread.pinned,
                  handled: thread.handled,
                  titleRemoved: thread.title === null,
                  forumEnabled,
                }}
                bodyRemoved={thread.opening.body === null}
              />
            )}
          </div>
        }
        title={
          thread.title ?? (
            <em>{thread.titleWithdrawn ? WITHDRAWN_TEXT : 'Title removed by the administrator'}</em>
          )
        }
      >
        {thread.handled && (
          <p className="disc-thread__status">
            <PostTags handled />
          </p>
        )}
      </PageHeader>
      <SharingNotice />
      {!forumEnabled && (
        <p className="disc-notice" role="status">
          Discussions are switched off. You can redact posts and delete threads here.
        </p>
      )}
      <Post
        post={thread.opening}
        opening
        offlineAddresses={offlineAddresses}
        actions={
          thread.opening.own && (
            <AuthorControls
              kind="topic"
              id={thread.id}
              title={thread.title ?? ''}
              body={thread.opening.body ?? ''}
              {...thread.opening.own}
            />
          )
        }
      />
      {thread.lastSeq > 0 && (
        <h2 className="disc-section-title">{plural(thread.lastSeq, 'reply', 'replies')}</h2>
      )}
      <Pager
        page={thread.page}
        totalPages={thread.totalPages}
        href={pageHref}
        label="Reply pages"
      />
      {thread.replies.length > 0 && (
        <ol className="disc-replies" aria-label="Replies">
          {thread.replies.map((reply) => (
            <li key={reply.seq}>
              <Post
                post={reply}
                offlineAddresses={offlineAddresses}
                actions={
                  <>
                    {reply.own && (
                      <AuthorControls
                        kind="reply"
                        id={reply.id}
                        body={reply.body ?? ''}
                        {...reply.own}
                      />
                    )}
                    {moderator && (
                      <ModerationControls
                        key={`reply-${reply.id}-${reply.body === null}`}
                        target={{ kind: 'reply', id: reply.id, authorName: reply.authorName }}
                        bodyRemoved={reply.body === null}
                      />
                    )}
                  </>
                }
              />
            </li>
          ))}
        </ol>
      )}
      <Pager
        page={thread.page}
        totalPages={thread.totalPages}
        href={pageHref}
        label="Reply pages"
      />
      {forumEnabled && (
        <ReplyArea
          postedId={postedIdParam(query.posted)}
          authorId={user.id}
          topicId={thread.id}
          joinedAtSeq={thread.lastSeq}
        />
      )}
    </article>
  )
}

function Post({
  post,
  opening = false,
  offlineAddresses,
  actions,
}: {
  post: PostView
  opening?: boolean
  offlineAddresses?: string[]
  /** The author's own buttons and the administrator's menu, at the end of the name line. */
  actions?: React.ReactNode
}) {
  return (
    <section
      id={postAnchor(post.seq)}
      className={`disc-post${opening ? ' disc-post--opening' : ''}`}
      aria-label={opening ? 'Opening post' : `Reply by ${post.authorName}`}
    >
      <div className="disc-post__head">
        <p className="disc-post__meta">
          <strong>{post.authorName}</strong> · <LocalTime at={post.createdAt} />
          {post.edited && ' · Edited'}
          <PostTags tags={post.tags} />
        </p>
        {actions && <div className="disc-post__actions">{actions}</div>}
      </div>
      {post.body == null ? (
        <p className="disc-post__removed">
          {post.withdrawn ? WITHDRAWN_TEXT : 'Removed by the administrator'}
        </p>
      ) : (
        <PostText text={post.body} offlineAddresses={offlineAddresses} />
      )}
      {post.reference && <PostReferenceFrame reference={post.reference} />}
    </section>
  )
}
