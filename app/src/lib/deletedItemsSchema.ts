import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const deletedItemsTable = pgTable(
  'recently_deleted',
  {
    id: uuid().primaryKey(),
    kind: text().notNull(),
    subject_grade: integer().notNull(),
    author: integer(),
    title: text().notNull(),
    semver: text(),
    deleted_by: text(),
    deleted_at: timestamp({ withTimezone: true, precision: 3 }).defaultNow().notNull(),
    snapshot: jsonb().notNull(),
    replaced: boolean().default(false).notNull(),
    // Copied out of `snapshot` for the Manage list, which must not unpack every held copy (issue 959).
    /** How many versions a whole lesson plan or presentation holds. */
    versions: integer(),
    /** A single lesson-plan version that was the Official one just before the current Official. */
    was_official: boolean().default(false).notNull(),
    /** What a supporting file is, for example `student-materials`. */
    document_kind: text(),
    /** A whole lesson plan's ARES unit. */
    ares_unit_id: text(),
  },
  (table) => [index('recently_deleted_deleted_at_idx').on(table.deleted_at)],
)

export const deletedFilesTable = pgTable(
  'recently_deleted_files',
  {
    filename: text().primaryKey(),
    item_id: uuid()
      .notNull()
      .references(() => deletedItemsTable.id, { onDelete: 'cascade' }),
  },
  (table) => [index('recently_deleted_files_item_id_idx').on(table.item_id)],
)

export const deletedFileCleanupTable = pgTable('recently_deleted_file_cleanup', {
  filename: text().primaryKey(),
})
