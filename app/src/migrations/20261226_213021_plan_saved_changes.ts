import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

import { carriedLessonKeys, localLessonKey } from '../lib/derivedLessonEffects'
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
>

/**
 * Compares every version a person saved with the version it was saved from, as a save does now
 * (`planChange`). A combination of two versions was saved once, from one of them, so it counts once.
 * Raw SQL writes only the new fields: `updatedAt` stays, and no hook runs.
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
      ORDER BY v.id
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
  const edits = [...links.values()].filter(
    (version) => version.sourceVersion != null && !isImportedPlanVersion(version),
  )

  // A plan spans many child tables, so read it through Payload, in the migration's transaction.
  const batch = 10
  for (let start = 0; start < edits.length; start += batch) {
    const some = edits.slice(start, start + batch)
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { id: { in: some.flatMap(({ id, sourceVersion }) => [id, relId(sourceVersion)!]) } },
      select: PLAN_FIELDS,
      depth: 0,
      pagination: false,
      showHiddenFields: true,
      overrideAccess: true,
      req,
    })
    // Without the row ids: they are each version's own, and would stop a lesson matching by its title.
    const plans = new Map(docs.map((doc) => [doc.id, stripIds(doc) as LessonBundleVersion]))
    for (const version of some) {
      const sourceId = relId(version.sourceVersion)!
      const source = { ...plans.get(sourceId)!, ...links.get(sourceId)! }
      const saved = { ...plans.get(version.id)!, lessonKeys: version.lessonKeys }
      // A version from before lesson keys: its lessons have the keys of those they were saved from.
      if (!version.lessonKeys?.length) {
        saved.lessonKeys = carriedLessonKeys(source, saved).map(
          (key, index) => key || localLessonKey(saved, index)!,
        )
        version.lessonKeys = saved.lessonKeys
      }
      const change = await planChange(
        source,
        saved,
        async (id) => links.get(id) ?? null,
        async () =>
          [...links.values()].filter(({ lessonPlan }) => lessonPlan === version.lessonPlan),
      )
      // The versions saved from this one take its release from here.
      version.releaseBase = change.releaseBase
      await db.execute(sql`
        UPDATE lesson_bundle_versions SET release_base = ${change.releaseBase} WHERE id = ${version.id}
      `)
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
  DROP TABLE "lesson_bundle_versions_change_tags" CASCADE;
  DROP TABLE "lesson_bundle_versions_changed_parts" CASCADE;
  DROP INDEX "lesson_bundle_versions_release_base_idx";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "change_note";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "release_base";
  DROP TYPE "public"."enum_lesson_bundle_versions_change_tags";`)
}
