/**
 * `autoDemotePriorSubjectAdmins` demotes a previous Subject Administrator only when a save APPOINTS
 * one: it adds a `subjectAdmin` row for a subject-grade where the user did not already hold one.
 *
 * Legacy data can hold two administrators for one subject-grade (D6a is forward-only). Before the fix,
 * any later save of either of them re-ran the demotion and turned the other into a Teacher with
 * editing access. These cases seed that legacy state directly, then save through the Local API as a
 * real actor so the hooks run. The seeding step skips the cascade, so the state is the legacy one and
 * not one the hook produced.
 */
import { describe, it, beforeAll, afterAll, expect } from 'vitest'

import type { SubjectGrade, User } from '@/payload-types'

import {
  MARK,
  createUserVerified,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures.js'

let fx: RoleFixture

/** The stored role values — narrower than `string`, which is what Payload's generated types expect. */
type AssignmentRow = { subjectGrade: number; role: 'subjectAdmin' | 'editor' }

const admin = (subjectGrade: number): AssignmentRow => ({ subjectGrade, role: 'subjectAdmin' })
const editor = (subjectGrade: number): AssignmentRow => ({ subjectGrade, role: 'editor' })

/** Stored rows as `subjectGrade:role` strings, sorted numerically so row order does not matter. */
const rowsOf = async (id: number) => {
  const doc = await fx.payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })
  return ((doc.assignments ?? []) as { subjectGrade: number; role: string }[])
    .sort((a, b) => a.subjectGrade - b.subjectGrade || a.role.localeCompare(b.role))
    .map((a) => `${a.subjectGrade}:${a.role}`)
}

/** A fresh subject-grade per case, so no case sees another's holders. Grades are 1–12. */
const newSubjectGrade = (grade: number): Promise<SubjectGrade> =>
  fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade },
    overrideAccess: true,
  })

/** Through the house helper, which owns `disableVerificationEmail` — see `fixtures.ts`. */
const makeUser = (slug: string) =>
  createUserVerified(fx.payload, {
    email: `${MARK.toLowerCase()}${slug}@example.com`,
    name: `${MARK}${slug}`,
    password: fx.password,
  })

/** Legacy state: write `rows` WITHOUT the demote cascade, so two administrators can coexist. */
const seedLegacy = (userId: number, rows: AssignmentRow[]) =>
  fx.payload.update({
    collection: 'users',
    id: userId,
    data: { assignments: rows },
    overrideAccess: true,
    context: { skipAutoDemote: true },
  })

/** A normal save as a Site Administrator, so the hooks run exactly as they do for a real admin. */
const saveAs = (targetId: number, data: Partial<User>) =>
  fx.payload.update({
    collection: 'users',
    id: targetId,
    data,
    overrideAccess: false,
    user: fx.users.siteAdmin,
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)
afterAll(async () => {
  await fx?.teardown()
})

describe('demotion only on appointment', () => {
  it('a rename of one of two legacy administrators changes neither role', async () => {
    const grade = await newSubjectGrade(4)
    const a = await makeUser('rename-a')
    const b = await makeUser('rename-b')
    await seedLegacy(a.id, [admin(grade.id)])
    await seedLegacy(b.id, [admin(grade.id)])

    await saveAs(a.id, { name: `${MARK}rename-a-renamed` })

    expect(await rowsOf(a.id)).toEqual([`${grade.id}:subjectAdmin`])
    expect(await rowsOf(b.id)).toEqual([`${grade.id}:subjectAdmin`])
  })

  it('an unrelated access change to one of two legacy administrators changes neither role', async () => {
    const grade = await newSubjectGrade(5)
    const other = await newSubjectGrade(6)
    const a = await makeUser('access-a')
    const b = await makeUser('access-b')
    await seedLegacy(a.id, [admin(grade.id)])
    await seedLegacy(b.id, [admin(grade.id)])

    // Keeps the administrator row and adds editing access on another subject-grade.
    await saveAs(a.id, { assignments: [admin(grade.id), editor(other.id)] })

    expect(await rowsOf(a.id)).toEqual([`${grade.id}:subjectAdmin`, `${other.id}:editor`])
    expect(await rowsOf(b.id)).toEqual([`${grade.id}:subjectAdmin`])
  })

  it('appointing a third user still demotes both legacy administrators', async () => {
    const grade = await newSubjectGrade(7)
    const a = await makeUser('appoint-a')
    const b = await makeUser('appoint-b')
    const c = await makeUser('appoint-c')
    await seedLegacy(a.id, [admin(grade.id)])
    await seedLegacy(b.id, [admin(grade.id)])

    await saveAs(c.id, { assignments: [admin(grade.id)] })

    expect(await rowsOf(c.id)).toEqual([`${grade.id}:subjectAdmin`])
    expect(await rowsOf(a.id)).toEqual([`${grade.id}:editor`])
    expect(await rowsOf(b.id)).toEqual([`${grade.id}:editor`])
  })

  it('creating a user as administrator demotes the previous holder', async () => {
    const grade = await newSubjectGrade(10)
    const previous = await makeUser('create-prev')
    await seedLegacy(previous.id, [admin(grade.id)])

    // A create has no prior state, so its administrator row is an appointment.
    const created = await fx.payload.create({
      collection: 'users',
      data: {
        _verified: true,
        teachingGridCompleted: true,
        email: `${MARK.toLowerCase()}create-new@example.com`,
        name: `${MARK}create-new`,
        password: fx.password,
        assignments: [admin(grade.id)],
      } as never,
      disableVerificationEmail: true,
      overrideAccess: false,
      user: fx.users.siteAdmin,
    })

    expect(await rowsOf(created.id)).toEqual([`${grade.id}:subjectAdmin`])
    expect(await rowsOf(previous.id)).toEqual([`${grade.id}:editor`])
  })

  it('an existing administrator granted a second subject-grade demotes only that grade’s holder', async () => {
    const first = await newSubjectGrade(8)
    const second = await newSubjectGrade(9)
    const granted = await makeUser('grant-admin')
    // Legacy co-holder of the FIRST grade: this save does not touch that grade, so they must stay.
    const coHolder = await makeUser('grant-cohold')
    const previousHolder = await makeUser('grant-prev')
    await seedLegacy(granted.id, [admin(first.id)])
    await seedLegacy(coHolder.id, [admin(first.id)])
    await seedLegacy(previousHolder.id, [admin(second.id)])

    await saveAs(granted.id, { assignments: [admin(first.id), admin(second.id)] })

    expect(await rowsOf(granted.id)).toEqual([
      `${first.id}:subjectAdmin`,
      `${second.id}:subjectAdmin`,
    ])
    expect(await rowsOf(previousHolder.id)).toEqual([`${second.id}:editor`])
    expect(await rowsOf(coHolder.id)).toEqual([`${first.id}:subjectAdmin`])
  })
})
