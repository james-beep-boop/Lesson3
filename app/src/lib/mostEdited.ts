/**
 * Most edited (issue 1295): which slides teachers changed most when they saved a new version.
 *
 * WHAT COUNTS. An edit is one saved version that changed the slide (`fields/savedChange.ts`). Only a
 * save by a person has those fields, so an ARES upload never counts. Notes for later never count
 * either. A reason's note is never here: only the readers of its version see it.
 *
 * ⚑ SLIDE NUMBERS ARE COMPARED ONLY WITHIN ONE RELEASE. ARES can add or remove slides in a new release,
 * so the same number can then be another slide. A row is one presentation, one `releaseBase`, one slide.
 *
 * ⚑ RAW SQL, AND WHY (the Payload-first rule's documented gap). Payload has no GROUP BY, so counting
 * through it would load every version. One statement does it. It skips the versions' read rule on
 * purpose: everyone signed in may see the counts, but only a reader of the versions gets a link to them.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { isEditorFor, isSiteAdmin, staffUser } from '../access'
import {
  COUNTED_PERIODS,
  inPeriod,
  numberOrNull,
  onePage,
  optionParam,
  pageOf,
  periodRange,
  planOf,
  rowLabel,
  tagCounts,
  tagsOf,
  textOrNull,
  versionText,
  type CountedPeriod,
  type SearchParams,
} from './countedLists'
import { pageNumberParam } from './discussionPaging'
import { POST_TAGS, type PostTag } from './discussionText'
import { firstParam } from './firstParam'
import { relId } from './relId'
import { releaseKeyOf } from './savedChange'
import { poolDb, rowsOf } from './txDb'
import { deckSeries, type VersionSeries } from './versionSeries'

export const MOST_EDITED_PATH = '/discuss/most-edited'
const EDITED_VERSIONS_PATH = `${MOST_EDITED_PATH}/versions`

export const EDITED_ORDERS = [
  { value: 'teachers', label: 'Different teachers' },
  { value: 'edits', label: 'Total edits' },
] as const

export interface EditedView {
  by: (typeof EDITED_ORDERS)[number]['value']
  period: CountedPeriod
  subject: number | null
  grade: number | null
  tag: PostTag | null
  page: number
}

export const editedView = (params: SearchParams): EditedView => ({
  by: optionParam(params, 'by', EDITED_ORDERS) ?? 'teachers',
  period: optionParam(params, 'period', COUNTED_PERIODS) ?? 'term',
  subject: relId(firstParam(params.subject)),
  grade: relId(firstParam(params.grade)),
  tag: optionParam(params, 'tag', POST_TAGS) ?? null,
  page: pageNumberParam(firstParam(params.page)) ?? 1,
})

/** One section of the page: the parts of one kind of document, and where their changes are recorded. */
export interface EditedSection {
  /** What the page calls the parts, and one of them. */
  heading: string
  part: string
  series: VersionSeries
  /** The list of changed parts, `savedChangeFields`' `changedParts`. */
  changed: string
  /** The series' parents, each with its lesson plan (`id`, `plan_id`, `lesson`, `lesson_key`,
   *  `substrand_id`, `name`). */
  parents: ReturnType<typeof sql>
}

export const EDITED_SLIDES: EditedSection = {
  heading: 'Slides',
  part: 'Slide',
  series: deckSeries,
  changed: 'changedSlides',
  parents: sql`SELECT "id", "lesson_plan_id" AS "plan_id", "lesson_number" AS "lesson", "lesson_key",
                      "substrand_id", "title" AS "name" FROM "decks"`,
}

/** One row: the presentation, the ARES version its edits are based on, and the slide. */
interface EditedItem {
  parent: number
  release: number
  part: number
}

/** The page listing the versions that changed `item`. */
const editedVersionsHref = ({ parent, release, part }: EditedItem): string =>
  `${EDITED_VERSIONS_PATH}?${new URLSearchParams({
    presentation: String(parent),
    release: String(release),
    slide: String(part),
  })}`

export interface EditedRow {
  item: EditedItem
  /** "Biology · Grade 10 · Cell Structure · Lesson 3 · Slide 5 · v1.0.0", the version being the release. */
  label: string
  /** The versions behind the row, for a caller who can read them; else null. */
  href: string | null
  teachers: number
  edits: number
  /** How many of the edits have each reason. */
  tags: Record<PostTag, number>
  /** When the newest edit was saved, in milliseconds. */
  newestAt: number
  subject: string | null
  grade: number | null
  plan: { id: number; name: string; unitId: string | null }
  /** Where the presentation is attached. One from before lesson keys has only the number. */
  lesson: { number: number | null; key: string | null; substrandId: string | null }
  presentation: string | null
  /**
   * The release's worldwide key, for a sheet that joins several schools: its fingerprint, the same
   * wherever the same file was uploaded. Version numbers are each school's own. An import from before
   * fingerprints has its own `uid`, which no other school has.
   */
  release: string | null
}

function rowOf(section: EditedSection, user: unknown, row: Record<string, unknown>): EditedRow {
  const { names, ...plan } = planOf(row)
  const item = { parent: Number(row.parent), release: Number(row.release), part: Number(row.part) }
  const lesson = {
    number: numberOrNull(row.lesson),
    key: textOrNull(row.lesson_key),
    substrandId: textOrNull(row.substrand_id),
  }
  const version = versionText(row)
  const caller = staffUser(user)
  // `versionReadAccess`: only a Site Administrator can read a replaced version.
  const readable =
    isSiteAdmin(caller) ||
    (Boolean(row.current) && isEditorFor(caller, numberOrNull(row.subject_grade) ?? undefined))
  return {
    item,
    label: rowLabel([
      ...names,
      lesson.number == null ? null : `Lesson ${lesson.number}`,
      `${section.part} ${item.part}`,
      version,
    ]),
    href: readable ? editedVersionsHref(item) : null,
    teachers: Number(row.teachers),
    edits: Number(row.edits),
    tags: tagsOf(row),
    newestAt: Number(row.newest_ms),
    ...plan,
    lesson,
    presentation: textOrNull(row.name),
    release:
      textOrNull(row.release_fingerprint) ?? releaseKeyOf(row.lineage_keys as string[] | null),
  }
}

/**
 * One page of the most edited parts in `section`, or null when the caller is not staff. The forum's
 * switch does not matter here: these are edits, not posts. `item` narrows it to one row, for its name.
 *
 * The period goes by when the version was saved, and the tag by the reason it was saved with.
 */
export async function readMostEdited(
  payload: Payload,
  user: unknown,
  section: EditedSection,
  view: EditedView,
  {
    item,
    now = new Date(),
    everyRow = false,
  }: { item?: EditedItem; now?: Date; everyRow?: boolean } = {},
): Promise<{
  rows: EditedRow[]
  page: number
  totalPages: number
  total: number
  periodName: string
} | null> {
  if (!staffUser(user)) return null
  const { by, subject, grade, tag, page } = view
  const period = await periodRange(payload, view.period, now)
  const { series, changed, parents } = section
  const versions = sql.identifier(series.versionsTable)
  const parentId = sql`v.${sql.identifier(series.parentColumn)}`

  const rows = rowsOf(
    await poolDb(payload).execute(sql`
      WITH "edits" AS (
        SELECT v."id", ${parentId} AS "parent", v."release_base" AS "release", n."number" AS "part",
               v."author_id", v."created_at", v."replaced_at",
               ARRAY(SELECT g."value"::text FROM ${sql.identifier(`${series.versionsTable}_change_tags`)} g
                      WHERE g."parent_id" = v."id") AS "tags"
          FROM ${versions} v
          JOIN ${sql.identifier(`${series.versionsTable}_numbers`)} n
            ON n."parent_id" = v."id" AND n."path" = ${changed}
         WHERE v."release_base" IS NOT NULL AND ${inPeriod(sql`v."created_at"`, period)}
           AND ${
             item
               ? sql`${parentId} = ${item.parent} AND v."release_base" = ${item.release}
                     AND n."number" = ${item.part}`
               : sql`TRUE`
           }
      ),
      "ranked" AS (
        SELECT "parent", "release", "part",
               count(DISTINCT "author_id") AS "teachers", count(*) AS "edits",
               ${tagCounts(sql`*`)},
               max("id") AS "version", max("created_at") AS "newest", bool_or("replaced_at" IS NULL) AS "current"
          FROM "edits"
         WHERE ${tag ? sql`${tag} = ANY("tags")` : sql`TRUE`}
         GROUP BY "parent", "release", "part"
      ),
      "listed" AS (
        SELECT k.*, d."plan_id", d."lesson", d."lesson_key", d."substrand_id", d."name",
               s."name" AS "subject", sg."id" AS "subject_grade", sg."grade", p."title",
               o."meta_substrand_name" AS "substrand_name", p."ares_unit_id" AS "unit_id",
               b."semver", b."round", b."release_fingerprint"
          FROM "ranked" k
          JOIN (${parents}) d ON d."id" = k."parent"
          JOIN "lesson_plans" p ON p."id" = d."plan_id"
          LEFT JOIN "subject_grades" sg ON sg."id" = p."subject_grade_id"
          LEFT JOIN "subjects" s ON s."id" = sg."subject_id"
          LEFT JOIN "lesson_bundle_versions" o ON o."id" = p."official_version_id"
          LEFT JOIN ${versions} b ON b."id" = k."release"
         WHERE ${subject == null ? sql`TRUE` : sql`s."id" = ${subject}`}
           AND ${grade == null ? sql`TRUE` : sql`sg."grade" = ${grade}`}
      )
      SELECT k.*, extract(epoch FROM k."newest") * 1000 AS "newest_ms", count(*) OVER () AS "total",
             CASE WHEN k."release_fingerprint" IS NULL THEN ARRAY(
               SELECT t."text" FROM ${sql.identifier(`${series.versionsTable}_texts`)} t
                WHERE t."parent_id" = k."version" AND t."path" = 'lineageKeys'
                ORDER BY t."order") END AS "lineage_keys"
        FROM "listed" k
       ORDER BY ${
         by === 'teachers'
           ? sql`k."teachers" DESC, k."edits" DESC`
           : sql`k."edits" DESC, k."teachers" DESC`
       }, k."newest" DESC, k."parent", k."release" DESC, k."part"
       ${onePage(everyRow ? null : page)}`),
  )
  return {
    rows: rows.map((row) => rowOf(section, user, row)),
    ...pageOf(rows, page),
    periodName: period.periodName,
  }
}
