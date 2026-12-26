import { randomUUID } from 'node:crypto'
import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

import { nextLessonKeys } from '../lib/derivedDocumentSave'
import { planChange } from '../lib/planChange'
import { relId } from '../lib/relId'
import { stripIds } from '../lib/stripIds'
import { rowsOf } from '../lib/txDb'
import { isImportedPlanVersion } from '../lib/versionSeries'
import type { LessonBundleVersion } from '../payload-types'

/**
 * What each saved lesson plan version changed, and why (issue 1296; `fields/savedChange.ts`).
 *
 * The new columns, then {@link backfillPlanChanges} for the versions people saved before this.
 */
export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  CREATE TYPE "public"."enum_lesson_bundle_versions_change_tags" AS ENUM('mistake', 'unclear', 'too-long', 'idea');
  CREATE TABLE "lesson_bundle_versions_change_tags" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_lesson_bundle_versions_change_tags",
  	"id" serial PRIMARY KEY NOT NULL
  );

  CREATE TABLE "lesson_bundle_versions_changed_parts" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"lesson_key" varchar,
  	"lesson_number" numeric,
  	"part" varchar NOT NULL
  );

  ALTER TABLE "lesson_bundle_versions" ADD COLUMN "change_note" varchar;
  ALTER TABLE "lesson_bundle_versions" ADD COLUMN "release_base" numeric;
  ALTER TABLE "lesson_bundle_versions_change_tags" ADD CONSTRAINT "lesson_bundle_versions_change_tags_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."lesson_bundle_versions"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "lesson_bundle_versions_changed_parts" ADD CONSTRAINT "lesson_bundle_versions_changed_parts_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."lesson_bundle_versions"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "lesson_bundle_versions_change_tags_order_idx" ON "lesson_bundle_versions_change_tags" USING btree ("order");
  CREATE INDEX "lesson_bundle_versions_change_tags_parent_idx" ON "lesson_bundle_versions_change_tags" USING btree ("parent_id");
  CREATE INDEX "lesson_bundle_versions_changed_parts_order_idx" ON "lesson_bundle_versions_changed_parts" USING btree ("_order");
  CREATE INDEX "lesson_bundle_versions_changed_parts_parent_id_idx" ON "lesson_bundle_versions_changed_parts" USING btree ("_parent_id");
  CREATE INDEX "lesson_bundle_versions_release_base_idx" ON "lesson_bundle_versions" USING btree ("release_base");`)
  await backfillPlanChanges({ db, payload, req })
}

/**
 * The parts of a plan exactly as they were stored at this migration, as 20261226_163702 pins the
 * slides: a full read would also select columns that later migrations add. This must name every field
 * `planChange` compares, or a change to one left out would not be found.
 */
export const PLAN_FIELDS = {
  unit: {
    gradeLevel: true,
    subject: true,
    strand: true,
    substrand: true,
    totalDuration: true,
    content: true,
    learningOutcomes: true,
    coreCompetencies: true,
    values: true,
    sep: true,
    pcis: true,
    careers: true,
    focus: true,
    drivingQuestion: true,
    phenomenon: true,
    supportingPhenomena: true,
    storylineThread: true,
  },
  lessons: {
    lessonId: true,
    title: true,
    duration: true,
    slo: {
      purpose: true,
      knowledge: true,
      skills: true,
      attitudes: true,
      keyInquiry: true,
      purposeInStoryline: true,
      safetyNotes: true,
    },
    overview: true,
    framework: {
      phase: true,
      learnerExperience: true,
      teacherMoves: true,
      sensemakingStrategy: true,
      formativeAssessment: true,
    },
    teacherReflection: true,
    summaryTablePrompt: { observed: true, learned: true, explained: true },
  },
  finalExplanation: {
    subjectLabel: true,
    instructions: true,
    sections: { title: true, prompt: true, exemplar: true },
    rubric: {
      criterion: true,
      excellent: true,
      proficient: true,
      developing: true,
      belowExpectations: true,
    },
  },
  summaryTable: {
    subStrand: true,
    drivingQuestion: true,
    lessons: { title: true, observed: true, learned: true, explained: true },
  },
} as const

type Link = Pick<
  LessonBundleVersion,
  | 'id'
  | 'uid'
  | 'lessonPlan'
  | 'sourceVersion'
  | 'releaseFingerprint'
  | 'lineageKeys'
  | 'releaseBase'
  | 'lessonKeys'
  | 'changeLessonKeys'
>
type Held = {
  id: string
  place: number | string
  source_of: number[] | null
  doc: LessonBundleVersion
}

/**
 * Compares every version a person saved with the version it was saved from, as a save does now
 * (`planChange`). A combination of two versions was saved once, from one of them, so it counts once.
 * Raw SQL writes only the new fields: `updatedAt` stays, and no hook runs.
 *
 * Versions in Recently deleted are included, alone or inside a whole lesson plan. One can be what a
 * version still here was saved from, and a restore brings it back exactly as it is held.
 */
export async function backfillPlanChanges({
  db,
  payload,
  req,
}: Pick<MigrateUpArgs, 'db' | 'payload' | 'req'>): Promise<void> {
  const links = new Map<number, Link>()
  for (const row of rowsOf(
    await db.execute(sql`
      SELECT v.id, v.uid, v.lesson_plan_id, v.source_version_id, v.release_fingerprint,
             ARRAY(SELECT t.text FROM lesson_bundle_versions_texts t
                    WHERE t.parent_id = v.id AND t.path = 'lineageKeys' ORDER BY t."order") AS lineage_keys,
             ARRAY(SELECT t.text FROM lesson_bundle_versions_texts t
                    WHERE t.parent_id = v.id AND t.path = 'lessonKeys' ORDER BY t."order") AS lesson_keys
      FROM lesson_bundle_versions v
    `),
  )) {
    links.set(Number(row.id), {
      id: Number(row.id),
      uid: row.uid as string,
      lessonPlan: Number(row.lesson_plan_id),
      sourceVersion: row.source_version_id == null ? null : Number(row.source_version_id),
      releaseFingerprint: row.release_fingerprint as string | null,
      lineageKeys: row.lineage_keys as string[],
      lessonKeys: row.lesson_keys as string[],
    })
  }
  const heldRows = rowsOf(
    await db.execute(sql`
      SELECT recently_deleted.id, version.place, version.doc, snapshot -> 'sourceOf' AS source_of
      FROM recently_deleted, LATERAL jsonb_array_elements(
        COALESCE(snapshot -> 'lesson-bundle-versions', '[]'::jsonb)
      ) WITH ORDINALITY AS version(doc, place)
    `),
  ) as Held[]
  const held = new Map(heldRows.map((row) => [row.doc.id, row]))
  for (const { doc } of heldRows) {
    links.set(doc.id, {
      id: doc.id,
      uid: doc.uid,
      lessonPlan: relId(doc.lessonPlan)!,
      sourceVersion: relId(doc.sourceVersion),
      releaseFingerprint: doc.releaseFingerprint,
      lineageKeys: doc.lineageKeys,
      lessonKeys: doc.lessonKeys,
    })
  }
  // Deleting a version cleared the links to it. Its hold says which versions had one.
  for (const { doc, source_of } of heldRows)
    for (const id of source_of ?? []) {
      const saved = links.get(id)
      if (saved) saved.sourceVersion ??= doc.id
    }
  // By id, so a version comes after the one it was saved from.
  const edits = [...links.values()]
    .filter(
      (version) => links.has(relId(version.sourceVersion)!) && !isImportedPlanVersion(version),
    )
    .sort((a, b) => a.id - b.id)

  // A plan spans many child tables, so read it through Payload, in the migration's transaction.
  const batch = 10
  for (let start = 0; start < edits.length; start += batch) {
    const some = edits.slice(start, start + batch)
    const ids = some.flatMap(({ id, sourceVersion }) => [id, relId(sourceVersion)!])
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { id: { in: ids.filter((id) => !held.has(id)) } },
      select: PLAN_FIELDS,
      depth: 0,
      pagination: false,
      showHiddenFields: true,
      overrideAccess: true,
      req,
    })
    const stored = new Map(docs.map((doc) => [doc.id, doc as LessonBundleVersion]))
    // Without the row ids: they are each version's own, and would stop a lesson matching by its title.
    const planOf = (id: number) =>
      stripIds(stored.get(id) ?? held.get(id)!.doc) as LessonBundleVersion
    for (const version of some) {
      const sourceId = relId(version.sourceVersion)!
      const source = { ...planOf(sourceId), ...links.get(sourceId)! }
      const saved = { ...planOf(version.id), lessonKeys: version.lessonKeys }
      // A version from before lesson keys: its lessons have the keys of those they were saved from.
      if (!version.lessonKeys?.length) saved.lessonKeys = nextLessonKeys(source, saved)
      const change = await planChange(
        source,
        saved,
        async (id) => links.get(id) ?? null,
        async () =>
          [...links.values()]
            .filter(({ lessonPlan }) => lessonPlan === version.lessonPlan)
            .sort((a, b) => a.id - b.id),
      )
      // The versions saved from this one take its release and its lessons' keys from here.
      version.releaseBase = change.releaseBase
      version.changeLessonKeys = change.changeLessonKeys
      const hold = held.get(version.id)
      if (hold) {
        const fields = {
          ...change,
          changedParts: change.changedParts.map((part) => ({ id: randomUUID(), ...part })),
        }
        // `place` counts from 1, a JSON path from 0.
        const path = sql`ARRAY['lesson-bundle-versions', ${String(Number(hold.place) - 1)}::text]`
        await db.execute(sql`
          UPDATE recently_deleted
          SET snapshot = jsonb_set(snapshot, ${path},
                                   (snapshot #> ${path}) || ${JSON.stringify(fields)}::jsonb)
          WHERE id = ${hold.id}
        `)
        continue
      }
      await db.execute(sql`
        UPDATE lesson_bundle_versions SET release_base = ${change.releaseBase} WHERE id = ${version.id}
      `)
      for (const [index, key] of change.changeLessonKeys.entries()) {
        await db.execute(sql`
          INSERT INTO lesson_bundle_versions_texts (parent_id, path, text, "order")
          VALUES (${version.id}, 'changeLessonKeys', ${key}, ${index + 1})
        `)
      }
      for (const [index, { lessonKey, lessonNumber, part }] of change.changedParts.entries()) {
        await db.execute(sql`
          INSERT INTO lesson_bundle_versions_changed_parts
            (_order, _parent_id, id, lesson_key, lesson_number, part)
          VALUES (${index + 1}, ${version.id}, gen_random_uuid()::text, ${lessonKey}, ${lessonNumber}, ${part})
        `)
      }
    }
  }
  payload.logger.info(
    { versions: edits.length },
    'Changed parts recorded for the lesson plan versions saved before this',
  )
}

/** The recorded changes go with their columns. The reasons are lost; the rest `up` finds again. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DELETE FROM "lesson_bundle_versions_texts" WHERE "path" = 'changeLessonKeys';
  DROP TABLE "lesson_bundle_versions_change_tags" CASCADE;
  DROP TABLE "lesson_bundle_versions_changed_parts" CASCADE;
  DROP INDEX "lesson_bundle_versions_release_base_idx";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "change_note";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "release_base";
  DROP TYPE "public"."enum_lesson_bundle_versions_change_tags";`)
}
