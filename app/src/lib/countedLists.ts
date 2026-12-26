/**
 * What Most discussed (`mostDiscussed.ts`) and Most edited (`mostEdited.ts`) share: the choices in the
 * page's URL, the period, one page of the counted rows, and the name of a row.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { POST_TAGS, type PostTag } from './discussionText'
import { firstParam } from './firstParam'
import { lessonDisplayName, subjectGradeLabel } from './substrand'
import { nairobiDay, readTermsInUse, termAt } from './termDates'

// ─── The view: what the page's URL asks for ────────────────────────────────────────────────────────

export const COUNTED_PERIODS = [
  { value: 'term', label: 'This term' },
  { value: 'year', label: 'This year' },
  { value: 'all', label: 'All time' },
] as const
export type CountedPeriod = (typeof COUNTED_PERIODS)[number]['value']

export type SearchParams = Record<string, string | string[] | undefined>

/** The option `params` names, or undefined: a hand-typed value never reaches the query. */
export const optionParam = <T extends string>(
  params: SearchParams,
  name: string,
  options: readonly { value: T }[],
): T | undefined => {
  const raw = firstParam(params[name])
  return options.find(({ value }) => value === raw)?.value
}

/** The page at `path` showing `view`. */
export const viewHref = (path: string, view: object): string =>
  `${path}?${new URLSearchParams(
    Object.entries(view).flatMap(([name, value]) => (value == null ? [] : [[name, String(value)]])),
  )}`

// ─── The period ────────────────────────────────────────────────────────────────────────────────────

const NO_TERM_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

/** When the period starts, when it stops counting (null: no limit), and its name for the page. */
export async function periodRange(
  payload: Payload,
  period: CountedPeriod,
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

// ─── The query ─────────────────────────────────────────────────────────────────────────────────────

/** Whether `createdAt`, a column, is in the period. */
export const inPeriod = (
  createdAt: ReturnType<typeof sql>,
  { from, before }: { from: string | null; before: string | null },
) =>
  sql`${from ? sql`${createdAt} >= ${from}::timestamptz` : sql`TRUE`} AND ${
    before ? sql`${createdAt} < ${before}::timestamptz` : sql`TRUE`
  }`

/** One column for each tag, `tag_mistake` and so on: how many of `counted` have it in their `tags`. */
export const tagCounts = (counted: ReturnType<typeof sql>) =>
  sql.join(
    POST_TAGS.map(
      ({ value }) => sql`count(${counted}) FILTER (WHERE ${sql.raw(`'${value}'`)} = ANY("tags"))
        AS ${sql.raw(`"tag_${value}"`)}`,
    ),
    sql`, `,
  )

/** What {@link tagCounts} counted, from one row. */
export const tagsOf = (row: Record<string, unknown>) =>
  Object.fromEntries(POST_TAGS.map(({ value }) => [value, Number(row[`tag_${value}`])])) as Record<
    PostTag,
    number
  >

const PAGE_SIZE = 50

/** The end of a statement whose rows are in "listed": one page of them, or all when `page` is null. */
export const onePage = (page: number | null) =>
  page == null
    ? sql``
    : // A page past the end shows the last page, so a list that got shorter never looks empty.
      sql`LIMIT ${PAGE_SIZE} OFFSET (
         SELECT LEAST(${page - 1}::bigint, GREATEST(count(*) - 1, 0) / ${PAGE_SIZE}::bigint)
                * ${PAGE_SIZE}::bigint
           FROM "listed")`

/** The page {@link onePage} showed, from the `total` each of its rows carries. */
export function pageOf(rows: Record<string, unknown>[], asked: number) {
  const total = Number(rows[0]?.total ?? 0)
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  return { total, totalPages, page: Math.min(asked, totalPages) }
}

// ─── The row ───────────────────────────────────────────────────────────────────────────────────────

export const textOrNull = (value: unknown) => (value == null ? null : String(value))
export const numberOrNull = (value: unknown) => (value == null ? null : Number(value))

/**
 * "v1.0.2", or "v1.0.0 (rebuild 1)": a replaced presentation starts again at v1.0.0
 * (`fields/versionRound.ts`), so a version after a replacement says which one.
 */
export const versionText = (row: Record<string, unknown>): string | null =>
  row.semver == null
    ? null
    : `v${row.semver}${Number(row.round) > 1 ? ` (rebuild ${Number(row.round) - 1})` : ''}`

/** The lesson plan a row is in, and the start of its name: "Biology · Grade 10", "Cell Structure". */
export function planOf(row: Record<string, unknown>) {
  const subject = textOrNull(row.subject)
  const grade = numberOrNull(row.grade)
  const name = lessonDisplayName(row.substrand_name as string | null, row.title as string | null)
  return {
    subject,
    grade,
    plan: { id: Number(row.plan_id), name, unitId: textOrNull(row.unit_id) },
    names: [subject == null || grade == null ? subject : subjectGradeLabel(subject, grade), name],
  }
}

/** The parts of a row's name in one line, without those it does not have. */
export const rowLabel = (parts: (string | null)[]) => parts.filter(Boolean).join(' · ')
