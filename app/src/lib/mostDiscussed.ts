/**
 * Most discussed (issue 1192): which lesson plans, lessons, presentations and slides the forum talks
 * about most, and the topics about one of them.
 *
 * WHAT COUNTS. A post is a topic or a reply. A topic counts toward the items it refers to, and so does
 * every reply to it. A reply with a reference of its own also counts toward that one. A post counts once
 * per item, however it got there. Redacted and withdrawn posts never count; the replies under one do.
 *
 * ⚑ A SLIDE IS ONE SLIDE IN ONE PRESENTATION VERSION. Slide numbers can change when a presentation is
 * rebuilt, so "slide 5" is never added up across versions. The other levels do add up versions: a
 * lesson plan by `refPlan`, a lesson by `refLessonKey` ({@link lessonAliases}), a presentation by
 * `refDeck`, which a post keeps when the version it refers to is deleted. A deleted version has no
 * slide rows.
 *
 * ⚑ RAW SQL, AND WHY (the Payload-first rule's documented gap). Payload has no GROUP BY, so counting
 * through it would load every post. One statement does it. It skips the collections' read rule, so
 * {@link readMostDiscussed} makes the forum's own checks first.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { staffUser } from '../access'
import { pageNumberParam } from './discussionPaging'
import { lessonKeysAt, type DocumentSnapshot } from './derivedLessonEffects'
import { POST_TAGS, type PostTag } from './discussionText'
import { firstParam } from './firstParam'
import { relId } from './relId'
import { lessonDisplayName, subjectGradeLabel } from './substrand'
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

/** Whether the counted posts' topic has been marked Handled by a Site Administrator (issue 1193). */
export const DISCUSSED_STATUSES = [
  { value: 'open', label: 'Open' },
  { value: 'handled', label: 'Handled' },
  { value: 'all', label: 'All' },
] as const
type DiscussedStatus = (typeof DISCUSSED_STATUSES)[number]['value']

export interface DiscussedView {
  level: DiscussedLevel
  by: DiscussedOrder
  period: DiscussedPeriod
  subject: number | null
  grade: number | null
  tag: PostTag | null
  status: DiscussedStatus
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
    status: optionOf(DISCUSSED_STATUSES, param('status')) ?? 'open',
    page: pageNumberParam(param('page')) ?? 1,
  }
}

export const MOST_DISCUSSED_PATH = '/discuss/most-discussed'

/** The page showing `view`, or another `path` that reads the same choices. */
export const discussedHref = (view: DiscussedView, path = MOST_DISCUSSED_PATH): string =>
  `${path}?${new URLSearchParams(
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

// ─── One lesson, two keys ──────────────────────────────────────────────────────────────────────────

export type PlanVersion = DocumentSnapshot & { plan: number }

/** Every version's lessons and keys, for the plans `which` picks: the Official first, then the newest. */
export const readPlanVersions = async (
  payload: Payload,
  which: ReturnType<typeof sql>,
): Promise<PlanVersion[]> =>
  rowsOf(
    await poolDb(payload).execute(sql`
      SELECT p."id" AS "plan",
             (SELECT json_agg(json_build_object('lessonId', l."lesson_id", 'number', l."number",
                                                'title', l."title") ORDER BY l."_order")
                FROM "lesson_bundle_versions_lessons" l WHERE l."_parent_id" = v."id") AS "lessons",
             (SELECT array_agg(k."text" ORDER BY k."order")
                FROM "lesson_bundle_versions_texts" k
               WHERE k."parent_id" = v."id" AND k."path" = 'lessonKeys') AS "lessonKeys"
        FROM "lesson_plans" p
        JOIN "lesson_bundle_versions" v ON v."lesson_plan_id" = p."id"
       WHERE ${which}
       ORDER BY (v."id" = p."official_version_id") IS TRUE DESC, v."id" DESC`),
  ) as PlanVersion[]

/** In `plan`, posts stored under `alias` are about the lesson whose key is now `key`. */
type LessonAlias = { plan: number; alias: string; key: string }

/**
 * A lesson that had no ARES ID can be given one later, even in a version already saved. Posts written
 * before that carry its local key and later ones its ARES key. As in the usage report, both keys are
 * the same lesson (`lessonKeysAt`). Every version of a plan is read, because a newer one can have a new
 * title, and so a new local key; where two disagree, the Official version wins, then the newest.
 *
 * Only plans with a post under a local key are read. One statement, for one plan or for all.
 */
async function lessonAliases(payload: Payload, plan: number | null): Promise<LessonAlias[]> {
  const versions = await readPlanVersions(
    payload,
    sql`${plan == null ? sql`TRUE` : sql`p."id" = ${plan}`}
         AND p."id" IN (
           SELECT "ref_plan_id" FROM "discussion_topics"
            WHERE "ref_lesson_key" IS NOT NULL AND "ref_lesson_key" NOT LIKE 'ares:%'
           UNION
           SELECT "ref_plan_id" FROM "discussion_replies"
            WHERE "ref_lesson_key" IS NOT NULL AND "ref_lesson_key" NOT LIKE 'ares:%')`,
  )
  const found = new Map<string, LessonAlias>()
  for (const version of versions) {
    version.lessons?.forEach((lesson, index) => {
      const [key, alias] = lessonKeysAt(version, index)
      const id = `${version.plan}:${alias}`
      if (lesson.lessonId && key && alias && alias !== key && !found.has(id)) {
        found.set(id, { plan: version.plan, alias, key })
      }
    })
  }
  return [...found.values()]
}

const aliasesFor = (payload: Payload, level: DiscussedLevel, item?: DiscussedItem) =>
  level === 'lesson'
    ? lessonAliases(payload, item?.level === 'lesson' ? item.plan : null)
    : Promise.resolve([])

/** Every key posts about this lesson are stored under. A link made before the ARES ID still works. */
function keysOfLesson(item: DiscussedItem & { level: 'lesson' }, aliases: LessonAlias[]) {
  const own = aliases.filter(({ plan }) => plan === item.plan)
  const key = own.find(({ alias }) => alias === item.lessonKey)?.key ?? item.lessonKey
  return [key, ...own.filter((row) => row.key === key).map(({ alias }) => alias)]
}

// ─── The query ─────────────────────────────────────────────────────────────────────────────────────

type PostAlias = 't' | 'r'
const alias = (name: PostAlias) => sql.raw(`"${name}"`)

/** Whether post `name` still has its text: neither redacted nor withdrawn by its author. */
const standing = (name: PostAlias) =>
  sql`${alias(name)}."redacted_at" IS NULL AND ${alias(name)}."withdrawn_at" IS NULL`

/** Whether post `name` refers to something at this level. Each column has its own index. */
function refersAt(level: DiscussedLevel, name: PostAlias) {
  const post = alias(name)
  switch (level) {
    case 'plan':
      return sql`${post}."ref_plan_id" IS NOT NULL`
    case 'lesson':
      return sql`${post}."ref_lesson_key" IS NOT NULL`
    case 'presentation':
      return sql`${post}."ref_deck_id" IS NOT NULL`
    case 'slide':
      return sql`${post}."ref_slide" IS NOT NULL`
  }
}

/** Whether post `name` refers to `item`. */
function refersTo(item: DiscussedItem, name: PostAlias, aliases: LessonAlias[]) {
  const post = alias(name)
  switch (item.level) {
    case 'plan':
      return sql`${post}."ref_plan_id" = ${item.plan}`
    case 'lesson':
      return sql`(${post}."ref_plan_id" = ${item.plan} AND ${post}."ref_lesson_key" IN (${sql.join(
        keysOfLesson(item, aliases).map((key) => sql`${key}`),
        sql`, `,
      )}))`
    case 'presentation':
      return sql`${post}."ref_deck_id" = ${item.deck}`
    case 'slide':
      return sql`(${post}."ref_deck_version_id" = ${item.deckVersion} AND ${post}."ref_slide" = ${item.slide})`
  }
}

/** What a post refers to, carried by every mention of it. */
const references = (name: PostAlias) => {
  const post = alias(name)
  return sql`${post}."ref_plan_id", ${post}."ref_deck_id", ${post}."ref_deck_version_id",
    ${post}."ref_lesson", ${post}."ref_slide", ${post}."ref_lesson_key"`
}

export interface DiscussedRow {
  item: DiscussedItem
  /**
   * The first reply that names the item, when the row counts only such replies and they are all in one
   * discussion; else null.
   */
  reply: { topic: number; seq: number } | null
  /** "Biology · Grade 10 · Cell Structure · Lesson 3 · Slide 5 · v1.0.2". */
  label: string
  teachers: number
  topics: number
  replies: number
  /** When the newest counted post was written, in milliseconds. */
  newestAt: number
  subject: string | null
  grade: number | null
  plan: { id: number; name: string; unitId: string | null }
  /** The lesson number in the label; null at the lesson plan level. */
  lessonNumber: number | null
  /**
   * The different lesson keys the counted posts recorded (`refLessonKey`), with a null for a post that
   * recorded none.
   */
  lessonKeys: (string | null)[]
  /** The presentation's title, at the presentation and slide levels. */
  presentation: string | null
  /** "v1.0.2", "v1.0.0 (rebuild 1)": the presentation version, at the slide level. */
  version: string | null
  /** How many of the counted posts have each tag. */
  tags: Record<PostTag, number>
}

const DISCUSSED_PAGE_SIZE = 50
const NO_TERM_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

/** When the period starts, when it stops counting (null: no limit), and its name for the page. */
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
  const at = termAt(await readTermsInUse(payload), today)
  if (at.status === 'not-set') {
    return {
      from: new Date(now.getTime() - NO_TERM_DAYS * DAY_MS).toISOString(),
      before: null,
      periodName: `the last ${NO_TERM_DAYS} days (no term dates are set)`,
    }
  }
  // During a holiday this is the term that has just ended, from its first day up to now, so posts
  // written in the holiday count and a post dated later does not. A running term ends at its last day.
  if (at.status === 'holiday') {
    return {
      from: startOf(at.term.start),
      before: now.toISOString(),
      periodName: `${at.term.label} and the holiday after it`,
    }
  }
  return {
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

const textOrNull = (value: unknown) => (value == null ? null : String(value))
const numberOrNull = (value: unknown) => (value == null ? null : Number(value))

function rowOf(level: DiscussedLevel, row: Record<string, unknown>): DiscussedRow {
  const subject = textOrNull(row.subject)
  const grade = numberOrNull(row.grade)
  const name = lessonDisplayName(row.substrand_name as string | null, row.title as string | null)
  const lessonNumber = level === 'plan' ? null : numberOrNull(row.lesson ?? row.deck_lesson)
  // A replaced presentation starts again at v1.0.0 (`fields/versionRound.ts`), so a version after a
  // replacement says which one.
  const version =
    row.semver == null
      ? null
      : `v${row.semver}${Number(row.round) > 1 ? ` (rebuild ${Number(row.round) - 1})` : ''}`
  return {
    item: itemOf(level, row),
    reply:
      row.reply_topic == null
        ? null
        : { topic: Number(row.reply_topic), seq: Number(row.reply_seq) },
    label: [
      subject == null || grade == null ? subject : subjectGradeLabel(subject, grade),
      name,
      lessonNumber == null
        ? null
        : `Lesson ${lessonNumber}${level === 'presentation' ? ' presentation' : ''}`,
      level === 'slide' ? `Slide ${Number(row.slide)}` : null,
      version,
    ]
      .filter(Boolean)
      .join(' · '),
    teachers: Number(row.teachers),
    topics: Number(row.topics),
    replies: Number(row.replies),
    newestAt: Number(row.newest_ms),
    subject,
    grade,
    plan: { id: Number(row.plan_id), name, unitId: textOrNull(row.unit_id) },
    lessonNumber,
    lessonKeys: (row.lesson_keys ?? []) as (string | null)[],
    presentation: textOrNull(row.deck_title),
    version,
    tags: Object.fromEntries(
      POST_TAGS.map(({ value }) => [value, Number(row[`tag_${value}`])]),
    ) as Record<PostTag, number>,
  }
}

/**
 * One page of the most discussed items at `view.level`, or null when the forum is off or the caller is
 * not staff. Off means off for the Site Administrator too, as for title search: moderating needs the
 * posts, not the counts. `item` narrows the count to that one item, for its name above its topics.
 *
 * The period and tag filters choose which posts count, each by its own date and tags: a reply tagged
 * "Mistake" counts under that tag whatever its topic is tagged, and an untagged reply never does. The
 * status filter goes by the topic: Open counts the topics not marked Handled, and every reply in them.
 *
 * A page past the end shows the last page, so a list that got shorter never looks empty. `everyRow`
 * reads the whole list instead of a page of it (the CSV file).
 *
 * One statement, and one more at the lesson level ({@link lessonAliases}).
 */
export async function readMostDiscussed(
  payload: Payload,
  user: unknown,
  view: DiscussedView,
  {
    item,
    now = new Date(),
    everyRow = false,
  }: { item?: DiscussedItem; now?: Date; everyRow?: boolean } = {},
): Promise<{
  rows: DiscussedRow[]
  page: number
  totalPages: number
  periodName: string
} | null> {
  if (!staffUser(user) || !(await systemFlagsForRender(payload)).forumEnabled) return null
  const { level, by, subject, grade, tag, status, page } = view
  const { from, before, periodName } = await periodRange(payload, view.period, now)

  const aliases = await aliasesFor(payload, level, item)

  /** The post that made the reference. */
  const refers = (name: PostAlias) => (item ? refersTo(item, name, aliases) : refersAt(level, name))
  /** The post being counted: still readable, written in the period, and with the tag. */
  const counted = (name: PostAlias) => {
    const tags = sql.raw(name === 't' ? '"discussion_topics_tags"' : '"discussion_replies_tags"')
    const tagged = tag
      ? sql` AND EXISTS (SELECT 1 FROM ${tags} g
               WHERE g."parent_id" = ${alias(name)}."id" AND g."value" = ${tag})`
      : sql``
    return sql`${standing(name)}${
      from ? sql` AND ${alias(name)}."created_at" >= ${from}::timestamptz` : sql``
    }${before ? sql` AND ${alias(name)}."created_at" < ${before}::timestamptz` : sql``}${tagged}`
  }
  /** The topic a post is in, which every branch below calls `t`. */
  const inStatus =
    status === 'all'
      ? sql`TRUE`
      : status === 'handled'
        ? sql`t."handled_at" IS NOT NULL`
        : sql`t."handled_at" IS NULL`
  const ofDeck = level === 'presentation' || level === 'slide'

  const result = rowsOf(
    await poolDb(payload).execute(sql`
      WITH "mentions" AS (
        SELECT 'topic' AS "kind", t."id" AS "post", t."author_id", t."created_at", ${references('t')},
               NULL::integer AS "reply_topic", NULL::numeric AS "reply_seq"
          FROM "discussion_topics" t
         WHERE ${counted('t')} AND ${refers('t')} AND ${inStatus}
        UNION ALL
        SELECT 'reply', r."id", r."author_id", r."created_at", ${references('t')}, NULL, NULL
          FROM "discussion_replies" r
          JOIN "discussion_topics" t ON t."id" = r."topic_id"
         WHERE ${counted('r')} AND ${refers('t')} AND ${inStatus}
        UNION ALL
        SELECT 'reply', r."id", r."author_id", r."created_at", ${references('r')},
               r."topic_id", r."seq"
          FROM "discussion_replies" r
          JOIN "discussion_topics" t ON t."id" = r."topic_id"
         WHERE ${counted('r')} AND ${refers('r')} AND ${inStatus}
      ),
      "items" AS (
        SELECT m."kind", m."post", m."author_id", m."created_at", m."ref_lesson", m."ref_lesson_key",
               m."ref_plan_id" AS "plan_id", m."reply_topic", m."reply_seq",
               ARRAY(
                 SELECT g."value"::text FROM "discussion_topics_tags" g
                  WHERE m."kind" = 'topic' AND g."parent_id" = m."post"
                 UNION ALL
                 SELECT g."value"::text FROM "discussion_replies_tags" g
                  WHERE m."kind" = 'reply' AND g."parent_id" = m."post") AS "tags",
               ${
                 level !== 'lesson'
                   ? sql`NULL::varchar`
                   : aliases.length
                     ? sql`COALESCE(a."key", m."ref_lesson_key")`
                     : sql`m."ref_lesson_key"`
               } AS "lesson_key",
               ${ofDeck ? sql`m."ref_deck_id"` : sql`NULL::integer`} AS "deck_id",
               ${level === 'slide' ? sql`m."ref_deck_version_id"` : sql`NULL::integer`} AS "deck_version_id",
               ${level === 'slide' ? sql`m."ref_slide"` : sql`NULL::numeric`} AS "slide"
          FROM "mentions" m
          ${
            aliases.length
              ? sql`LEFT JOIN (VALUES ${sql.join(
                  aliases.map(
                    (row) =>
                      sql`(${row.plan}::integer, ${row.alias}::varchar, ${row.key}::varchar)`,
                  ),
                  sql`, `,
                )}) AS a("plan_id", "alias", "key")
                  ON a."plan_id" = m."ref_plan_id" AND a."alias" = m."ref_lesson_key"`
              : sql``
          }
      ),
      "ranked" AS (
        SELECT "plan_id", "lesson_key", "deck_id", "deck_version_id", "slide",
               count(DISTINCT "author_id") AS "teachers",
               count(DISTINCT "post") FILTER (WHERE "kind" = 'topic') AS "topics",
               count(DISTINCT "post") FILTER (WHERE "kind" = 'reply') AS "replies",
               ${sql.join(
                 POST_TAGS.map(
                   ({ value }) =>
                     sql`count(DISTINCT ("kind", "post")) FILTER (WHERE ${sql.raw(`'${value}'`)} = ANY("tags"))
                           AS ${sql.raw(`"tag_${value}"`)}`,
                 ),
                 sql`, `,
               )},
               array_agg(DISTINCT "ref_lesson_key") AS "lesson_keys",
               CASE WHEN count("reply_topic") = count(*) AND count(DISTINCT "reply_topic") = 1
                    THEN min("reply_topic") END AS "reply_topic",
               min("reply_seq") AS "reply_seq",
               max("created_at") AS "newest",
               (array_agg("ref_lesson" ORDER BY "created_at" DESC)
                 FILTER (WHERE "ref_lesson" IS NOT NULL))[1] AS "lesson"
          FROM "items"
         GROUP BY "plan_id", "lesson_key", "deck_id", "deck_version_id", "slide"
      ),
      "listed" AS (
      SELECT k."plan_id", k."lesson_key", k."deck_id", k."deck_version_id", k."slide", k."lesson", k."lesson_keys",
             k."teachers", k."topics", k."replies", k."newest",
             k."reply_topic", k."reply_seq",
             ${sql.raw(POST_TAGS.map(({ value }) => `k."tag_${value}"`).join(', '))},
             s."name" AS "subject", sg."grade", p."title", v."meta_substrand_name" AS "substrand_name",
             p."ares_unit_id" AS "unit_id", d."title" AS "deck_title", d."lesson_number" AS "deck_lesson",
             dv."semver", dv."round"
        FROM "ranked" k
        JOIN "lesson_plans" p ON p."id" = k."plan_id"
        LEFT JOIN "subject_grades" sg ON sg."id" = p."subject_grade_id"
        LEFT JOIN "subjects" s ON s."id" = sg."subject_id"
        LEFT JOIN "lesson_bundle_versions" v ON v."id" = p."official_version_id"
        LEFT JOIN "decks" d ON d."id" = k."deck_id"
        ${
          // A slide of a deleted version belongs to no version now, so it is not a row.
          level === 'slide' ? sql`JOIN` : sql`LEFT JOIN`
        } "deck_versions" dv ON dv."id" = k."deck_version_id"
       WHERE ${subject == null ? sql`TRUE` : sql`s."id" = ${subject}`}
         AND ${grade == null ? sql`TRUE` : sql`sg."grade" = ${grade}`}
      )
      SELECT k.*, extract(epoch FROM k."newest") * 1000 AS "newest_ms", count(*) OVER () AS "total"
        FROM "listed" k
       ORDER BY ${
         by === 'teachers'
           ? sql`k."teachers" DESC, k."topics" + k."replies" DESC`
           : sql`k."topics" + k."replies" DESC, k."teachers" DESC`
       }, k."newest" DESC, k."plan_id", k."lesson_key", k."deck_id", k."deck_version_id", k."slide"
       ${
         everyRow
           ? sql``
           : sql`LIMIT ${DISCUSSED_PAGE_SIZE} OFFSET (
         SELECT LEAST(${page - 1}::bigint, GREATEST(count(*) - 1, 0) / ${DISCUSSED_PAGE_SIZE}::bigint)
                * ${DISCUSSED_PAGE_SIZE}::bigint
           FROM "listed")`
       }`),
  )
  const totalPages = Math.max(1, Math.ceil(Number(result[0]?.total ?? 0) / DISCUSSED_PAGE_SIZE))
  return {
    rows: result.map((row) => rowOf(level, row)),
    page: Math.min(page, totalPages),
    totalPages,
    periodName,
  }
}

/**
 * The ids of the topics `item`'s row counts: the topic refers to the item and still has a post that
 * counts (the opening post or a reply; see {@link standing}), or a reply that counts refers to it.
 */
export async function topicIdsAbout(payload: Payload, item: DiscussedItem): Promise<number[]> {
  const aliases = await aliasesFor(payload, item.level, item)
  const rows = rowsOf(
    await poolDb(payload).execute(sql`
      SELECT t."id" FROM "discussion_topics" t
       WHERE ${refersTo(item, 't', aliases)}
         AND ((${standing('t')}) OR EXISTS (
           SELECT 1 FROM "discussion_replies" r
            WHERE r."topic_id" = t."id" AND ${standing('r')}))
      UNION
      SELECT r."topic_id" FROM "discussion_replies" r
       WHERE ${standing('r')} AND ${refersTo(item, 'r', aliases)}`),
  )
  return rows.map((row) => Number(row.id))
}
