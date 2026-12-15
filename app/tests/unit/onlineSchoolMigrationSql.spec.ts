/**
 * Issue 897 (review follow-up): the online-school migration's SQL, checked without a database. The
 * database behaviour (a server with an account becomes Online, a new one stays Offline) is pinned in
 * `tests/int/onlineSchoolMigration.int.spec.ts`. This file pins the statement itself: the upgrade
 * rule is "has an account" only. The settings row's age must not be part of it, because a new
 * database and one set up on an earlier release look the same to the migration.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import { up } from '../../src/migrations/20261215_120000_online_school'

/** The SQL text `up` executes, with the same rendering the other migration unit tests use. */
async function upSql(): Promise<string> {
  const dialect = new PgDialect()
  const executed: string[] = []
  await up({
    db: {
      execute: async (query: unknown) => {
        executed.push(dialect.sqlToQuery(query as never).sql)
      },
    },
  } as never)
  return executed.join('\n')
}

describe('online-school migration statement', () => {
  it('adds the flag as false, so a new database reads Offline', async () => {
    expect(await upSql()).toMatch(
      /ALTER TABLE "system_settings" ADD COLUMN "features_online_school" boolean DEFAULT false;/,
    )
  })

  it('sets the flag only for a server with an account', async () => {
    expect(await upSql()).toMatch(
      /UPDATE "system_settings" SET "features_online_school" = true\s+WHERE EXISTS \(SELECT 1 FROM "users"\);/,
    )
  })

  it('does not use the settings row age, which cannot tell a new database from an upgrade', async () => {
    expect(await upSql()).not.toMatch(/created_at|interval|now\(\)/)
  })
})
