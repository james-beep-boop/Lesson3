/**
 * Issue 770: the version-rounds migration's real up and down on the disposable integration DB.
 *
 * `up` puts every existing row in round 1 with nothing replaced and moves version numbers to be
 * unique per (parent, round, semver). `down` refuses once anything was replaced (a parent in round 2
 * or later), because the old (parent, semver) index cannot hold two rounds that share a number.
 */
import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { down, up } from '../../src/migrations/20261212_142744_version_rounds'
import { drizzleOf, rowsOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)
afterAll(async () => {
  await fx?.teardown()
})

const TABLES = ['lesson_plans', 'lesson_bundle_versions', 'decks', 'deck_versions'] as const
const VERSION_TABLES = ['lesson_bundle_versions', 'deck_versions'] as const

async function columns() {
  return rowsOf<{
    table_name: string
    column_name: string
    column_default: string | null
    is_nullable: string
  }>(
    await drizzleOf(fx.payload).execute(sql`
      SELECT table_name, column_name, column_default, is_nullable
        FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name IN ('lesson_plans', 'lesson_bundle_versions', 'decks', 'deck_versions')
         AND column_name IN ('round', 'replaced_at')
    `),
  )
}

async function indexes() {
  const rows = rowsOf<{ indexname: string; indexdef: string }>(
    await drizzleOf(fx.payload).execute(sql`
      SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = current_schema()
         AND tablename IN ('lesson_bundle_versions', 'deck_versions')
    `),
  )
  return new Map(rows.map((row) => [row.indexname, row.indexdef]))
}

it('refuses to undo after a replace, then undoes and redoes with every row in round 1', async () => {
  const db = drizzleOf(fx.payload)
  const args = { db, payload: fx.payload, req: {} } as never
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      lessonNumber: 1,
      substrandId: fx.version.meta?.substrand_id ?? '99.1',
      title: `${MARK}Rounds migration presentation`,
      importFingerprint: 'rounds-migration-test',
    },
    overrideAccess: true,
  })

  // A replaced plan, then a replaced presentation: each alone blocks the undo, and nothing changes.
  for (const [table, id] of [
    ['lesson_plans', fx.plan.id],
    ['decks', deck.id],
  ] as const) {
    await db.execute(sql`UPDATE ${sql.identifier(table)} SET round = 2 WHERE id = ${id}`)
    await expect(down(args)).rejects.toThrow(/Cannot undo version rounds/)
    expect((await columns()).length).toBe(6)
    expect((await indexes()).has('lessonPlan_round_semver_idx')).toBe(true)
    await db.execute(sql`UPDATE ${sql.identifier(table)} SET round = 1 WHERE id = ${id}`)
  }

  await down(args)
  expect(await columns()).toEqual([])
  const before = await indexes()
  expect(before.get('lessonPlan_semver_idx')).toMatch(/UNIQUE INDEX .* \(lesson_plan_id, semver\)$/)
  expect(before.get('deck_semver_idx')).toMatch(/UNIQUE INDEX .* \(deck_id, semver\)$/)
  for (const name of ['lessonPlan_round_semver_idx', 'deck_round_semver_idx']) {
    expect(before.has(name)).toBe(false)
  }

  await up(args)
  const added = await columns()
  for (const table of TABLES) {
    expect(added.find((c) => c.table_name === table && c.column_name === 'round')).toMatchObject({
      column_default: '1',
      is_nullable: 'NO',
    })
  }
  for (const table of VERSION_TABLES) {
    expect(
      added.find((c) => c.table_name === table && c.column_name === 'replaced_at'),
    ).toMatchObject({ column_default: null, is_nullable: 'YES' })
  }
  const after = await indexes()
  expect(after.get('lessonPlan_round_semver_idx')).toMatch(
    /UNIQUE INDEX .* \(lesson_plan_id, round, semver\)$/,
  )
  expect(after.get('deck_round_semver_idx')).toMatch(/UNIQUE INDEX .* \(deck_id, round, semver\)$/)
  for (const name of ['lessonPlan_semver_idx', 'deck_semver_idx']) {
    expect(after.has(name)).toBe(false)
  }
  for (const name of ['lesson_bundle_versions_replaced_at_idx', 'deck_versions_replaced_at_idx']) {
    expect(after.has(name)).toBe(true)
  }

  // Existing rows are all round 1, nothing replaced.
  const [state] = rowsOf<{ plans: number; versions: number; decks: number; replaced: number }>(
    await db.execute(sql`
      SELECT (SELECT count(*) FROM lesson_plans WHERE round <> 1)::int AS plans,
             (SELECT count(*) FROM lesson_bundle_versions WHERE round <> 1)::int AS versions,
             (SELECT count(*) FROM decks WHERE round <> 1)::int AS decks,
             ((SELECT count(*) FROM lesson_bundle_versions WHERE replaced_at IS NOT NULL)
               + (SELECT count(*) FROM deck_versions WHERE replaced_at IS NOT NULL))::int AS replaced
    `),
  )
  expect(state).toEqual({ plans: 0, versions: 0, decks: 0, replaced: 0 })

  // The same number can now exist once per round, and still only once within a round.
  const copy = (round: number) =>
    db.execute(sql`
      INSERT INTO lesson_bundle_versions
        (lesson_plan_id, subject_grade_id, semver, title, round, updated_at, created_at)
      SELECT lesson_plan_id, subject_grade_id, semver, ${`${MARK}Round ${round} copy`}, ${round},
             now(), now()
        FROM lesson_bundle_versions WHERE id = ${fx.version.id}
    `)
  await copy(2)
  await expect(copy(2)).rejects.toThrow()
  await expect(copy(1)).rejects.toThrow()
  await db.execute(sql`DELETE FROM lesson_bundle_versions WHERE title = ${`${MARK}Round 2 copy`}`)
}, 60_000)
