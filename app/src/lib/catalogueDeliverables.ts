import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { deliverablesForContent, type DeliverableTag } from '../generator/deliverables'
import { poolDb, rowsOf, sqlIdList } from './txDb'

// ECMAScript String.trim() whitespace and line terminators, including NBSP and BOM.
const trimCharacters =
  ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'

const hasText = (table: string, ...columns: string[]) =>
  sql.join(
    columns.map(
      (column) =>
        sql`COALESCE(length(btrim(${sql.identifier(table)}.${sql.identifier(column)}, ${trimCharacters})), 0) > 0`,
    ),
    sql` OR `,
  )

/**
 * Payload's select can project stored fields, but cannot compute the two content flags. Do that
 * in Postgres for IDs already returned by the caller's access-gated version read. Neither group
 * has read filters. Keep the leaf checks in step with lessonContent.ts and the clean/hasContent
 * rules in the generator adapter. Row IDs alone never count, while a stored lesson number does.
 */
export async function readCatalogueDeliverables(
  payload: Payload,
  readableIds: readonly number[],
): Promise<Map<number, DeliverableTag[]>> {
  if (readableIds.length === 0) return new Map()

  const result = await poolDb(payload).execute(sql`
    SELECT v.id,
      (${hasText('v', 'final_explanation_subject_label', 'final_explanation_instructions')}
        OR EXISTS (
          SELECT 1 FROM lesson_bundle_versions_final_explanation_sections AS section
          WHERE section._parent_id = v.id AND (${hasText('section', 'title', 'prompt', 'exemplar')})
        )
        OR EXISTS (
          SELECT 1 FROM lesson_bundle_versions_final_explanation_rubric AS rubric
          WHERE rubric._parent_id = v.id
            AND (${hasText('rubric', 'criterion', 'excellent', 'proficient', 'developing', 'below_expectations')})
        )
      ) AS "hasFinal",
      (${hasText('v', 'summary_table_sub_strand', 'summary_table_driving_question')}
        OR EXISTS (
          SELECT 1 FROM lesson_bundle_versions_summary_table_lessons AS lesson
          WHERE lesson._parent_id = v.id
            AND (lesson.number IS NOT NULL OR ${hasText('lesson', 'title', 'observed', 'learned', 'explained')})
        )
      ) AS "hasSummary"
    FROM lesson_bundle_versions v
    WHERE v.id IN (${sqlIdList(readableIds)})
  `)
  return new Map(
    rowsOf(result).map(({ id, hasFinal, hasSummary }) => [
      Number(id),
      deliverablesForContent(hasFinal === true, hasSummary === true),
    ]),
  )
}
