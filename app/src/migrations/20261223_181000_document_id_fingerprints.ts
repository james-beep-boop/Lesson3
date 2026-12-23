import { type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

import { releaseFingerprint } from '../lib/identity/releaseFingerprint'
import { rowsOf } from '../lib/txDb'

/**
 * Document IDs leave the release fingerprint (issue 1177; `lib/identity/releaseFingerprint.ts`).
 *
 * For a few days a version imported with `META.documents` had them hashed into its fingerprint, so it
 * no longer matched the same plan without them. This recomputes those fingerprints from the stored
 * content. Raw SQL writes only: version numbers, content, Official and timestamps stay as they are.
 *
 * Two copies of a fingerprint follow it, or they would name a release that no longer exists:
 *   - ancestry keys (SPEC §3: "A key is the ancestor's release fingerprint") on every descendant;
 *   - versions held in Recently deleted, as JSON. Restoring one writes its old fingerprint and keys
 *     back, so those four fields of the held copies follow too. Nothing else in the JSON is touched:
 *     a teacher may have typed the same text into a lesson.
 * An ancestor that is gone from both places cannot be recomputed. Its descendants keep the old key,
 * which still names it to nobody but them, as `local:` keys do.
 */
export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  const ids = rowsOf(
    await db.execute(sql`
      SELECT id FROM lesson_bundle_versions
      WHERE meta_documents_lesson_sequence IS NOT NULL AND release_fingerprint IS NOT NULL
      ORDER BY id FOR UPDATE
    `),
  ).map(({ id }) => Number(id))
  const renamed = new Map<string, string>()

  // The content spans many child tables, so read it through Payload, in the migration's transaction.
  const batch = 25
  for (let start = 0; start < ids.length; start += batch) {
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { id: { in: ids.slice(start, start + batch) } },
      // Pin the fields that existed at this migration, as 20261019_211325_worldwide_ids does: a full
      // read would also select columns that later migrations add. This must name every content field.
      select: {
        releaseFingerprint: true,
        title: true,
        meta: {
          subject: true,
          grade: true,
          substrand_id: true,
          substrand_name: true,
          outputDir: true,
          filePrefix: true,
          titleDoc: true,
          subtitleDoc: true,
          col3Label: true,
          col5Label: true,
        },
        unit: true,
        lessons: {
          number: true,
          title: true,
          duration: true,
          substrand: true,
          aresKeywords: true,
          slo: true,
          overview: true,
          resourceLinks: true,
          framework: true,
          teacherReflection: true,
          summaryTablePrompt: true,
        },
        finalExplanation: {
          subjectLabel: true,
          instructions: true,
          sections: true,
          rubric: {
            criterion: true,
            excellent: true,
            proficient: true,
            developing: true,
            belowExpectations: true,
          },
        },
        summaryTable: true,
      },
      depth: 0,
      pagination: false,
      overrideAccess: true,
      req,
    })
    for (const version of docs) {
      const before = version.releaseFingerprint!
      const after = releaseFingerprint({ ...version })
      if (after === before) continue
      renamed.set(before, after)
      await db.execute(sql`
        UPDATE lesson_bundle_versions SET release_fingerprint = ${after} WHERE id = ${version.id}
      `)
    }
  }

  const held = rowsOf(
    await db.execute(sql`
      SELECT doc FROM recently_deleted,
        LATERAL jsonb_array_elements(COALESCE(snapshot -> 'lesson-bundle-versions', '[]'::jsonb)) AS doc
      WHERE doc ->> 'releaseFingerprint' IS NOT NULL
        AND doc #>> '{meta,documents,LessonSequence}' IS NOT NULL
    `),
  ) as { doc: Record<string, unknown> & { releaseFingerprint: string } }[]
  for (const { doc } of held) {
    const after = releaseFingerprint(doc)
    if (after !== doc.releaseFingerprint) renamed.set(doc.releaseFingerprint, after)
  }

  for (const [before, after] of renamed) {
    await db.execute(sql`
      UPDATE lesson_bundle_versions SET source_version_key = ${after}
      WHERE source_version_key = ${before}
    `)
    await db.execute(sql`
      UPDATE lesson_bundle_versions SET merged_from_key = ${after} WHERE merged_from_key = ${before}
    `)
    await db.execute(sql`
      UPDATE lesson_bundle_versions_texts SET text = ${after}
      WHERE path = 'lineageKeys' AND text = ${before}
    `)
  }
  if (!renamed.size) return

  const follow = (key: unknown) => (typeof key === 'string' ? (renamed.get(key) ?? key) : key)
  const copies = rowsOf(
    await db.execute(sql`
      SELECT recently_deleted.id, version.place, jsonb_build_object(
        'releaseFingerprint', version.doc -> 'releaseFingerprint',
        'sourceVersionKey', version.doc -> 'sourceVersionKey',
        'mergedFromKey', version.doc -> 'mergedFromKey',
        'lineageKeys', version.doc -> 'lineageKeys'
      ) AS keys
      FROM recently_deleted, LATERAL jsonb_array_elements(
        COALESCE(snapshot -> 'lesson-bundle-versions', '[]'::jsonb)
      ) WITH ORDINALITY AS version(doc, place)
    `),
  ) as { id: string; place: number | string; keys: Record<string, unknown> }[]
  for (const { id, place, keys } of copies) {
    for (const [field, value] of Object.entries(keys)) {
      const before = JSON.stringify(value)
      const after = JSON.stringify(Array.isArray(value) ? value.map(follow) : follow(value))
      if (after === before) continue
      // `place` counts from 1, a JSON path from 0.
      const path = sql`ARRAY['lesson-bundle-versions', ${String(Number(place) - 1)}::text, ${field}::text]`
      await db.execute(sql`
        UPDATE recently_deleted SET snapshot = jsonb_set(snapshot, ${path}, ${after}::jsonb, false)
        WHERE id = ${id}
      `)
    }
  }
  payload.logger.info(
    { fingerprints: renamed.size },
    'Release fingerprints recomputed without document IDs; content and timestamps unchanged',
  )
}

/**
 * Keeps the recomputed fingerprints: the old ones were the fault this repairs. Earlier code reads them
 * without trouble. A no-op also lets later migrations in the batch go down normally.
 */
export async function down(): Promise<void> {}
