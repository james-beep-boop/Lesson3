/**
 * The Roles & Access table's projection (issue 1141). A Subject Administrator sees every cell, but
 * `groups`, which the panel offers controls for, keeps only their own subject-grades, and the table
 * carries names and counts alone. `tests/int/editorGroupsAccess.int.spec.ts` pins the email boundary
 * against a database; this pins the shape without one.
 */
import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { buildRolesAccess } from '@/lib/editorGroups'
import type { User } from '@/payload-types'

const user = (id: number, name: string, assignments: [number, string][], roles: string[] = []) => ({
  id,
  name,
  email: `person${id}@school.test`,
  roles,
  assignments: assignments.map(([subjectGrade, role]) => ({ subjectGrade, role })),
  updatedAt: 'T',
  collection: 'users',
})

const biologyAdmin = user(1, 'Ruth Njeri', [[10, 'subjectAdmin']])
const siteAdmin = user(5, 'Site Admin', [[12, 'editor']], ['siteAdmin'])
const docs: Record<string, ({ id: number } & Record<string, unknown>)[]> = {
  users: [
    biologyAdmin,
    user(2, 'Peter Kamau', [
      [10, 'editor'],
      [12, 'subjectAdmin'],
      // Both rows on one subject-grade: one person, counted once.
      [12, 'editor'],
    ]),
    user(3, 'Mary Wambui', [[12, 'editor']]),
    siteAdmin,
  ],
  subjects: [
    { id: 1, name: 'Biology' },
    { id: 2, name: 'Physics' },
    { id: 3, name: 'No grades yet' },
  ],
  'subject-grades': [
    { id: 10, subject: 1, grade: 10, displayName: 'Biology — Grade 10' },
    { id: 7, subject: 1, grade: 7, displayName: 'Biology — Grade 7' },
    { id: 12, subject: 2, grade: 12, displayName: 'Physics — Grade 12' },
  ],
  'lesson-plans': [{ id: 1, subjectGrade: 10 }],
}
const payload = {
  find: async ({
    collection,
    where,
  }: {
    collection: string
    where?: { id?: { in: number[] } }
  }) => ({
    docs: docs[collection].filter(({ id }) => !where?.id || where.id.in.includes(id)),
  }),
} as unknown as Payload

const build = (caller: object) => buildRolesAccess({ payload, user: caller as User })

describe('the Roles & Access table', () => {
  it('shows a Subject Administrator every cell, but opens only their own', async () => {
    const access = await build(biologyAdmin)
    expect(access.groups.map(({ sgId }) => sgId)).toEqual([10])
    expect(access.table!.rows).toEqual([
      { id: 1, name: 'Biology', cells: { 7: { id: 7 }, 10: { id: 10 } } },
      { id: 2, name: 'Physics', cells: { 12: { id: 12 } } },
    ])
    expect(access.table!.summaries).toEqual({
      7: { administrators: [], canEdit: 0 },
      10: { administrators: ['Ruth Njeri'], canEdit: 2 },
      12: { administrators: ['Peter Kamau'], canEdit: 2 },
    })
    expect(JSON.stringify(access.table)).not.toContain('@')
  })

  it('gives a Site Administrator the same table, with every cell to open', async () => {
    const access = await build(siteAdmin)
    expect(access.table).toEqual((await build(biologyAdmin)).table)
    expect(access.groups.map(({ sgId }) => sgId).sort((a, b) => a - b)).toEqual([7, 10, 12])
  })

  it('lists Grades 10 to 12 and any other in use, grey until they have lesson plans', async () => {
    expect((await build(siteAdmin)).table!.columns).toEqual([
      { grade: 7, comingLater: true },
      { grade: 10, comingLater: false },
      { grade: 11, comingLater: true },
      { grade: 12, comingLater: true },
    ])
  })

  it('gives a Teacher with editing access no table', async () => {
    expect((await build(user(9, 'Teacher', [[10, 'editor']]))).table).toBeUndefined()
  })
})
