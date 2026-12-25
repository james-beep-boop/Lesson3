/**
 * Issue 1249: the migration that gives forum posts written before `usage_key` the key of the count row
 * they were added to, so withdrawing one takes its count back. The SQL runs against Postgres in
 * `tests/int/usageCounts.int.spec.ts`; this pins which statements run, and what they read.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it, vi } from 'vitest'

import {
  down,
  stampLegacyForumPosts,
} from '../../src/migrations/20261225_120000_forum_post_usage_keys'

function recordingDb() {
  const dialect = new PgDialect()
  const statements: string[] = []
  const execute = vi.fn(async (query: unknown) => {
    statements.push(dialect.sqlToQuery(query as never).sql)
    return { rows: [] }
  })
  return { db: { execute }, statements }
}

it('gives each post with no key the key of its own count row, for topics and replies', async () => {
  const { db, statements } = recordingDb()
  await stampLegacyForumPosts(db)
  expect(statements).toHaveLength(2)
  const [topics, replies] = statements
  expect(topics).toMatch(/^\s*UPDATE "discussion_topics" AS t\s+SET "usage_key" = \(/)
  expect(topics).toMatch(/WHERE t\."usage_key" IS NULL$/)
  expect(replies).toMatch(/^\s*UPDATE "discussion_replies" AS r\s+SET "usage_key" = \(/)
  expect(replies).toMatch(/WHERE r\."usage_key" IS NULL$/)
})

it('finds the row by the columns a count is written with: forum-post, its Nairobi week, plan key and subject-grade', async () => {
  const { db, statements } = recordingDb()
  await stampLegacyForumPosts(db)
  for (const sql of statements) {
    expect(sql).toContain(`u."action" = 'forum-post'`)
    expect(sql).toContain(`AT TIME ZONE 'Africa/Nairobi'`)
    expect(sql).toContain(`'ares:' || p."ares_unit_id"`)
    expect(sql).toContain(`'plan:' || p."id"`)
    expect(sql).toContain(`u."subject_grade" IS NOT DISTINCT FROM p."subject_grade_id"`)
  }
  // A reply is counted on its topic's plan.
  expect(statements[1]).toContain(`JOIN "discussion_topics" AS topic ON topic."id" = r."topic_id"`)
  expect(statements[1]).toContain(`p."id" = topic."ref_plan_id"`)
})

it('does nothing on the way down: an older release never reads the keys', async () => {
  const { db, statements } = recordingDb()
  await down()
  expect(statements).toEqual([])
  expect(db.execute).not.toHaveBeenCalled()
})
