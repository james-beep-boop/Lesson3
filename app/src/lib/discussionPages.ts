/**
 * The Discussions pages' server reads (`docs/archive/DESIGN-discussions-2026-10-09.md` §16.5, 4a contract).
 *
 * Every read runs AS THE VIEWER (`overrideAccess: false`), so the collections' own access rules — signed
 * in, forum on, or Site Administrator moderation while off — decide what a page may show. Authors are
 * projected names-only. The switch comes from `systemFlagsForRender`, the one reading the page gate, the
 * nav and the unread markers share within a render.
 */
import { notFound } from 'next/navigation'
import type { Payload } from 'payload'

import { isSiteAdmin } from '../access'
import type { DiscussionReply, DiscussionTopic, User } from '../payload-types'
import {
  entryPage,
  pageNumberParam,
  parsePage,
  replyPageCount,
  replySeqsOn,
} from './discussionPaging'
import { postTagLabels } from './discussionText'
import { searchTopicTitles, TOPIC_PAGE_SIZE, unreadTopicIds } from './discussions'
import { readMostDiscussed, topicIdsAbout, type DiscussedItem } from './mostDiscussed'
import { nullOnNotVisible } from './readBundle'
import { isPresentationLabel, splitReferenceLabel, type ReferenceView } from './lessonReference'
import { resolveVersionReferences } from './resolveLessonReferences'
export type { ReferenceView } from './lessonReference'
import { distinctIds, relId } from './relId'
import { subjectGradeLabel } from './substrand'
import { systemFlagsForRender } from './systemFlags'
import { userDisplayName } from './widgetUser'

/** What a post by a deleted account is attributed to (§16.4 "Account deletion"). */
const DELETED_USER = 'Deleted User'

/**
 * Posting pages always require the forum. Read pages may explicitly opt into the administrator's
 * moderation-only view; the returned flag drives the banner and hides every participation control.
 */
export async function requireForum(payload: Payload, moderator?: User): Promise<boolean> {
  const { forumEnabled } = await systemFlagsForRender(payload)
  if (!forumEnabled && !isSiteAdmin(moderator)) notFound()
  return forumEnabled
}

/** Display names for `ids`, names only, read as the viewer (any signed-in user reads names, SPEC §8). */
async function namesFor(
  payload: Payload,
  user: User,
  ids: (number | null)[],
): Promise<Map<number, string>> {
  const unique = distinctIds(ids)
  if (unique.length === 0) return new Map()
  const { docs } = await payload.find({
    collection: 'users',
    where: { id: { in: unique } },
    overrideAccess: false,
    user,
    depth: 0,
    pagination: false,
    select: { name: true },
  })
  return new Map(docs.map((u) => [u.id, userDisplayName(u)]))
}

const authorName = (names: Map<number, string>, author: unknown): string => {
  const id = relId(author)
  return id == null ? DELETED_USER : (names.get(id) ?? DELETED_USER)
}

// ─── What a post is about ──────────────────────────────────────────────────────────────────────────

type AboutPost = Pick<DiscussionTopic, 'refLabel' | 'refLesson' | 'refSlide'>

/** Subject and grade by lesson plan id, for the plans `posts` refer to: one read for all of them. */
async function subjectGradesFor(
  payload: Payload,
  user: User,
  posts: Pick<DiscussionTopic, 'refPlan'>[],
): Promise<Map<number, { subject: string; grade: number }>> {
  const planIds = distinctIds(posts.map((p) => relId(p.refPlan)))
  if (planIds.length === 0) return new Map()
  const { docs } = await payload.find({
    collection: 'lesson-plans',
    where: { id: { in: planIds } },
    overrideAccess: false,
    user,
    depth: 2, // the subject-grade, and its subject
    pagination: false,
    select: { subjectGrade: true },
  })
  return new Map(
    docs.flatMap(({ id, subjectGrade }) =>
      typeof subjectGrade === 'object' && typeof subjectGrade?.subject === 'object'
        ? [[id, { subject: subjectGrade.subject.name, grade: subjectGrade.grade }] as const]
        : [],
    ),
  )
}

/** "Moments of Equilibrium · Lesson 1 · Slide 2", from the stored label and the lesson and slide. */
function aboutName(label: string, post: AboutPost): string {
  const { name, lesson } = splitReferenceLabel(label)
  const number = lesson ?? post.refLesson
  return [
    name,
    number != null ? `Lesson ${number}` : null,
    post.refSlide != null ? `Slide ${post.refSlide}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

// ─── The topic list ────────────────────────────────────────────────────────────────────────────────

export interface TopicRow {
  id: number
  /** Null when the administrator removed the title. */
  title: string | null
  authorName: string
  lastActivityAt: string
  replyCount: number
  /** "Physics 10 · Moments of Equilibrium · Lesson 1"; null when it is about nothing in particular. */
  about: string | null
  /** The opening post's tags, as shown. */
  tags: string[]
  unread: boolean
  /** A Site Administrator marked it as dealt with. */
  handled: boolean
}

const TOPIC_ROW_SELECT = {
  title: true,
  author: true,
  lastActivityAt: true,
  lastSeq: true,
  refLabel: true,
  refPlan: true,
  refLesson: true,
  refSlide: true,
  tags: true,
  titleRedactedAt: true,
  handledAt: true,
} as const

type TopicRowDoc = Pick<
  DiscussionTopic,
  | 'id'
  | 'title'
  | 'author'
  | 'lastActivityAt'
  | 'lastSeq'
  | 'refLabel'
  | 'refPlan'
  | 'refLesson'
  | 'refSlide'
  | 'tags'
  | 'titleRedactedAt'
  | 'handledAt'
>

async function toTopicRows(payload: Payload, user: User, docs: TopicRowDoc[]): Promise<TopicRow[]> {
  const [names, subjectGrades, unread] = await Promise.all([
    namesFor(
      payload,
      user,
      docs.map((d) => relId(d.author)),
    ),
    subjectGradesFor(payload, user, docs),
    unreadTopicIds(
      payload,
      user.id,
      docs.map((d) => d.id),
    ),
  ])
  const unreadSet = new Set(unread)
  const aboutOf = (d: TopicRowDoc): string | null => {
    if (!d.refLabel) return null
    const at = subjectGrades.get(relId(d.refPlan) ?? 0)
    const name = aboutName(d.refLabel, d)
    return at ? `${at.subject} ${at.grade} · ${name}` : name
  }
  return docs.map((d) => ({
    id: d.id,
    title: d.titleRedactedAt ? null : (d.title ?? ''),
    authorName: authorName(names, d.author),
    lastActivityAt: String(d.lastActivityAt ?? ''),
    replyCount: Number(d.lastSeq ?? 0), // `lastSeq` IS the reply count (collections/DiscussionTopics)
    about: aboutOf(d),
    tags: postTagLabels(d.tags),
    unread: unreadSet.has(d.id),
    handled: !!d.handledAt,
  }))
}

export interface TopicListPage {
  /** Every pinned topic, most recently pinned first — page 1 only. */
  pinned: TopicRow[]
  rows: TopicRow[]
  page: number
  totalPages: number
}

/**
 * The Discussions page: the pinned block, then one page of the rest by latest activity.
 *
 * ⚑ PINS ARE A SEPARATE QUERY, NOT A SORT KEY (GPT review 2026-10-10). Postgres sorts NULLs FIRST in a
 * descending sort, so `sort: '-pinnedAt'` would put every UNpinned topic above the pins, and Payload's
 * `sort` cannot say `NULLS LAST`. So the pins are read on their own (`pinnedAt` exists), and the paginated
 * list excludes them — which also keeps its pages stable when a topic is pinned. Pins are few and chosen
 * by the administrator, so the block is not paginated.
 */
export async function listTopics(
  payload: Payload,
  user: User,
  page: number,
): Promise<TopicListPage> {
  const [pinned, rest] = await Promise.all([
    page === 1
      ? payload.find({
          collection: 'discussion-topics',
          where: { pinnedAt: { exists: true } },
          sort: ['-pinnedAt', '-id'],
          pagination: false,
          depth: 0,
          overrideAccess: false,
          user,
          select: TOPIC_ROW_SELECT,
        })
      : null,
    payload.find({
      collection: 'discussion-topics',
      where: { pinnedAt: { exists: false } },
      sort: ['-lastActivityAt', '-id'],
      limit: TOPIC_PAGE_SIZE,
      page,
      depth: 0,
      overrideAccess: false,
      user,
      select: TOPIC_ROW_SELECT,
    }),
  ])
  const pinnedDocs = (pinned?.docs ?? []) as TopicRowDoc[]
  const rows = await toTopicRows(payload, user, [...pinnedDocs, ...(rest.docs as TopicRowDoc[])])
  return {
    pinned: rows.slice(0, pinnedDocs.length),
    rows: rows.slice(pinnedDocs.length),
    page: rest.page ?? page,
    totalPages: Math.max(1, rest.totalPages),
  }
}

/** Title search results as rows: newest activity first, with NO pin priority (4a contract). */
export async function searchTopics(
  payload: Payload,
  user: User,
  query: string,
  page: number,
): Promise<{ rows: TopicRow[]; page: number; totalPages: number; total: number } | null> {
  const result = await searchTopicTitles(payload, { user, query, page })
  if (!result) return null
  return {
    rows: await toTopicRows(payload, user, result.docs as TopicRowDoc[]),
    page: result.page ?? page,
    totalPages: Math.max(1, result.totalPages),
    total: result.totalDocs,
  }
}

/**
 * The topics about one Most discussed item (issue 1192), newest activity first, with no pin priority.
 * `label` is null when no post about the item counts any more. Null when the forum is off, like search.
 */
export async function listTopicsAbout(
  payload: Payload,
  user: User,
  item: DiscussedItem,
  page: number,
): Promise<{
  label: string | null
  rows: TopicRow[]
  page: number
  totalPages: number
  total: number
} | null> {
  const [named, ids] = await Promise.all([
    readMostDiscussed(
      payload,
      user,
      {
        level: item.level,
        by: 'teachers',
        period: 'all',
        subject: null,
        grade: null,
        tag: null,
        status: 'all',
        page: 1,
      },
      { item },
    ),
    topicIdsAbout(payload, item),
  ])
  if (!named) return null
  const label = named.rows[0]?.label ?? null
  if (ids.length === 0) return { label, rows: [], page: 1, totalPages: 1, total: 0 }
  const result = await payload.find({
    collection: 'discussion-topics',
    where: { id: { in: ids } },
    sort: ['-lastActivityAt', '-id'],
    limit: TOPIC_PAGE_SIZE,
    // A page past the end (the list got shorter since the link was made) shows the last one.
    page: Math.min(page, Math.ceil(ids.length / TOPIC_PAGE_SIZE)),
    depth: 0,
    overrideAccess: false,
    user,
    select: TOPIC_ROW_SELECT,
  })
  return {
    label,
    rows: await toTopicRows(payload, user, result.docs as TopicRowDoc[]),
    page: result.page ?? page,
    totalPages: Math.max(1, result.totalPages),
    total: result.totalDocs,
  }
}

/** A `?page=` for the topic list: a positive whole number, else 1. */
export const listPageParam = (raw: string | undefined): number => pageNumberParam(raw) ?? 1

// ─── References (§16.2) ────────────────────────────────────────────────────────────────────────────

// ─── The thread ────────────────────────────────────────────────────────────────────────────────────

export interface PostView {
  id: number
  seq: number
  authorName: string
  createdAt: string
  /** Null when the administrator removed it. */
  body: string | null
  /** What the post is about, with its links; null when it is about nothing in particular. */
  reference: PostReferenceView | null
  /** Its tags, as shown. */
  tags: string[]
}

export interface PostReferenceView extends ReferenceView {
  /** "Moments of Equilibrium · Lesson 1". */
  name: string
  /** "Lesson plan · Physics · Grade 10 · Version 1.0.1". */
  detail: string
}

/**
 * What a note for later says beside its reference's label, "Lesson 3 · Mistake", or null when there is
 * nothing: the lesson of a lesson plan note (a presentation's label already names it), the slide, the tags.
 */
export const aboutLine = (
  post: Pick<DiscussionTopic, 'refLabel' | 'refLesson' | 'refSlide' | 'tags'>,
): string | null =>
  [
    post.refLesson != null && !isPresentationLabel(post.refLabel)
      ? `Lesson ${post.refLesson}`
      : null,
    post.refSlide != null ? `Slide ${post.refSlide}` : null,
    ...postTagLabels(post.tags),
  ]
    .filter(Boolean)
    .join(' · ') || null

interface ThreadView {
  id: number
  title: string | null
  pinned: boolean
  handled: boolean
  lastSeq: number
  page: number
  totalPages: number
  /** The viewer's marker, or null when they do not take part in this thread. */
  lastReadSeq: number | null
  opening: PostView
  replies: PostView[]
}

/**
 * A topic the viewer may read, or null when it is not there or not theirs to see. The thread page's
 * read, shared with its browser-tab title (`discuss/[id]`).
 */
export async function findReadableTopic(payload: Payload, user: User, topicId: number) {
  // ⚑ Only "not there" and "not yours to see" become a 404 (the `readBundle` convention); a database or
  // programming failure propagates rather than masquerading as a missing discussion (GPT review 2026-10-11).
  return payload
    .findByID({
      collection: 'discussion-topics',
      id: topicId,
      depth: 0,
      overrideAccess: false,
      user,
    })
    .catch(nullOnNotVisible)
}

/**
 * One page of a thread, as the viewer. 404 when the topic is gone or not readable.
 *
 * Without a valid `?page=`, it opens at the page holding `lastReadSeq + 1` (`entryPage`).
 */
export async function loadThread(
  payload: Payload,
  user: User,
  topicId: number,
  pageParam: string | undefined,
  forumEnabled = true,
): Promise<ThreadView> {
  const [topic, participation] = await Promise.all([
    findReadableTopic(payload, user, topicId),
    // Participation is deliberately inaccessible while off, even to an administrator. Moderation
    // starts at page 1 and never changes read markers.
    forumEnabled
      ? payload.find({
          collection: 'discussion-participation',
          where: { topic: { equals: topicId } },
          overrideAccess: false,
          user,
          depth: 0,
          limit: 1,
          pagination: false, // one own row at most; skip Payload's COUNT
          select: { lastReadSeq: true },
        })
      : null,
  ])
  if (!topic) notFound()

  const lastSeq = Number(topic.lastSeq ?? 0)
  const own = participation?.docs[0]
  const lastReadSeq = own ? Number(own.lastReadSeq) : null
  const page = parsePage(pageParam, lastSeq) ?? entryPage(lastReadSeq, lastSeq)
  const seqs = replySeqsOn(page, lastSeq)

  const replies = seqs
    ? ((
        await payload.find({
          collection: 'discussion-replies',
          where: {
            and: [
              { topic: { equals: topicId } },
              { seq: { greater_than_equal: seqs.first } },
              { seq: { less_than_equal: seqs.last } },
            ],
          },
          sort: 'seq',
          pagination: false,
          depth: 0,
          overrideAccess: false,
          user,
        })
      ).docs as DiscussionReply[])
    : []

  const posts = [topic, ...replies]
  const [names, references, subjectGrades] = await Promise.all([
    namesFor(
      payload,
      user,
      posts.map((p) => relId(p.author)),
    ),
    resolveVersionReferences(payload, user, posts),
    subjectGradesFor(payload, user, posts),
  ])
  const [openingReference, ...replyReferences] = posts.map((post, i): PostReferenceView | null => {
    const reference = references[i]
    if (!reference) return null
    const at = subjectGrades.get(relId(post.refPlan) ?? 0)
    const { version } = splitReferenceLabel(reference.label)
    return {
      ...reference,
      name: aboutName(reference.label, post),
      detail: [
        reference.presentation ? 'Presentation' : 'Lesson plan',
        at ? subjectGradeLabel(at.subject, at.grade) : null,
        version ? `Version ${version}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    }
  })

  return {
    id: topic.id,
    title: topic.titleRedactedAt ? null : (topic.title ?? ''),
    pinned: !!topic.pinnedAt,
    handled: !!topic.handledAt,
    lastSeq,
    page,
    totalPages: replyPageCount(lastSeq),
    lastReadSeq,
    opening: {
      id: topic.id,
      seq: 0,
      authorName: authorName(names, topic.author),
      createdAt: String(topic.createdAt),
      body: topic.redactedAt ? null : (topic.body ?? ''),
      reference: openingReference,
      tags: postTagLabels(topic.tags),
    },
    replies: replies.map((r, i) => ({
      id: r.id,
      seq: Number(r.seq),
      authorName: authorName(names, r.author),
      createdAt: String(r.createdAt),
      body: r.redactedAt ? null : (r.body ?? ''),
      reference: replyReferences[i],
      tags: postTagLabels(r.tags),
    })),
  }
}
