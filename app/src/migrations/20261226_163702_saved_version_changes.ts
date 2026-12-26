import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

import { deckChange } from '../decks/savedChange'
import { relId } from '../lib/relId'
import { rowsOf } from '../lib/txDb'
import { isImportedDeckVersion } from '../lib/versionSeries'
import type { DeckVersion } from '../payload-types'

/**
 * What each saved presentation version changed, and why (issue 1295; `fields/savedChange.ts`).
 *
 * The new columns, then {@link backfillSavedChanges} for the versions people saved before this.
 */
export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  CREATE TYPE "public"."enum_deck_versions_change_tags" AS ENUM('mistake', 'unclear', 'too-long', 'idea');
  CREATE TABLE "deck_versions_change_tags" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_deck_versions_change_tags",
  	"id" serial PRIMARY KEY NOT NULL
  );

  CREATE TABLE "deck_versions_numbers" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"number" numeric,
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL
  );

  ALTER TABLE "deck_versions" ADD COLUMN "change_note" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "change_count_unknown" boolean;
  ALTER TABLE "deck_versions" ADD COLUMN "release_base" numeric;
  ALTER TABLE "deck_versions_change_tags" ADD CONSTRAINT "deck_versions_change_tags_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."deck_versions"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "deck_versions_numbers" ADD CONSTRAINT "deck_versions_numbers_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."deck_versions"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "deck_versions_change_tags_order_idx" ON "deck_versions_change_tags" USING btree ("order");
  CREATE INDEX "deck_versions_change_tags_parent_idx" ON "deck_versions_change_tags" USING btree ("parent_id");
  CREATE INDEX "deck_versions_numbers_order_parent_idx" ON "deck_versions_numbers" USING btree ("order","parent_id");
  CREATE INDEX "deck_versions_numbers_number_idx" ON "deck_versions_numbers" USING btree ("number");
  CREATE INDEX "deck_versions_release_base_idx" ON "deck_versions" USING btree ("release_base");`)
  await backfillSavedChanges({ db, payload, req })
}

/**
 * The slides exactly as they were stored at this migration, as 20261223_181000_document_id_fingerprints
 * pins its own fields: a full read would also select columns that later migrations add. This must name
 * every slide field, or a change to one left out would not be found.
 */
const text = { value: true } as const
export const SLIDE_FIELDS = {
  phase: true,
  title: true,
  subtitle: true,
  check_for_understanding: true,
  cfu_about: true,
  student_task: true,
  minutes: true,
  time_note: true,
  timers: { label: true, time: true },
  blocks: {
    type: true,
    style: true,
    text: true,
    items: text,
    rows: { cells: text },
    template: true,
    labels: text,
    figure: true,
    vectors: { name: true, rows: text },
    art_id: true,
    art_prompt: true,
    vectors_listed: true,
  },
  resources: text,
  notes: {
    do: text,
    say: text,
    wait_time: true,
    look_for: text,
    if_then: text,
    why_this_works: true,
    answer_key: text,
    science_note: true,
    ordered: { label: true, items: text },
  },
  materials_cue: true,
  quiz_links: text,
  cfu_id: true,
  cfu: {
    figure_id: true,
    question: true,
    options: text,
    answer: true,
    module: true,
    lesson_id: true,
    part: true,
    returned: { side: true, title: true },
  },
} as const

type Link = Pick<
  DeckVersion,
  | 'id'
  | 'uid'
  | 'deck'
  | 'sourceVersion'
  | 'author'
  | 'semver'
  | 'releaseFingerprint'
  | 'lineageKeys'
  | 'releaseBase'
>

/**
 * Compares every version a person saved with the version it was saved from, as a save does now
 * (`deckChange`). Raw SQL writes only the new fields: `updatedAt` stays, and no hook runs.
 */
export async function backfillSavedChanges({
  db,
  payload,
  req,
}: Pick<MigrateUpArgs, 'db' | 'payload' | 'req'>): Promise<void> {
  const links = new Map<number, Link>()
  for (const row of rowsOf(
    await db.execute(sql`
      SELECT v.id, v.uid, v.deck_id, v.source_version_id, v.author_id, v.semver,
             v.release_fingerprint, t.lineage_keys
      FROM deck_versions v
      LEFT JOIN (
        SELECT parent_id, array_agg(text ORDER BY "order") AS lineage_keys
        FROM deck_versions_texts WHERE path = 'lineageKeys' GROUP BY parent_id
      ) t ON t.parent_id = v.id
      ORDER BY v.id
    `),
  )) {
    const number = (value: unknown) => (value == null ? null : Number(value))
    links.set(Number(row.id), {
      id: Number(row.id),
      uid: row.uid as string,
      deck: Number(row.deck_id),
      sourceVersion: number(row.source_version_id),
      author: number(row.author_id),
      semver: row.semver as string,
      releaseFingerprint: row.release_fingerprint as string | null,
      lineageKeys: row.lineage_keys as string[] | null,
    })
  }
  const edits = [...links.values()].filter(
    (version) => version.sourceVersion != null && !isImportedDeckVersion(version),
  )

  // The slides span many child tables, so read them through Payload, in the migration's transaction.
  const batch = 10
  for (let start = 0; start < edits.length; start += batch) {
    const some = edits.slice(start, start + batch)
    const { docs } = await payload.find({
      collection: 'deck-versions',
      where: { id: { in: some.flatMap(({ id, sourceVersion }) => [id, relId(sourceVersion)!]) } },
      select: { spec: { slides: SLIDE_FIELDS } },
      depth: 0,
      pagination: false,
      // Some slide fields are hidden from the API. A save compares those too.
      showHiddenFields: true,
      overrideAccess: true,
      req,
    })
    const specs = new Map(docs.map((doc) => [doc.id, doc.spec]))
    for (const version of some) {
      const sourceId = relId(version.sourceVersion)!
      const change = await deckChange(
        { ...links.get(sourceId)!, spec: specs.get(sourceId) },
        { spec: specs.get(version.id) },
        async (id) => links.get(id) ?? null,
        async () => [...links.values()].filter(({ deck }) => deck === version.deck),
      )
      // The versions saved from this one take its release from here.
      version.releaseBase = change.releaseBase
      await db.execute(sql`
        UPDATE deck_versions
        SET release_base = ${change.releaseBase}, change_count_unknown = ${change.changeCountUnknown}
        WHERE id = ${version.id}
      `)
      for (const [index, slide] of change.changedSlides!.entries()) {
        await db.execute(sql`
          INSERT INTO deck_versions_numbers (parent_id, path, number, "order")
          VALUES (${version.id}, 'changedSlides', ${slide}, ${index + 1})
        `)
      }
    }
  }
  payload.logger.info(
    { versions: edits.length },
    'Changed slides recorded for the presentation versions saved before this',
  )
}

/** The recorded changes go with their columns. The reasons are lost; the rest `up` finds again. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DROP TABLE "deck_versions_change_tags" CASCADE;
  DROP TABLE "deck_versions_numbers" CASCADE;
  DROP INDEX "deck_versions_release_base_idx";
  ALTER TABLE "deck_versions" DROP COLUMN "change_note";
  ALTER TABLE "deck_versions" DROP COLUMN "change_count_unknown";
  ALTER TABLE "deck_versions" DROP COLUMN "release_base";
  DROP TYPE "public"."enum_deck_versions_change_tags";`)
}
