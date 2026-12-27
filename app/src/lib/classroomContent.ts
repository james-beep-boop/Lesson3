import { createHash } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import type { PayloadRequest, Where } from 'payload'

import { deckDownloadArtifacts } from '../decks/downloadArtifacts'
import { deckBuildInputs, deckInputFields } from '../decks/renderVersion'
import { artifactFolderMark } from '../generator/artifactCache'
import { versionScope } from '../generator/exportArtifacts'
import { GENERATOR_RENDER_VERSION } from '../generator/renderVersion'
import { CLASSROOM_KEYS_SLUG } from './classroomManager'
import {
  deckOnPlanVersion,
  lessonAttachmentSelect,
  lessonKeysAt,
  noAssessment,
} from './derivedLessonEffects'
import { CLASSROOM_APP_NAME } from './productName'
import { distinctIds, relId } from './relId'
import { compareVersionOrder } from './semver'
import { poolDb, rowsOf, sqlIdList } from './txDb'
import { notReplaced } from './versionReadAccess'
import { deckSeries, planSeries } from './versionSeries'

const versionFields = {
  semver: true,
  round: true,
  releaseFingerprint: true,
  aresReleaseDate: true,
  curationApprovedAt: true,
} as const

export function classroomVersionProvenance(version: {
  releaseFingerprint?: string | null
  aresReleaseDate?: string | null
  curationApprovedAt?: string | null
}) {
  return {
    approvedByCuration: Boolean(version.curationApprovedAt),
    aresRelease: version.releaseFingerprint
      ? { fingerprint: version.releaseFingerprint, date: version.aresReleaseDate || null }
      : null,
  }
}
/** How many presentations' whole contents are in memory at once. */
const READ_AT_ONCE = 8
const missingIds = new Set<string>()

function warnMissingId(req: PayloadRequest, planId: number, rowId?: string | number) {
  const key = JSON.stringify([planId, rowId])
  if (missingIds.has(key)) return
  missingIds.add(key)
  req.payload.logger.warn(
    { planId, rowId },
    `${CLASSROOM_APP_NAME} skipped content without an ARES ID`,
  )
}

// Only called behind classroomRead. A school key has no native collection access, so it reads the
// same Official-only projection through the system. A person's collection access still applies.
const contentRead = (req: PayloadRequest) =>
  ({
    depth: 0,
    pagination: false,
    overrideAccess: req.user?.collection === CLASSROOM_KEYS_SLUG,
    req,
  }) as const

export async function readClassroomUnits(req: PayloadRequest, where?: Where) {
  const read = contentRead(req)
  const { docs: plans } = await req.payload.find({
    collection: 'lesson-plans',
    where: { and: [{ officialVersion: { exists: true } }, ...(where ? [where] : [])] },
    select: { aresUnitId: true, officialVersion: true, subjectGrade: true },
    sort: 'id',
    ...read,
  })
  const ids = distinctIds(plans.map((plan) => relId(plan.officialVersion)))
  if (!ids.length) return []
  const { docs: versions } = await req.payload.find({
    collection: 'lesson-bundle-versions',
    where: { and: [{ id: { in: ids } }, notReplaced] },
    select: {
      ...versionFields,
      ...lessonAttachmentSelect,
      ...noAssessment,
      lessonPlan: true,
      title: true,
      meta: { substrand_id: true, filePrefix: true },
    },
    ...read,
  })
  const byId = new Map(versions.map((version) => [version.id, version]))
  return plans.flatMap((plan) => {
    const version = byId.get(relId(plan.officialVersion) ?? 0)
    if (!version || relId(version.lessonPlan) !== plan.id) return []
    const unitId = plan.aresUnitId
    if (!unitId) {
      warnMissingId(req, plan.id)
      return []
    }
    const lessons = (version.lessons ?? []).flatMap((lesson, index) => {
      if (!lesson.lessonId) {
        warnMissingId(req, plan.id, lesson.id ?? index)
        return []
      }
      return [
        {
          lessonId: lesson.lessonId,
          title: lesson.title ?? '',
          number: lesson.number ?? index + 1,
        },
      ]
    })
    return [{ plan, version, lessons, unitId }]
  })
}

type Unit = Awaited<ReturnType<typeof readClassroomUnits>>[number]

/** The presentations this caller can read that have an Official version, each on its lesson. */
export async function readOfficialDecks(req: PayloadRequest, units: Unit[], lessonId?: string) {
  if (!units.length) return []
  const byPlan = new Map(units.map((unit) => [unit.plan.id, unit]))
  const { docs: decks } = await req.payload.find({
    collection: 'decks',
    where: { lessonPlan: { in: [...byPlan.keys()] }, officialVersion: { exists: true } },
    select: {
      lessonPlan: true,
      lessonKey: true,
      lessonNumber: true,
      substrandId: true,
      officialVersion: true,
    },
    ...contentRead(req),
  })
  return decks.flatMap((deck) => {
    const unit = byPlan.get(relId(deck.lessonPlan) ?? 0)
    const attached = unit && deckOnPlanVersion(deck, unit.version)
    const lesson = attached && unit.lessons.find((row) => row.number === attached.lessonNumber)
    return unit && attached && lesson && (!lessonId || lessonId === lesson.lessonId)
      ? [{ deck: attached, unit, lessonId: lesson.lessonId }]
      : []
  })
}

type OfficialDeck = Awaited<ReturnType<typeof readOfficialDecks>>[number]

/** ⚑ Whole presentations: at most {@link READ_AT_ONCE} of them, or a full grade fills the memory. */
async function withDeckInputs<T extends OfficialDeck>(req: PayloadRequest, shown: T[]) {
  const ids = distinctIds(shown.map(({ deck }) => relId(deck.officialVersion)))
  if (!ids.length) return []
  // The accessible deck's Official pointer is the grant. Its spec and aids are system-only build
  // inputs. Keep this read bound to those pointers and check the parent before using the inputs.
  const { docs: versions } = await req.payload.find({
    collection: 'deck-versions',
    where: { and: [{ id: { in: ids } }, notReplaced] },
    select: { ...versionFields, deck: true, createdAt: true, ...deckInputFields },
    ...contentRead(req),
    overrideAccess: true,
    showHiddenFields: true,
  })
  const byId = new Map(versions.map((version) => [version.id, version]))
  return shown.flatMap((entry) => {
    const version = byId.get(relId(entry.deck.officialVersion) ?? 0)
    return version && relId(version.deck) === entry.deck.id ? [{ ...entry, version }] : []
  })
}

/** One lesson's Official presentation, with everything its files are built from. */
export const readClassroomDecks = async (req: PayloadRequest, units: Unit[], lessonId: string) =>
  withDeckInputs(req, await readOfficialDecks(req, units, lessonId))

export async function classroomDeckArtifacts(
  req: PayloadRequest,
  { deck, unit, version }: Awaited<ReturnType<typeof readClassroomDecks>>[number],
) {
  const artifacts = await deckDownloadArtifacts(req, {
    planId: unit.plan.id,
    planVersion: unit.version,
    lessonNumber: deck.lessonNumber,
    versionId: version.id,
    createdAt: version.createdAt,
    ...deckBuildInputs(req, version),
  })
  return {
    ...artifacts,
    tag: changeTag('pr', artifacts.pptxKey, artifacts.pdfKey, artifacts.aidsKey),
  }
}

/** Every table the list is made from. A version's other nested rows never change under its ID. */
const LIST_TABLES = [
  'lesson_plans',
  'lesson_bundle_versions',
  'lesson_bundle_versions_lessons',
  'decks',
  'deck_versions',
  'deck_versions_aids',
  'supporting_files',
  'subject_grades',
  'subjects',
]

/**
 * A text that differs after any change to what the list is made from: the content, the prepared
 * files, or how files are made. `xmin` is the transaction that last wrote a row, so a raw SQL write
 * that leaves `updated_at` alone counts (including curation approval), and so does a commit that
 * ends after a newer one.
 */
export async function classroomListMark(req: PayloadRequest): Promise<string> {
  const tables = LIST_TABLES.map(
    (table) => sql`(
      SELECT md5(string_agg(concat_ws('.', id, xmin::text), ',' ORDER BY id))
      FROM ${sql.identifier(table)}
    )`,
  )
  const [content, files] = await Promise.all([
    poolDb(req.payload).execute(
      sql`SELECT jsonb_build_array(${sql.join(tables, sql`, `)}) AS mark`,
    ),
    artifactFolderMark(),
  ])
  return JSON.stringify([rowsOf(content)[0]!.mark, files, GENERATOR_RENDER_VERSION])
}

type DeckFiles = { tag: string; pptxKey: string; pdfKey: string }
type KeptFiles = { inputs: string; files: DeckFiles }
/**
 * Each presentation's tag and cache keys, by presentation, with a mark of what they were made from.
 * They are the same for every caller, and only {@link readClassroomPresentations} hands them out,
 * after the caller's own reads: a kept entry never shows a presentation the caller cannot read.
 */
const keptFiles = new Map<number, KeptFiles>()

/**
 * What can change under a version ID or a lesson: a version's row and its handouts' rows (an upload
 * can add document IDs to both), and the lesson plan's stored pictures. `xmin` as above.
 */
async function deckInputMarks(req: PayloadRequest, versionIds: number[], planIds: number[]) {
  const db = poolDb(req.payload)
  const [versions, pictures] = await Promise.all([
    // Payload would join every slide even when `spec` is not selected.
    db.execute(sql`
      SELECT v.id, v.deck_id AS deck, v.semver, v.round::float8 AS round,
             v.release_fingerprint AS "releaseFingerprint",
             v.ares_release_date AS "aresReleaseDate",
             v.curation_approved_at::text AS "curationApprovedAt",
             concat_ws(':', v.xmin::text, (
               SELECT md5(string_agg(concat_ws('.', a.id, a.xmin::text), ',' ORDER BY a.id))
               FROM deck_versions_aids a WHERE a._parent_id = v.id
             )) AS mark
      FROM deck_versions v
      WHERE v.id IN (${sqlIdList(versionIds)}) AND v.replaced_at IS NULL
    `),
    db.execute(sql`
      SELECT f.lesson_plan_id AS plan,
             md5(string_agg(concat_ws('.', f.id, f.xmin::text), ',' ORDER BY f.id)) AS mark
      FROM supporting_files f
      WHERE f.lesson_plan_id IN (${sqlIdList(planIds)}) AND f.kind = 'deck-art'
      GROUP BY f.lesson_plan_id
    `),
  ])
  type VersionRow = VersionOrder & {
    deck: number
    mark: string
    aresReleaseDate: string | null
    curationApprovedAt: string | null
  }
  return {
    versions: new Map((rowsOf(versions) as VersionRow[]).map((row) => [row.id, row])),
    pictures: new Map(rowsOf(pictures).map(({ plan, mark }) => [plan, mark])),
  }
}

/**
 * The caller's Official presentations ({@link readOfficialDecks}), with their tags and cache keys.
 * Whole presentations are read only when something they are made from changed, a few at a time
 * (issue 1326).
 */
export async function readClassroomPresentations(req: PayloadRequest, shown: OfficialDeck[]) {
  // A deleted presentation's entry goes too. Every caller sees the same list (contract 5.1); one who
  // did not would only make the next caller read a presentation again.
  const listed = new Set(shown.map(({ deck }) => deck.id))
  for (const id of keptFiles.keys()) if (!listed.has(id)) keptFiles.delete(id)
  if (!shown.length) return []
  // ⚑ Marks first, contents after: a change in between is then kept under the old mark and read again.
  const marks = await deckInputMarks(
    req,
    distinctIds(shown.map(({ deck }) => relId(deck.officialVersion))),
    distinctIds(shown.map(({ unit }) => unit.plan.id)),
  )
  const entries = shown.flatMap((entry) => {
    const { deck, unit } = entry
    const version = marks.versions.get(relId(deck.officialVersion) ?? 0)
    if (version?.deck !== deck.id) return []
    const lesson = unit.version.lessons?.findIndex(({ number }) => number === deck.lessonNumber)
    const inputs = JSON.stringify([
      version.id,
      version.mark,
      unit.version.id,
      deck.lessonNumber,
      lessonKeysAt(unit.version, lesson ?? -1),
      unit.plan.id,
      marks.pictures.get(unit.plan.id),
    ])
    return [{ ...entry, version, inputs }]
  })
  const kept = ({ deck, inputs }: (typeof entries)[number]) => {
    const found = keptFiles.get(deck.id)
    return found?.inputs === inputs ? found.files : undefined
  }
  const changed = entries.filter((entry) => !kept(entry))
  for (let start = 0; start < changed.length; start += READ_AT_ONCE) {
    const group = await withDeckInputs(req, changed.slice(start, start + READ_AT_ONCE))
    await Promise.all(
      group.map(async (entry) => {
        // Keep the three strings only: `render` holds on to the whole presentation.
        const { tag, pptxKey, pdfKey } = await classroomDeckArtifacts(req, entry)
        keptFiles.set(entry.deck.id, { inputs: entry.inputs, files: { tag, pptxKey, pdfKey } })
      }),
    )
  }
  return entries.flatMap((entry) => {
    const files = kept(entry)
    return files
      ? [{ deck: entry.deck, lessonId: entry.lessonId, version: entry.version, files }]
      : []
  })
}

// Tags are quoted entity-tags so the list value can be used verbatim as the ETag.
function changeTag(prefix: string, ...keys: string[]) {
  return `"${prefix}-${createHash('sha256').update(JSON.stringify(keys)).digest('hex')}"`
}

/**
 * The cache scope of each version's Word and PDF files. A trusted read: the document IDs in it are
 * hidden from every caller, and only the tag below leaves here.
 */
export async function classroomPlanScopes(
  req: PayloadRequest,
  versionIds: number[],
): Promise<Map<number, string>> {
  if (!versionIds.length) return new Map()
  const { docs } = await req.payload.find({
    collection: 'lesson-bundle-versions',
    where: { id: { in: versionIds } },
    select: { meta: { unitId: true, documents: true }, ...noAssessment },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    showHiddenFields: true,
    req,
  })
  const idsOf = new Map(docs.map(({ id, meta }) => [id, meta]))
  return new Map(versionIds.map((id) => [id, versionScope(id, idsOf.get(id))]))
}

/** Take the tag from the scope the files are read from, so a file and its tag always belong together. */
export const classroomPlanTag = (scope: string) => changeTag('lp', scope)

type VersionOrder = {
  id: number
  semver: string
  round?: number | null
  releaseFingerprint?: string | null
}
type Official = { parentId: number; version: VersionOrder }

export async function matchingAresReleases(
  req: PayloadRequest,
  collection: 'lesson-bundle-versions' | 'deck-versions',
  officials: Official[],
): Promise<Set<number>> {
  const imported = officials.filter(({ version }) => version.releaseFingerprint)
  if (!imported.length) return new Set()
  const { versionsTable, parentColumn } =
    collection === 'lesson-bundle-versions' ? planSeries : deckSeries
  // The newer release may be private. Read only provenance metadata, and expose just a boolean.
  // Payload would join every slide of every release even when `spec` is not selected.
  const rows = rowsOf(
    await poolDb(req.payload).execute(sql`
      SELECT id, ${sql.identifier(parentColumn)} AS parent, semver, round::float8 AS round
      FROM ${sql.identifier(versionsTable)}
      WHERE ${sql.identifier(parentColumn)} IN (${sqlIdList(imported.map(({ parentId }) => parentId))})
        AND release_fingerprint IS NOT NULL AND replaced_at IS NULL
      ORDER BY created_at DESC
    `),
  ) as (VersionOrder & { parent: number })[]
  const newest = new Map<number, VersionOrder>()
  for (const row of rows) {
    const previous = newest.get(row.parent)
    if (!previous || compareVersionOrder(row, previous) > 0) newest.set(row.parent, row)
  }
  return new Set(
    imported
      .filter(({ parentId, version }) => newest.get(parentId)?.id === version.id)
      .map(({ version }) => version.id),
  )
}
