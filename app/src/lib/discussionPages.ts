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
import { editMsLeft, postTagLabels, writtenForLine } from './discussionText'
import { searchTopicTitles, TOPIC_PAGE_SIZE, unreadTopicIds } from './discussions'
import { readMostDiscussed, topicIdsAbout, type DiscussedItem } from './mostDiscussed'
import { nullOnNotVisible } from './readBundle'
import {
  isPresentationLabel,
  splitReferenceLabel,
  UNNAMED_PRESENTATION_LABEL,
  UNNAMED_VERSION_LABEL,
  type ReferenceView,
} from './lessonReference'
import { resolveReferenceTargets, resolveVersionReferences } from './resolveLessonReferences'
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

type AboutPost = Pick<
  DiscussionTopic,
  'refLabel' | 'refVersion' | 'refDeckVersion' | 'refPlan' | 'refDeck' | 'refLesson' | 'refSlide'
>

/**
 * What each post is about, in the one shape every page shows: "Physics · Grade 10 · Moments of
 * Equilibrium · Lesson 1 · Slide 2", without the parts that do not apply. Null for a post with no
 * reference.
 *
 * A post that does not record its plan or label gets the plan, and a presentation's lesson, from the
 * version it names, by the same rules as the post's link (`resolveReferenceTargets`), or else from the
 * presentation it records (`refDeck`). Everything shown is read as the reader.
 */
async function aboutLabels(
  payload: Payload,
  user: User,
  posts: AboutPost[],
): Promise<(string | null)[]> {
  const read = { overrideAccess: false, user, pagination: false } as const
  const incomplete = posts.filter((p) => relId(p.refPlan) == null || p.refLabel == null)
  const targets = await resolveReferenceTargets(payload, user, incomplete)
  const targetOf = new Map(incomplete.map((post, i) => [post, targets[i]]))
  const deckIds = distinctIds(incomplete.map((p) => (targetOf.get(p) ? null : relId(p.refDeck))))
  const decks = deckIds.length
    ? await payload.find({
        collection: 'decks',
        where: { id: { in: deckIds } },
        depth: 0,
        select: { lessonPlan: true, lessonNumber: true },
        ...read,
      })
    : null
  const deckById = new Map(decks?.docs.map((deck) => [deck.id, deck]))
  const deckOf = (p: AboutPost) => deckById.get(relId(p.refDeck) ?? 0)
  const planIdOf = (p: AboutPost) =>
    relId(p.refPlan) ?? targetOf.get(p)?.planId ?? relId(deckOf(p)?.lessonPlan)

  const planIds = distinctIds(posts.map(planIdOf))
  const plans = planIds.length
    ? await payload.find({
        collection: 'lesson-plans',
        where: { id: { in: planIds } },
        depth: 2, // the subject-grade, and its subject
        select: { title: true, subjectGrade: true },
        ...read,
      })
    : null
  const planById = new Map(plans?.docs.map((plan) => [plan.id, plan]))

  return posts.map((post) => {
    const plan = planById.get(planIdOf(post) ?? 0)
    const unnamed =
      relId(post.refDeckVersion) != null
        ? UNNAMED_PRESENTATION_LABEL
        : relId(post.refVersion) != null
          ? UNNAMED_VERSION_LABEL
          : null
    const label = post.refLabel ?? plan?.title ?? unnamed
    if (!label) return null
    const at = plan?.subjectGrade
    const { name, lesson } = splitReferenceLabel(label)
    const number =
      lesson ?? post.refLesson ?? targetOf.get(post)?.lessonNumber ?? deckOf(post)?.lessonNumber
    return [
      typeof at === 'object' && typeof at.subject === 'object'
        ? subjectGradeLabel(at.subject.name, at.grade)
        : null,
      name,
      number != null ? `Lesson ${number}` : null,
      post.refSlide != null ? `Slide ${post.refSlide}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
  })
}

// ─── The topic list ────────────────────────────────────────────────────────────────────────────────

export interface TopicRow {
  id: number
  /** Null when it was removed; `withdrawn` says by whom. */
  title: string | null
  /** The author withdrew the title; otherwise a missing one was removed by the administrator. */
  withdrawn: boolean
  authorName: string
  lastActivityAt: string
  replyCount: number
  /** What it is about ({@link aboutLabels}); null when it is about nothing in particular. */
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
  refVersion: true,
  refDeckVersion: true,
  refPlan: true,
  refDeck: true,
  refLesson: true,
  refSlide: true,
  tags: true,
  titleRedactedAt: true,
  withdrawnAt: true,
  handledAt: true,
} as const

type TopicRowDoc = AboutPost &
  Pick<
    DiscussionTopic,
    | 'id'
    | 'title'
    | 'author'
    | 'lastActivityAt'
    | 'lastSeq'
    | 'tags'
    | 'titleRedactedAt'
    | 'withdrawnAt'
    | 'handledAt'
  >

/**
 * A title or a post's text as shown. Null when it was removed: by its author when `withdrawn`, otherwise
 * by the administrator, whose removal is the one named when there were both.
 */
const shownText = (
  text: string | null | undefined,
  redactedAt: string | null | undefined,
  withdrawnAt: string | null | undefined,
): { text: string | null; withdrawn: boolean } => ({
  text: redactedAt || withdrawnAt ? null : (text ?? ''),
  withdrawn: !redactedAt && !!withdrawnAt,
})

const topicTitle = (topic: Pick<DiscussionTopic, 'title' | 'titleRedactedAt' | 'withdrawnAt'>) =>
  shownText(topic.title, topic.titleRedactedAt, topic.withdrawnAt)

async function toTopicRows(payload: Payload, user: User, docs: TopicRowDoc[]): Promise<TopicRow[]> {
  const [names, abouts, unread] = await Promise.all([
    namesFor(
      payload,
      user,
      docs.map((d) => relId(d.author)),
    ),
    aboutLabels(payload, user, docs),
    unreadTopicIds(
      payload,
      user.id,
      docs.map((d) => d.id),
    ),
  ])
  const unreadSet = new Set(unread)
  return docs.map((d, i) => ({
    id: d.id,
    title: topicTitle(d).text,
    withdrawn: topicTitle(d).withdrawn,
    authorName: authorName(names, d.author),
    lastActivityAt: String(d.lastActivityAt ?? ''),
    replyCount: Number(d.lastSeq ?? 0), // `lastSeq` IS the reply count (collections/DiscussionTopics)
    about: abouts[i],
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
  /** Null when it was removed; `withdrawn` says by whom. */
  body: string | null
  /** The author withdrew it; otherwise a missing body was removed by the administrator. */
  withdrawn: boolean
  /** The author changed it after posting, and it is still shown. */
  edited: boolean
  /**
   * What the viewer can still do to their own post: withdraw it, and edit it for this many more
   * milliseconds (0: no longer), from the text as last edited at `editedAt`. Null on
   * anyone else's post, and when nothing is left to do.
   */
  own: { editMsLeft: number; editedAt: string | null } | null
  /** What the post is about, with its links; null when it is about nothing in particular. */
  reference: PostReferenceView | null
  /** Its tags, as shown. */
  tags: string[]
}

export interface PostReferenceView extends ReferenceView {
  /** What the post is about, as in the topic list ({@link aboutLabels}). */
  name: string
  /** "Lesson plan · Version 1.0.1", and "Written for slide 8" on a topic posted from such a note. */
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
  /** As in {@link TopicRow}. */
  titleWithdrawn: boolean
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
  const [names, references, abouts] = await Promise.all([
    namesFor(
      payload,
      user,
      posts.map((p) => relId(p.author)),
    ),
    resolveVersionReferences(payload, user, posts),
    aboutLabels(payload, user, posts),
  ])
  const [openingReference, ...replyReferences] = references.map(
    (reference, i): PostReferenceView | null => {
      if (!reference) return null
      const { version } = splitReferenceLabel(reference.label)
      return {
        ...reference,
        name: abouts[i] ?? reference.label,
        detail: [
          reference.presentation ? 'Presentation' : 'Lesson plan',
          version ? `Version ${version}` : null,
          i === 0 ? writtenForLine(topic) : null, // `posts` starts with the topic; replies have none
        ]
          .filter(Boolean)
          .join(' · '),
      }
    },
  )

  const shown = (post: DiscussionTopic | DiscussionReply) => {
    const { text, withdrawn } = shownText(post.body, post.redactedAt, post.withdrawnAt)
    return { body: text, withdrawn, edited: text !== null && !!post.editedAt }
  }
  // The buttons on the viewer's own posts. The server checks the same rules again
  // (endpoints/discussionAuthor.ts).
  const ownPost = (
    post: DiscussionTopic | DiscussionReply,
    titleRedacted: boolean,
  ): PostView['own'] => {
    const bodyRedacted = !!post.redactedAt
    if (!forumEnabled || relId(post.author) !== user.id || post.withdrawnAt) return null
    if (bodyRedacted && titleRedacted) return null
    const createdAt = Date.parse(String(post.createdAt))
    return {
      editMsLeft: bodyRedacted || titleRedacted ? 0 : editMsLeft(createdAt),
      editedAt: post.editedAt ?? null,
    }
  }
  const title = topicTitle(topic)

  return {
    id: topic.id,
    title: title.text,
    titleWithdrawn: title.withdrawn,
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
      ...shown(topic),
      own: ownPost(topic, !!topic.titleRedactedAt),
      reference: openingReference,
      tags: postTagLabels(topic.tags),
    },
    replies: replies.map((r, i) => ({
      id: r.id,
      seq: Number(r.seq),
      authorName: authorName(names, r.author),
      createdAt: String(r.createdAt),
      ...shown(r),
      own: ownPost(r, !!r.redactedAt),
      reference: replyReferences[i],
      tags: postTagLabels(r.tags),
    })),
  }
}
