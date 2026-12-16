import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { down, up } from '../../src/migrations/20261216_030553_teaching_subjects'
import { drizzleOf, rowsOf } from '../helpers/db'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

it('backfills assignments and requests in any state without duplicates or Site Administrator entries', async () => {
  const { payload, subject, subjectGrade, users } = fx
  const addGrade = async (grade: number) =>
    (
      await payload.create({
        collection: 'subject-grades',
        data: { subject: subject.id, grade },
      })
    ).id
  const pendingGrade = await addGrade(10)
  const refusedGrade = await addGrade(11)
  const addRequest = (
    requester: number,
    scope: number,
    status: 'pending' | 'approved' | 'refused',
  ) =>
    payload.create({
      collection: 'editing-access-requests',
      data: { requester, subjectGrade: scope, status },
    })
  await addRequest(users.editor.id, subjectGrade.id, 'approved')
  await addRequest(users.teacher.id, pendingGrade, 'pending')
  await addRequest(users.teacher.id, refusedGrade, 'refused')
  await addRequest(users.teacher.id, subjectGrade.id, 'approved')
  await addRequest(users.siteAdmin.id, pendingGrade, 'pending')
  await payload.update({
    collection: 'users',
    id: users.siteAdmin.id,
    data: { assignments: [{ subjectGrade: pendingGrade, role: 'editor' }] },
  })

  // Run the real migration against the previous schema, then roll back both DDL and data.
  type Db = MigrateUpArgs['db']
  const drizzle = drizzleOf(payload) as unknown as {
    transaction: (fn: (db: Db) => Promise<void>) => Promise<void>
  }
  const rollback = new Error('rollback test migration')
  await expect(
    drizzle.transaction(async (db) => {
      const args = { db, payload, req: {} } as MigrateUpArgs
      await down(args)
      await up(args)
      const selected = rowsOf<{ user_id: number; subject_grade_id: number }>(
        await db.execute(sql`
          SELECT parent_id AS user_id, subject_grades_id AS subject_grade_id
          FROM users_rels
          WHERE path = 'teaches' AND parent_id IN (
            ${users.editor.id}, ${users.teacher.id}, ${users.subjectAdmin.id}, ${users.siteAdmin.id}
          )
          ORDER BY "order"
        `),
      )
      const forUser = (id: number) =>
        selected
          .filter(({ user_id }) => user_id === id)
          .map(({ subject_grade_id }) => subject_grade_id)
      expect(forUser(users.editor.id)).toEqual([subjectGrade.id])
      expect(forUser(users.teacher.id)).toEqual([subjectGrade.id, pendingGrade, refusedGrade])
      expect(forUser(users.subjectAdmin.id)).toEqual([subjectGrade.id])
      expect(forUser(users.siteAdmin.id)).toEqual([])
      throw rollback
    }),
  ).rejects.toBe(rollback)
})
