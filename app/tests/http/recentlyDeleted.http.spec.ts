import { randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, expect, it } from 'vitest'

import type { DeletedItem } from '../../src/lib/deletedItems'
import { drizzleOf } from '../helpers/db'
import {
  MARK,
  createVersionFixture,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'

const api = `${process.env.E2E_BASE_URL ?? 'http://app:3000'}/api`
const tokens: Partial<Record<RoleKey, string>> = {}
let fx: RoleFixture

function wire(path: string, role?: RoleKey, method = 'GET') {
  return fetch(api + path, {
    method,
    headers: role ? { Authorization: `JWT ${tokens[role]}` } : undefined,
  })
}

async function list(role: RoleKey): Promise<DeletedItem[]> {
  const response = await wire('/recently-deleted', role)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  return (await response.json()).items.filter((item: DeletedItem) => item.title.startsWith(MARK))
}

const restore = (id: string, role?: RoleKey) =>
  wire(`/recently-deleted/${id}/restore`, role, 'POST')

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', 'subjectAdmin', 'editor', 'teacher'] as const) {
    const response = await fetch(api + '/users/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
    })
    expect(response.status).toBe(200)
    tokens[role] = (await response.json()).token
  }
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

it('scopes listing and restore to current delete rights', async () => {
  const candidate = (semver: string, author: RoleKey) =>
    createVersionFixture(fx.payload, {
      planId: fx.plan.id,
      subjectGradeId: fx.subjectGrade.id,
      authorId: fx.users[author].id,
      semver,
    })
  const own = await candidate('1.0.7', 'editor')
  const someoneElses = await candidate('1.0.8', 'siteAdmin')
  const demoted = await candidate('1.0.9', 'editor')
  // A different subject-grade makes the grade ceiling independent of the author ceiling.
  const outside = await fx.payload.create({
    collection: 'subject-grades',
    data: { grade: 11, subject: fx.subject.id },
  })
  const outsidePlan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { subjectGrade: outside.id, title: `${MARK}Outside grade` },
  })
  const outsideVersion = await createVersionFixture(fx.payload, {
    planId: outsidePlan.id,
    subjectGradeId: outside.id,
    authorId: fx.users.editor.id,
    semver: '9.1.1',
  })
  const whole = await fx.payload.create({
    collection: 'lesson-plans',
    data: { subjectGrade: fx.subjectGrade.id, title: `${MARK}Whole plan` },
  })

  expect((await wire(`/lesson-bundle-versions/${own.id}`, 'editor', 'DELETE')).status).toBe(200)
  for (const version of [someoneElses, demoted, outsideVersion]) {
    expect(
      (await wire(`/lesson-bundle-versions/${version.id}`, 'siteAdmin', 'DELETE')).status,
    ).toBe(200)
  }
  expect((await wire(`/lesson-plans/${whole.id}`, 'siteAdmin', 'DELETE')).status).toBe(200)

  const entries = await list('siteAdmin')
  const find = (label: string) =>
    entries.find((item) => item.version === label || item.title === label)!
  const unknown = randomUUID()
  expect((await wire('/recently-deleted')).status).toBe(401)
  expect((await restore(find(own.semver).id)).status).toBe(401)
  expect((await wire('/recently-deleted', 'teacher')).status).toBe(403)
  for (const id of [find(own.semver).id, unknown]) {
    expect((await restore(id, 'teacher')).status).toBe(403)
  }
  expect((await restore(unknown, 'siteAdmin')).status).toBe(404)

  const teacherList = (await list('editor')).map(({ id }) => id)
  for (const item of [own, demoted]) expect(teacherList).toContain(find(item.semver).id)
  for (const item of [someoneElses, outsideVersion]) {
    const { id } = find(item.semver)
    expect(teacherList).not.toContain(id)
    expect((await restore(id, 'editor')).status).toBe(404)
  }
  const adminList = (await list('subjectAdmin')).map(({ id }) => id)
  for (const item of [whole.title, outsideVersion.semver]) {
    const { id } = find(item)
    expect(adminList).not.toContain(id)
    expect((await restore(id, 'subjectAdmin')).status).toBe(404)
  }

  expect(find(own.semver)).toMatchObject({
    kind: 'lesson-bundle-versions',
    deletedBy: fx.users.editor.name,
    daysLeft: 30,
    section: 'plans',
    subjectGrade: fx.subjectGrade.displayName,
    versions: null,
    wasOfficial: false,
    documentKind: null,
    conflict: null,
  })
  expect(find(whole.title)).toMatchObject({
    kind: 'lesson-plans',
    section: 'plans',
    versions: 0,
    conflict: null,
  })
  expect((await restore(find(own.semver).id, 'editor')).status).toBe(200)
  expect((await restore(find(someoneElses.semver).id, 'subjectAdmin')).status).toBe(200)
  expect((await restore(find(whole.title).id, 'siteAdmin')).status).toBe(200)

  // Reuse the same login token after access is revoked.
  await fx.payload.update({
    collection: 'users',
    id: fx.users.editor.id,
    data: { assignments: [] },
    overrideAccess: true,
  })
  expect((await wire('/recently-deleted', 'editor')).status).toBe(403)
  expect((await restore(find(demoted.semver).id, 'editor')).status).toBe(403)

  const expired = find(outsideVersion.semver).id
  await drizzleOf(fx.payload).execute(
    sql`UPDATE recently_deleted SET deleted_at = now() - interval '31 days' WHERE id = ${expired}`,
  )
  expect((await restore(expired, 'siteAdmin')).status).toBe(404)
  await drizzleOf(fx.payload).execute(sql`DELETE FROM recently_deleted WHERE id = ${expired}`)
  expect((await restore(expired, 'siteAdmin')).status).toBe(404)
}, 60_000)

it('lists the ARES conflict while a newer plan uses the unit and still refuses the restore', async () => {
  const makePlan = (title: string) =>
    fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}${title}`, subjectGrade: fx.subjectGrade.id },
    })
  const old = await makePlan('Deleted ARES plan')
  const unit = `ARES-U-${String(old.id).padStart(8, '0')}`
  const db = drizzleOf(fx.payload)
  const nameUnit = (id: number) =>
    db.execute(sql`UPDATE lesson_plans SET ares_unit_id = ${unit} WHERE id = ${id}`)
  await nameUnit(old.id)
  expect((await wire(`/lesson-plans/${old.id}`, 'siteAdmin', 'DELETE')).status).toBe(200)

  const newer = await makePlan('Newer ARES plan')
  await nameUnit(newer.id)
  const entry = (await list('siteAdmin')).find(({ title }) => title === old.title)!
  const conflict = 'An uploaded lesson plan already uses this ARES unit.'
  expect(entry.conflict).toBe(conflict)
  const response = await restore(entry.id, 'siteAdmin')
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({
    errors: [expect.objectContaining({ message: conflict })],
  })

  expect((await wire(`/lesson-plans/${newer.id}`, 'siteAdmin', 'DELETE')).status).toBe(200)
  expect((await list('siteAdmin')).find(({ id }) => id === entry.id)?.conflict).toBeNull()
  expect((await restore(entry.id, 'siteAdmin')).status).toBe(200)
}, 60_000)
