import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { login, url } from '../helpers/httpWire'
import { setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'

let fx: RoleFixture
let subjectGradeId: number
let original: Awaited<ReturnType<typeof checklist>>
const tokens: Partial<Record<RoleKey, string>> = {}

async function checklist() {
  const settings = await fx.payload.findGlobal({ slug: 'system-settings', depth: 0 })
  return settings.gettingStarted
}

const account = (role: RoleKey) =>
  fx.payload.findByID({ collection: 'users', id: fx.users[role].id, depth: 0 })

const getUsers = (role: RoleKey, suffix: string) =>
  fetch(url(`/api/users${suffix}`), { headers: { Authorization: `JWT ${tokens[role]}` } })

async function readAccount(viewer: RoleKey, target: RoleKey) {
  const response = await getUsers(viewer, `/${fx.users[target].id}?depth=0`)
  expect(response.status).toBe(200)
  return response.json()
}

const post = (action: string, role?: RoleKey, body?: object) =>
  fetch(url(`/api/getting-started/${action}`), {
    method: 'POST',
    headers: {
      ...(role ? { Authorization: `JWT ${tokens[role]}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
  original = await checklist()
  await fx.payload.updateGlobal({
    slug: 'system-settings',
    data: {
      gettingStarted: {
        finished: false,
        panelHidden: false,
        download: false,
        subjectAdmins: false,
        discussions: false,
      },
    },
  })
  // An authenticated actor is required for the real provenance hook to stamp a new grant.
  const grade = await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  subjectGradeId = grade.id
  await fx.payload.update({
    collection: 'users',
    id: fx.users.subjectAdmin.id,
    data: { assignments: [] },
    user: fx.users.siteAdmin,
  })
  await fx.payload.update({
    collection: 'users',
    id: fx.users.subjectAdmin.id,
    data: {
      assignments: [
        { subjectGrade: fx.subjectGrade.id, role: 'subjectAdmin' },
        { subjectGrade: grade.id, role: 'subjectAdmin' },
      ],
    },
    user: fx.users.siteAdmin,
  })
  const roles = ['siteAdmin', 'subjectAdmin', 'teacher'] as const
  for (const role of roles) tokens[role] = await login(fx.users[role].email, fx.password)
})

afterAll(async () => {
  if (!fx) return
  await fx.payload.updateGlobal({ slug: 'system-settings', data: { gettingStarted: original } })
  if (subjectGradeId) await fx.payload.delete({ collection: 'subject-grades', id: subjectGradeId })
  await fx.teardown()
})

describe('getting started over HTTP', () => {
  const panelActions = [
    ['mark-done', { item: 'download' }],
    ['hide', undefined],
    ['show', undefined],
  ] as const

  it('returns 401 for signed-out writes', async () => {
    for (const [action, body] of panelActions)
      expect((await post(action, undefined, body)).status).toBe(401)
    for (const action of ['read-site', 'read-grant', 'remind'])
      expect((await post(action)).status).toBe(401)
  })

  it('refuses panel changes and site welcome completion from teachers and subject-grade administrators', async () => {
    const before = await checklist()
    for (const role of ['teacher', 'subjectAdmin'] as const) {
      for (const [action, body] of panelActions)
        expect((await post(action, role, body)).status).toBe(403)
      expect((await post('read-site', role)).status).toBe(403)
    }
    expect((await post('remind', 'teacher')).status).toBe(403)
    expect((await post('read-grant', 'teacher')).status).toBe(403)
    expect(await checklist()).toEqual(before)
  })

  it('returns 404 for unknown actions and for trying to mark any automatic item done', async () => {
    expect((await post('other-action', 'siteAdmin')).status).toBe(404)
    for (const item of [
      'secondAdmin',
      'backups',
      'schoolName',
      'upload',
      'teachers',
      'panelHidden',
      'finished',
    ]) {
      expect((await post('mark-done', 'siteAdmin', { item })).status).toBe(404)
    }
  })

  it('records independent panel changes and hides the panel site-wide', async () => {
    const beforeUpdatedAt = (await fx.payload.findGlobal({ slug: 'system-settings', depth: 0 }))
      .updatedAt
    const responses = await Promise.all([
      post('mark-done', 'siteAdmin', { item: 'download' }),
      post('mark-done', 'siteAdmin', { item: 'subjectAdmins' }),
      post('mark-done', 'siteAdmin', { item: 'discussions' }),
      post('hide', 'siteAdmin'),
    ])
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200, 200])
    expect(await checklist()).toEqual({
      finished: false,
      panelHidden: true,
      download: true,
      subjectAdmins: true,
      discussions: true,
    })
    expect((await fx.payload.findGlobal({ slug: 'system-settings', depth: 0 })).updatedAt).toBe(
      beforeUpdatedAt,
    )
  })

  it('lets a Site administrator bring back a hidden setup panel', async () => {
    expect((await post('hide', 'siteAdmin')).status).toBe(200)
    expect(await checklist()).toMatchObject({ finished: false, panelHidden: true })

    const response = await post('show', 'siteAdmin')
    expect(response.status).toBe(200)
    expect(await checklist()).toMatchObject({ finished: false, panelHidden: false })
  })

  it('records reminders per account and completes the site welcome', async () => {
    expect((await post('remind', 'siteAdmin')).status).toBe(200)
    expect((await account('siteAdmin')).adminWelcomeDeferredAt).toBeTruthy()
    expect((await account('siteAdmin')).siteWelcomeRead).toBe(false)
    expect((await post('read-site', 'siteAdmin')).status).toBe(200)
    expect((await checklist())?.finished).toBe(false)
    expect((await account('siteAdmin')).siteWelcomeRead).toBe(true)
    expect((await account('teacher')).siteWelcomeRead).toBe(false)
    expect(await readAccount('siteAdmin', 'siteAdmin')).toMatchObject({
      siteWelcomeRead: true,
      adminWelcomeDeferredAt: expect.any(String),
    })
  })

  it('acknowledges the current grants together and refuses a batch containing a stale grant', async () => {
    const assignments = (await account('subjectAdmin')).assignments ?? []
    const grantedAt = assignments.find((a) => a.subjectGrade === subjectGradeId)?.grantedAt
    const other = {
      subjectGradeId: fx.subjectGrade.id,
      grantedAt: assignments.find((a) => a.subjectGrade === fx.subjectGrade.id)?.grantedAt,
    }
    expect(grantedAt).toBeTruthy()
    expect(other.grantedAt).toBeTruthy()
    const grants = [{ subjectGradeId, grantedAt }, other]
    const unread = (await account('subjectAdmin')).adminGrantReads
    expect((await post('read-grant', undefined, { grants })).status).toBe(401)
    expect((await post('read-grant', 'teacher', { grants })).status).toBe(403)
    expect(
      (
        await post('read-grant', 'subjectAdmin', {
          grants: [grants[0], { ...other, grantedAt: '2026-01-01T00:00:00Z' }],
        })
      ).status,
    ).toBe(404)
    expect((await account('subjectAdmin')).adminGrantReads).toEqual(unread)
    expect((await post('read-grant', 'siteAdmin', { subjectGradeId, grantedAt })).status).toBe(404)
    expect((await post('read-grant', 'subjectAdmin', { grants })).status).toBe(200)
    // Old tabs can still acknowledge one grant. Retrying leaves both grants read.
    expect((await post('read-grant', 'subjectAdmin', { subjectGradeId, grantedAt })).status).toBe(
      200,
    )
    for (const viewer of ['siteAdmin', 'subjectAdmin'] as const) {
      expect((await readAccount(viewer, 'subjectAdmin')).adminGrantReads).toEqual([
        expect.objectContaining(other),
        expect.objectContaining({ subjectGradeId, grantedAt }),
      ])
    }
    expect(await readAccount('teacher', 'subjectAdmin')).not.toHaveProperty('adminGrantReads')
  })

  it.each(['teacher', 'subjectAdmin'] as const)(
    'keeps administrator welcome state private in the user directory for %s',
    async (viewer) => {
      const id = fx.users.siteAdmin.id
      const response = await getUsers(viewer, `?depth=0&where[id][equals]=${id}`)
      expect(response.status).toBe(200)
      const { docs } = await response.json()
      expect(docs).toEqual([expect.objectContaining({ id })])

      const individual = await readAccount(viewer, 'siteAdmin')
      for (const field of ['siteWelcomeRead', 'adminWelcomeDeferredAt', 'adminGrantReads']) {
        expect(docs[0]).not.toHaveProperty(field)
        expect(individual).not.toHaveProperty(field)
      }

      for (const field of [
        'siteWelcomeRead',
        'adminWelcomeDeferredAt',
        'adminGrantReads.subjectGradeId',
        'adminGrantReads.grantedAt',
      ]) {
        expect((await getUsers(viewer, `?where[${field}][exists]=true`)).status).toBe(400)
        expect((await getUsers(viewer, `?sort=${field}`)).status).toBe(400)
      }
    },
  )
})
