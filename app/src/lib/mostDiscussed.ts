/**
 * Most discussed (issue 1192): which lesson plans, lessons, presentations and slides the forum talks
 * about most, and the topics about one of them.
 *
 * WHAT COUNTS. A post is a topic or a reply. A topic counts toward the items it refers to, and so does
 * every reply to it. A reply with a reference of its own also counts toward that one. A post counts once
 * per item, however it got there. Redacted posts never count; the replies under a redacted topic do.
 *
 * ⚑ A SLIDE IS ONE SLIDE IN ONE PRESENTATION VERSION. Slide numbers can change when a presentation is
 * rebuilt, so "slide 5" is never added up across versions. The other levels do add up versions: a
 * lesson plan by `refPlan`, a lesson by `refLessonKey`, a presentation by its versions' `deck`.
 *
 * ⚑ RAW SQL, AND WHY (the Payload-first rule's documented gap). Payload has no GROUP BY, so counting
 * through it would load every post. One statement does it. It skips the collections' read rule, so
 * {@link readMostDiscussed} makes the forum's own checks first.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { staffUser } from '../access'
import { pageNumberParam } from './discussionPaging'
import { POST_TAGS, type PostTag } from './discussionText'
import { firstParam } from './firstParam'
import { relId } from './relId'
import { lessonDisplayName } from './substrand'
import { systemFlagsForRender } from './systemFlags'
import { nairobiDay, readTermsInUse, termAt } from './termDates'
import { poolDb, rowsOf } from './txDb'

// ─── The view: what the page's URL asks for ────────────────────────────────────────────────────────

export const DISCUSSED_LEVELS = [
  { value: 'plan', label: 'Lesson plan' },
  { value: 'lesson', label: 'Lesson' },
  { value: 'presentation', label: 'Presentation' },
  { value: 'slide', label: 'Slide' },
] as const
type DiscussedLevel = (typeof DISCUSSED_LEVELS)[number]['value']

export const DISCUSSED_PERIODS = [
  { value: 'term', label: 'This term' },
  { value: 'year', label: 'This year' },
  { value: 'all', label: 'All time' },
] as const
type DiscussedPeriod = (typeof DISCUSSED_PERIODS)[number]['value']

export const DISCUSSED_ORDERS = [
  { value: 'teachers', label: 'Different teachers' },
  { value: 'comments', label: 'Total comments' },
] as const
type DiscussedOrder = (typeof DISCUSSED_ORDERS)[number]['value']

interface DiscussedView {
  level: DiscussedLevel
  by: DiscussedOrder
  period: DiscussedPeriod
  subject: number | null
  grade: number | null
  tag: PostTag | null
  page: number
}

export type SearchParams = Record<string, string | string[] | undefined>

/** The option `raw` names, or undefined: a hand-typed value never reaches the query. */
const optionOf = <T extends string>(options: readonly { value: T }[], raw: string): T | undefined =>
  options.find(({ value }) => value === raw)?.value

export function discussedView(params: SearchParams): DiscussedView {
  const param = (name: string) => firstParam(params[name])
  return {
    level: optionOf(DISCUSSED_LEVELS, param('level')) ?? 'plan',
    by: optionOf(DISCUSSED_ORDERS, param('by')) ?? 'teachers',
    period: optionOf(DISCUSSED_PERIODS, param('period')) ?? 'term',
    subject: relId(param('subject')),
    grade: relId(param('grade')),
    tag: optionOf(POST_TAGS, param('tag')) ?? null,
    page: pageNumberParam(param('page')) ?? 1,
  }
}

export const MOST_DISCUSSED_PATH = '/discuss/most-discussed'

/** The page showing `view`. */
export const discussedHref = (view: DiscussedView): string =>
  `${MOST_DISCUSSED_PATH}?${new URLSearchParams(
    Object.entries(view).flatMap(([name, value]) => (value == null ? [] : [[name, String(value)]])),
  )}`

// ─── One item, and its link ────────────────────────────────────────────────────────────────────────

export type DiscussedItem =
  | { level: 'plan'; plan: number }
  // The key alone is not enough: a lesson without an ARES ID has a key only its own plan knows.
  | { level: 'lesson'; plan: number; lessonKey: string }
  | { level: 'presentation'; deck: number }
  | { level: 'slide'; deckVersion: number; slide: number }

/** The topic list, showing only the topics about `item`: `/discuss?about=slide:34:5`. */
export function topicsAboutHref(item: DiscussedItem, page = 1): string {
  const about =
    item.level === 'plan'
      ? `plan:${item.plan}`
      : item.level === 'lesson'
        ? `lesson:${item.plan}:${item.lessonKey}`
        : item.level === 'presentation'
          ? `presentation:${item.deck}`
          : `slide:${item.deckVersion}:${item.slide}`
  return `/discuss?${new URLSearchParams({ about, ...(page > 1 ? { page: String(page) } : {}) })}`
}

/** The item an `?about=` names, or null when it names none. */
export function itemFromParam(raw: string): DiscussedItem | null {
  const [, level, rawId, rest] = /^([a-z]+):(\d+)(?::([^]+))?$/.exec(raw) ?? []
  const id = relId(rawId)
  if (id == null) return null
  if (level === 'plan' && !rest) return { level, plan: id }
  if (level === 'presentation' && !rest) return { level, deck: id }
  if (level === 'lesson' && rest) return { level, plan: id, lessonKey: rest }
  const slide = relId(rest)
  return level === 'slide' && slide != null ? { level, deckVersion: id, slide } : null
}

// ─── The query ─────────────────────────────────────────────────────────────────────────────────────

type PostAlias = 't' | 'r'
const alias = (name: PostAlias) => sql.raw(`"${name}"`)

/** Whether post `name` refers to something at this level. Each column has its own index. */
function refersAt(level: DiscussedLevel, name: PostAlias) {
  const post = alias(name)
  switch (level) {
    case 'plan':
      return sql`${post}."ref_plan_id" IS NOT NULL`
    case 'lesson':
      return sql`${post}."ref_lesson_key" IS NOT NULL`
    case 'presentation':
      return sql`${post}."ref_deck_version_id" IS NOT NULL`
    case 'slide':
      return sql`${post}."ref_slide" IS NOT NULL`
  }
}

/** Whether post `name` refers to `item`. */
function refersTo(item: DiscussedItem, name: PostAlias) {
  const post = alias(name)
  switch (item.level) {
    case 'plan':
      return sql`${post}."ref_plan_id" = ${item.plan}`
    case 'lesson':
      return sql`(${post}."ref_plan_id" = ${item.plan} AND ${post}."ref_lesson_key" = ${item.lessonKey})`
    case 'presentation':
      return sql`${post}."ref_deck_version_id" IN (
        SELECT "id" FROM "deck_versions" WHERE "deck_id" = ${item.deck})`
    case 'slide':
      return sql`(${post}."ref_deck_version_id" = ${item.deckVersion} AND ${post}."ref_slide" = ${item.slide})`
  }
}

/** What a post refers to, carried by every mention of it. */
const references = (name: PostAlias) => {
  const post = alias(name)
  return sql`${post}."ref_plan_id", ${post}."ref_deck_version_id", ${post}."ref_lesson",
    ${post}."ref_slide", ${post}."ref_lesson_key"`
}

interface DiscussedRow {
  item: DiscussedItem
  /** "Biology 10 · Cell Structure · Lesson 3 · slide 5 · v1.0.2". */
  label: string
  teachers: number
  topics: number
  replies: number
  /** When the newest counted post was written, in milliseconds. */
  newestAt: number
}

const DISCUSSED_PAGE_SIZE = 50
const NO_TERM_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

/** When the period starts, when it is over (null: no limit), and its name for the page. */
async function periodRange(
  payload: Payload,
  period: DiscussedPeriod,
  now: Date,
): Promise<{ from: string | null; before: string | null; periodName: string }> {
  if (period === 'all') return { from: null, before: null, periodName: 'all time' }
  const today = nairobiDay(now)
  // Midnight in Kenya, which is UTC+3 all year.
  const startOf = (day: string) => `${day}T00:00:00+03:00`
  if (period === 'year') {
    const year = today.slice(0, 4)
    return { from: startOf(`${year}-01-01`), before: null, periodName: year }
  }
  // During a holiday this is the term that has just ended, up to its last day.
  const at = termAt(await readTermsInUse(payload), today)
  return at.status === 'not-set'
    ? {
        from: new Date(now.getTime() - NO_TERM_DAYS * DAY_MS).toISOString(),
        before: null,
        periodName: `the last ${NO_TERM_DAYS} days (no term dates are set)`,
      }
    : {
        from: startOf(at.term.start),
        before: new Date(Date.parse(startOf(at.term.end)) + DAY_MS).toISOString(),
        periodName: at.term.label,
      }
}

function itemOf(level: DiscussedLevel, row: Record<string, unknown>): DiscussedItem {
  switch (level) {
    case 'plan':
      return { level, plan: Number(row.plan_id) }
    case 'lesson':
      return { level, plan: Number(row.plan_id), lessonKey: String(row.lesson_key) }
    case 'presentation':
      return { level, deck: Number(row.deck_id) }
    case 'slide':
      return { level, deckVersion: Number(row.deck_version_id), slide: Number(row.slide) }
  }
}

function labelOf(level: DiscussedLevel, row: Record<string, unknown>): string {
  const lesson = row.lesson ?? row.deck_lesson
  return [
    row.subject == null ? null : `${row.subject} ${row.grade ?? ''}`.trim(),
    lessonDisplayName(row.substrand_name as string | null, row.title as string | null),
    level === 'plan' || lesson == null
      ? null
      : `Lesson ${Number(lesson)}${level === 'presentation' ? ' presentation' : ''}`,
    level === 'slide' ? `slide ${Number(row.slide)}` : null,
    row.semver == null ? null : `v${row.semver}`,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * One page of the most discussed items at `view.level`, or null when the forum is off or the caller is
 * not staff. Off means off for the Site Administrator too, as for title search: moderating needs the
 * posts, not the counts. `item` narrows the count to that one item, for its name above its topics.
 *
 * A tag filter reads the tag of the post that made the reference. So the replies to a topic tagged
 * "Mistake" count as discussion of that mistake, tagged or not.
 */
export async function readMostDiscussed(
  payload: Payload,
  user: unknown,
  view: DiscussedView,
  { item, now = new Date() }: { item?: DiscussedItem; now?: Date } = {},
): Promise<{ rows: DiscussedRow[]; totalPages: number; periodName: string } | null> {
  if (!staffUser(user) || !(await systemFlagsForRender(payload)).forumEnabled) return null
  const { level, by, subject, grade, tag, page } = view
  const { from, before, periodName } = await periodRange(payload, view.period, now)

  /** The post that made the reference: what it refers to, and its tag. */
  const refers = (name: PostAlias) => {
    const tags = sql.raw(name === 't' ? '"discussion_topics_tags"' : '"discussion_replies_tags"')
    const tagged = tag
      ? sql` AND EXISTS (SELECT 1 FROM ${tags} g
               WHERE g."parent_id" = ${alias(name)}."id" AND g."value" = ${tag})`
      : sql``
    return sql`${item ? refersTo(item, name) : refersAt(level, name)}${tagged}`
  }
  /** The post being counted: still readable, and written in the period. */
  const counted = (name: PostAlias) =>
    sql`${alias(name)}."redacted_at" IS NULL${
      from ? sql` AND ${alias(name)}."created_at" >= ${from}::timestamptz` : sql``
    }${before ? sql` AND ${alias(name)}."created_at" < ${before}::timestamptz` : sql``}`
  const ofDeck = level === 'presentation' || level === 'slide'

  const result = rowsOf(
    await poolDb(payload).execute(sql`
      WITH "mentions" AS (
        SELECT 'topic' AS "kind", t."id" AS "post", t."author_id", t."created_at", ${references('t')}
          FROM "discussion_topics" t
         WHERE ${counted('t')} AND ${refers('t')}
        UNION ALL
        SELECT 'reply', r."id", r."author_id", r."created_at", ${references('t')}
          FROM "discussion_replies" r
          JOIN "discussion_topics" t ON t."id" = r."topic_id"
         WHERE ${counted('r')} AND ${refers('t')}
        UNION ALL
        SELECT 'reply', r."id", r."author_id", r."created_at", ${references('r')}
          FROM "discussion_replies" r
         WHERE ${counted('r')} AND ${refers('r')}
      ),
      "items" AS (
        SELECT m."kind", m."post", m."author_id", m."created_at", m."ref_lesson", m."ref_plan_id" AS "plan_id",
               ${level === 'lesson' ? sql`m."ref_lesson_key"` : sql`NULL::varchar`} AS "lesson_key",
               ${ofDeck ? sql`dv."deck_id"` : sql`NULL::integer`} AS "deck_id",
               ${level === 'slide' ? sql`dv."id"` : sql`NULL::integer`} AS "deck_version_id",
               ${level === 'slide' ? sql`m."ref_slide"` : sql`NULL::numeric`} AS "slide"
          FROM "mentions" m
          ${ofDeck ? sql`JOIN "deck_versions" dv ON dv."id" = m."ref_deck_version_id"` : sql``}
      ),
      "ranked" AS (
        SELECT "plan_id", "lesson_key", "deck_id", "deck_version_id", "slide",
               count(DISTINCT "author_id") AS "teachers",
               count(DISTINCT "post") FILTER (WHERE "kind" = 'topic') AS "topics",
               count(DISTINCT "post") FILTER (WHERE "kind" = 'reply') AS "replies",
               max("created_at") AS "newest",
               (array_agg("ref_lesson" ORDER BY "created_at" DESC)
                 FILTER (WHERE "ref_lesson" IS NOT NULL))[1] AS "lesson"
          FROM "items"
         GROUP BY "plan_id", "lesson_key", "deck_id", "deck_version_id", "slide"
      )
      SELECT k."plan_id", k."lesson_key", k."deck_id", k."deck_version_id", k."slide", k."lesson",
             k."teachers", k."topics", k."replies", extract(epoch FROM k."newest") * 1000 AS "newest_ms",
             s."name" AS "subject", sg."grade", p."title", v."meta_substrand_name" AS "substrand_name",
             d."lesson_number" AS "deck_lesson", dv."semver", count(*) OVER () AS "total"
        FROM "ranked" k
        JOIN "lesson_plans" p ON p."id" = k."plan_id"
        LEFT JOIN "subject_grades" sg ON sg."id" = p."subject_grade_id"
        LEFT JOIN "subjects" s ON s."id" = sg."subject_id"
        LEFT JOIN "lesson_bundle_versions" v ON v."id" = p."official_version_id"
        LEFT JOIN "decks" d ON d."id" = k."deck_id"
        LEFT JOIN "deck_versions" dv ON dv."id" = k."deck_version_id"
       WHERE ${subject == null ? sql`TRUE` : sql`s."id" = ${subject}`}
         AND ${grade == null ? sql`TRUE` : sql`sg."grade" = ${grade}`}
       ORDER BY ${
         by === 'teachers'
           ? sql`k."teachers" DESC, k."topics" + k."replies" DESC`
           : sql`k."topics" + k."replies" DESC, k."teachers" DESC`
       }, k."newest" DESC, k."plan_id", k."lesson_key", k."deck_id", k."deck_version_id", k."slide"
       LIMIT ${DISCUSSED_PAGE_SIZE} OFFSET ${(page - 1) * DISCUSSED_PAGE_SIZE}`),
  )
  return {
    rows: result.map((row) => ({
      item: itemOf(level, row),
      label: labelOf(level, row),
      teachers: Number(row.teachers),
      topics: Number(row.topics),
      replies: Number(row.replies),
      newestAt: Number(row.newest_ms),
    })),
    totalPages: Math.max(1, Math.ceil(Number(result[0]?.total ?? 0) / DISCUSSED_PAGE_SIZE)),
    periodName,
  }
}

/**
 * The ids of the topics `item`'s row counts: the topic refers to the item and still has a post that is
 * not redacted (the opening post or a reply), or a reply that is not redacted refers to it.
 */
export async function topicIdsAbout(payload: Payload, item: DiscussedItem): Promise<number[]> {
  const rows = rowsOf(
    await poolDb(payload).execute(sql`
      SELECT t."id" FROM "discussion_topics" t
       WHERE ${refersTo(item, 't')}
         AND (t."redacted_at" IS NULL OR EXISTS (
           SELECT 1 FROM "discussion_replies" r
            WHERE r."topic_id" = t."id" AND r."redacted_at" IS NULL))
      UNION
      SELECT r."topic_id" FROM "discussion_replies" r
       WHERE r."redacted_at" IS NULL AND ${refersTo(item, 'r')}`),
  )
  return rows.map((row) => Number(row.id))
}
