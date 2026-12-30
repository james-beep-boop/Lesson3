/**
 * Most edited (issues 1295 and 1296): which slides, and which parts of a lesson plan, teachers changed
 * most when they saved a new version.
 *
 * WHAT COUNTS. An edit is one saved version that changed the part (`fields/savedChange.ts`). Only a
 * save by a person has those fields, so an ARES upload never counts. Notes for later never count
 * either. A reason's note is never here: only the readers of its version see it.
 *
 * ⚑ SLIDE NUMBERS ARE COMPARED ONLY WITHIN ONE RELEASE. ARES can add or remove slides in a new release,
 * so the same number can then be another slide. A row is one presentation, one `releaseBase`, one slide.
 * A lesson plan's rows are kept apart by release too, so a sheet shows whether a new one fixed the part.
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
  viewHref,
  type CountedPeriod,
  type SearchParams,
} from './countedLists'
import { pageNumberParam } from './discussionPaging'
import { POST_TAGS, type PostTag } from './discussionText'
import { firstParam } from './firstParam'
import { joinAliases, lessonAliases } from './mostDiscussed'
import { planPartName } from './planChange'
import { isPhase } from '../fields/phases'
import { relId } from './relId'
import { releaseKeyOf } from './savedChange'
import { poolDb, rowsOf } from './txDb'
import { deckSeries, planSeries, type VersionSeries } from './versionSeries'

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
  /** Each section has its own pages. */
  page: number
  plansPage: number
}

export const editedView = (params: SearchParams): EditedView => ({
  by: optionParam(params, 'by', EDITED_ORDERS) ?? 'teachers',
  period: optionParam(params, 'period', COUNTED_PERIODS) ?? 'term',
  subject: relId(firstParam(params.subject)),
  grade: relId(firstParam(params.grade)),
  tag: optionParam(params, 'tag', POST_TAGS) ?? null,
  page: pageNumberParam(firstParam(params.page)) ?? 1,
  plansPage: pageNumberParam(firstParam(params.plansPage)) ?? 1,
})

type Sql = ReturnType<typeof sql>

/** One section of the page: the parts of one kind of document, and where their changes are recorded. */
export interface EditedSection {
  heading: string
  /** The table's first column, and one part in a sentence. */
  column: string
  noun: string
  /** The line under the table, after how many rows it shows. */
  explains: string
  /** Its page number in the view. */
  page: 'page' | 'plansPage'
  series: VersionSeries
  /** Each changed part of each version: "version", "part", and its "lesson_key" and "lesson" number
   *  when the part itself is in a lesson. */
  changes: Sql
  /** The lesson plans whose changes can name a lesson by a key it had before its ARES ID. */
  localKeys: Sql | null
  /** The series' parents, each with its lesson plan (`id`, `plan_id`, `lesson`, `lesson_key`,
   *  `substrand_id`, `name`). */
  parents: Sql
  /** The names of a row's parent and part in the address of its versions. */
  params: { parent: string; part: string }
  /** A part from the address or the database, or null. */
  readPart: (value: unknown) => EditedItem['part'] | null
  partName: (part: EditedItem['part']) => string
  /** The part's columns in the CSV file. */
  csv: (part: EditedItem['part']) => { level: string; slide?: number | string; part?: string }
}

export const EDITED_SLIDES: EditedSection = {
  heading: 'Slides',
  column: 'Slide',
  noun: 'slide',
  explains: 'A slide counts once for each saved version that changed it.',
  page: 'page',
  series: deckSeries,
  changes: sql`SELECT "parent_id" AS "version", "number" AS "part", NULL::varchar AS "lesson_key",
                      NULL::numeric AS "lesson"
                 FROM "deck_versions_numbers" WHERE "path" = 'changedSlides'`,
  localKeys: null,
  parents: sql`SELECT "id", "lesson_plan_id" AS "plan_id", "lesson_number" AS "lesson", "lesson_key",
                      "substrand_id", "title" AS "name" FROM "decks"`,
  params: { parent: 'presentation', part: 'slide' },
  readPart: relId,
  partName: (part) => `Slide ${part}`,
  csv: (part) => ({ level: 'Slide', slide: part }),
}

export const EDITED_PLAN_PARTS: EditedSection = {
  heading: 'Lesson plans',
  column: 'Part of a lesson plan',
  noun: 'section',
  explains: 'Each lesson phase, the final explanation and the summary table count separately.',
  page: 'plansPage',
  series: planSeries,
  changes: sql`SELECT "_parent_id" AS "version", "part", "lesson_key", "lesson_number" AS "lesson"
                 FROM "lesson_bundle_versions_changed_parts"`,
  localKeys: sql`p."id" IN (
    SELECT v."lesson_plan_id" FROM "lesson_bundle_versions" v
      JOIN "lesson_bundle_versions_changed_parts" c ON c."_parent_id" = v."id"
     WHERE c."lesson_key" NOT LIKE 'ares:%')`,
  parents: sql`SELECT "id", "id" AS "plan_id", NULL::numeric AS "lesson", NULL::varchar AS "lesson_key",
                      NULL::varchar AS "substrand_id", NULL::varchar AS "name" FROM "lesson_plans"`,
  params: { parent: 'plan', part: 'part' },
  readPart: (value) => textOrNull(value) || null,
  partName: (part) => planPartName(String(part)),
  csv: (part) => ({
    level: isPhase(part) ? 'phase' : 'plan part',
    part: planPartName(String(part)),
  }),
}

/** One row: the document, the ARES version its edits are based on, and the part. */
interface EditedItem {
  parent: number
  release: number
  /** The key of the lesson the part is in; null for a slide and for a part of the plan itself. */
  lesson: string | null
  part: number | string
}

/** The page listing the versions that changed `item`. */
const editedVersionsHref = (
  { params }: EditedSection,
  { parent, release, lesson, part }: EditedItem,
): string =>
  viewHref(EDITED_VERSIONS_PATH, {
    [params.parent]: parent,
    release,
    lesson,
    [params.part]: part,
  })

/** The row an address of {@link editedVersionsHref} is about, or null. */
export function editedItem(
  params: SearchParams,
): { section: EditedSection; item: EditedItem } | null {
  const section = params.plan == null ? EDITED_SLIDES : EDITED_PLAN_PARTS
  const parent = relId(firstParam(params[section.params.parent]))
  const release = relId(firstParam(params.release))
  const part = section.readPart(firstParam(params[section.params.part]))
  if (parent == null || release == null || part == null) return null
  return {
    section,
    item: { parent, release, lesson: firstParam(params.lesson) || null, part },
  }
}

export interface EditedRow {
  item: EditedItem
  /** "Biology · Grade 10 · Cell Structure · Lesson 3 · Slide 5 · v1.0.0", the version being the release.
   *  A lesson plan's row has "Explain Phase" or "Final explanation" in place of the slide. */
  label: string
  /** The page of the versions behind the row, for a caller who can read them; else null. */
  href: string | null
  /** The ids of those versions. */
  versions: number[]
  teachers: number
  edits: number
  /** How many of the edits have each reason. */
  tags: Record<PostTag, number>
  /** When the newest edit was saved, in milliseconds. */
  newestAt: number
  subject: string | null
  grade: number | null
  plan: { id: number; name: string; unitId: string | null }
  /** The lesson the part is in, or where the presentation is attached. One attached before lesson keys
   *  has only the number, and a part of the plan itself has neither. */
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
  const item = {
    parent: Number(row.parent),
    release: Number(row.release),
    lesson: textOrNull(row.part_lesson_key),
    part: section.readPart(row.part)!,
  }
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
      section.partName(item.part),
      version,
    ]),
    href: readable ? editedVersionsHref(section, item) : null,
    versions: (row.versions ?? []) as number[],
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
 * The period goes by when the version was saved, and the tag by the reason it was saved with. A lesson's
 * number is the one it had in the newest version counted. One statement, and one more for lesson plans
 * (`lessonAliases`).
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
  const { by, subject, grade, tag } = view
  const page = view[section.page]
  const { series, changes, localKeys, parents } = section
  const [period, aliases] = await Promise.all([
    periodRange(payload, view.period, now),
    localKeys
      ? lessonAliases(
          payload,
          // A lesson plan's row is about that one plan.
          item ? sql`p."id" = ${item.parent} AND ${localKeys}` : localKeys,
        )
      : [],
  ])
  const versions = sql.identifier(series.versionsTable)
  const parentId = sql`v.${sql.identifier(series.parentColumn)}`
  const lessonKey = sql`COALESCE(a."key", n."lesson_key")`

  const rows = rowsOf(
    await poolDb(payload).execute(sql`
      WITH "edits" AS (
        SELECT v."id", ${parentId} AS "parent", v."release_base" AS "release", n."part",
               ${lessonKey} AS "part_lesson_key", n."lesson", v."author_id", v."created_at", v."replaced_at",
               ARRAY(SELECT g."value"::text FROM ${sql.identifier(`${series.versionsTable}_change_tags`)} g
                      WHERE g."parent_id" = v."id") AS "tags"
          FROM ${versions} v
          JOIN (${changes}) n ON n."version" = v."id"
          ${joinAliases(aliases, parentId, sql`n."lesson_key"`)}
         WHERE v."release_base" IS NOT NULL AND ${inPeriod(sql`v."created_at"`, period)}
           AND ${
             item
               ? sql`${parentId} = ${item.parent} AND v."release_base" = ${item.release}
                     AND n."part" = ${item.part}
                     AND ${lessonKey} IS NOT DISTINCT FROM ${item.lesson}::varchar`
               : sql`TRUE`
           }
      ),
      "ranked" AS (
        SELECT "parent", "release", "part_lesson_key", "part",
               (array_agg("lesson" ORDER BY "id" DESC))[1] AS "part_lesson", array_agg(DISTINCT "id") AS "versions",
               count(DISTINCT "author_id") AS "teachers", count(DISTINCT "id") AS "edits",
               ${tagCounts(sql`DISTINCT "id"`)},
               max("id") AS "version", max("created_at") AS "newest", bool_or("replaced_at" IS NULL) AS "current"
          FROM "edits"
         WHERE ${tag ? sql`${tag} = ANY("tags")` : sql`TRUE`}
         GROUP BY "parent", "release", "part_lesson_key", "part"
      ),
      "listed" AS (
        SELECT k.*, d."plan_id", COALESCE(k."part_lesson", d."lesson") AS "lesson",
               COALESCE(k."part_lesson_key", d."lesson_key") AS "lesson_key", d."substrand_id", d."name",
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
       }, k."newest" DESC, k."parent", k."release" DESC, k."lesson", k."part"
       ${onePage(everyRow ? null : page)}`),
  )
  return {
    rows: rows.map((row) => rowOf(section, user, row)),
    ...pageOf(rows, page),
    periodName: period.periodName,
  }
}
