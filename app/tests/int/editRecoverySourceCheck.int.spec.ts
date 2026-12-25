/**
 * `edit_recovery`'s CHECK constraints (EDIT_RECOVERY_CHECKS; DECISIONS 2026-11-28) and the migration
 * that adds them. Deck drafts made `source_version_id` and `lesson_plan_id` nullable, and both version
 * FKs are `ON DELETE SET NULL`. Without these checks a version delete that skipped the cascade hook
 * left a row with no source, and the kernel's read-back then threw for the expiry sweep and for the
 * owner's "Your drafts" list.
 *
 * Raw SQL throughout: the point is what the DATABASE refuses, so the Local API and its hooks must not
 * be in the way. The schema here is built by `push` from `payload.config.ts`, which is why the
 * migration is also run directly below rather than trusted to match.
 */
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { sql } from '@payloadcms/db-postgres'

import { down, up } from '../../src/migrations/20261128_060000_edit_recovery_source_check'
import { drizzleOf, rowsOf } from '../helpers/db.js'
import { makeRecoveryVersion } from '../helpers/editRecovery.js'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures.js'

const ONE_SOURCE = 'edit_recovery_one_source_check'
const LESSON_PLAN = 'edit_recovery_lesson_plan_check'

let fx: RoleFixture
let constraintsPresent = true
const db = () => drizzleOf(fx.payload)
const migrationArgs = () => ({ db: db() }) as Parameters<typeof up>[0]

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 120_000)

afterAll(async () => {
  if (fx && !constraintsPresent) await up(migrationArgs())
  await fx?.teardown()
})

/** The Postgres error under drizzle's wrapper: `code` and `constraint` from node-postgres. */
async function pgRefusal(work: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await work
  } catch (error) {
    for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
      const { code, constraint } = e as { code?: unknown; constraint?: unknown }
      if (typeof code === 'string' && /^\d{5}$/.test(code)) {
        return { code, constraint: typeof constraint === 'string' ? constraint : undefined }
      }
    }
    throw error
  }
  throw new Error('expected the database to refuse this statement')
}

const insertRow = (row: {
  userId: number
  sourceVersionId: number | null
  lessonPlanId: number | null
}) =>
  db().execute(sql`
    INSERT INTO edit_recovery
      (user_id, source_version_id, lesson_plan_id, generation, revision,
       base_updated_at, schema_version, content)
    VALUES (${row.userId}, ${row.sourceVersionId}, ${row.lessonPlanId}, 1, 1, NOW(), 'test-check',
            ${JSON.stringify({ marker: `${MARK}source-check` })}::jsonb)
    RETURNING id
  `)

const rowById = async (id: number) =>
  rowsOf<{ source_version_id: number | null; lesson_plan_id: number | null }>(
    await db().execute(
      sql`SELECT source_version_id, lesson_plan_id FROM edit_recovery WHERE id = ${id}`,
    ),
  )[0]

const newVersion = (semver: string) =>
  makeRecoveryVersion(fx.payload, {
    planId: fx.plan.id,
    subjectGradeId: fx.subjectGrade.id,
    sourceVersionId: fx.version.id,
    semver,
    titlePrefix: 'ER-CHECK-',
  })

describe('edit_recovery refuses rows that belong to no version, or to the wrong plan', () => {
  it('refuses a row with neither a plan version nor a deck version', async () => {
    const refusal = await pgRefusal(
      insertRow({ userId: fx.users.editor.id, sourceVersionId: null, lessonPlanId: null }),
    )
    expect(refusal).toEqual({ code: '23514', constraint: ONE_SOURCE })
  })

  it('refuses a plan-version row without its lesson plan', async () => {
    const refusal = await pgRefusal(
      insertRow({ userId: fx.users.editor.id, sourceVersionId: fx.version.id, lessonPlanId: null }),
    )
    expect(refusal).toEqual({ code: '23514', constraint: LESSON_PLAN })
  })

  it('refuses a lesson plan on a row with no plan version', async () => {
    const refusal = await pgRefusal(
      insertRow({ userId: fx.users.editor.id, sourceVersionId: null, lessonPlanId: fx.plan.id }),
    )
    expect(refusal.code).toBe('23514')
  })
})

describe('deleting a version without the cascade hook fails instead of orphaning the draft', () => {
  it('a raw DELETE is refused and the draft survives; the hooked delete still removes both', async () => {
    const version = await newVersion('1.0.611')
    // Normally removed by the hooked delete below; this covers a failure before that line.
    onTestFinished(async () => {
      await fx.payload
        .delete({ collection: 'lesson-bundle-versions', id: version.id, overrideAccess: true })
        .catch((error: { status?: number }) => {
          if (error?.status !== 404) throw error
        })
    })
    const [row] = rowsOf<{ id: number }>(
      await insertRow({
        userId: fx.users.editor.id,
        sourceVersionId: version.id,
        lessonPlanId: fx.plan.id,
      }),
    )

    // Skips `cascadeDeleteVersionRecovery`, as any non-Payload delete would. `ON DELETE SET NULL`
    // would empty `source_version_id`; both checks then refuse, and Postgres names the first it tests.
    const refusal = await pgRefusal(
      db().execute(sql`DELETE FROM lesson_bundle_versions WHERE id = ${version.id}`),
    )
    expect(refusal.code).toBe('23514')
    expect([ONE_SOURCE, LESSON_PLAN]).toContain(refusal.constraint)
    expect(await rowById(row.id), 'the draft still points at its version').toEqual({
      source_version_id: version.id,
      lesson_plan_id: fx.plan.id,
    })

    await fx.payload.delete({
      collection: 'lesson-bundle-versions',
      id: version.id,
      overrideAccess: true,
    })
    expect(await rowById(row.id), 'the cascade hook removed the draft').toBeUndefined()
  })
})

describe('migration 20261128_060000 repairs existing rows before adding the checks', () => {
  it('deletes rows with no version, refills a missing lesson plan, and restores both checks', async () => {
    const version = await newVersion('1.0.612')
    onTestFinished(async () => {
      if (!constraintsPresent) {
        await up(migrationArgs())
        constraintsPresent = true
      }
      await fx.payload
        .delete({ collection: 'lesson-bundle-versions', id: version.id, overrideAccess: true })
        .catch((error: { status?: number }) => {
          if (error?.status !== 404) throw error
        })
    })

    await down(migrationArgs())
    constraintsPresent = false
    // What the gap allowed: an orphan from a hook-skipping version delete, and a plan draft whose
    // lesson plan id went missing.
    const [orphan] = rowsOf<{ id: number }>(
      await insertRow({ userId: fx.users.teacher.id, sourceVersionId: null, lessonPlanId: null }),
    )
    const [planless] = rowsOf<{ id: number }>(
      await insertRow({
        userId: fx.users.editor.id,
        sourceVersionId: version.id,
        lessonPlanId: null,
      }),
    )

    await up(migrationArgs())
    constraintsPresent = true

    expect(await rowById(orphan.id), 'the row with no version is deleted').toBeUndefined()
    expect(await rowById(planless.id), 'the plan draft is kept, with its plan refilled').toEqual({
      source_version_id: version.id,
      lesson_plan_id: fx.plan.id,
    })
    const constraints = rowsOf<{ conname: string }>(
      await db().execute(sql`
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.edit_recovery'::regclass AND contype = 'c'
        ORDER BY conname
      `),
    ).map((c) => c.conname)
    expect(constraints).toEqual([LESSON_PLAN, ONE_SOURCE])
  })
})
