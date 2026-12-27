import { setTimeout as delay } from 'node:timers/promises'
import { sql } from '@payloadcms/db-postgres'
import { commitTransaction, createLocalReq, initTransaction, killTransaction } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { writePrepared } from '../../src/ingest/write'
import { releaseFingerprint } from '../../src/lib/identity/releaseFingerprint'
import { drizzleOf, rowsOf } from '../helpers/db'
import {
  createUserVerified,
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { whileRowLocked } from '../helpers/rowLocks'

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

const postAs = (action: string, token?: string, body?: object) =>
  fetch(url(`/api/getting-started/${action}`), {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `JWT ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

const post = (action: string, role?: RoleKey, body?: object) =>
  postAs(action, role && tokens[role], body)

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

  const welcomeActions = ['remind', 'read-site'] as const

  it.each(welcomeActions)(
    'persists %s before the same administrator’s import commits',
    async (action) => {
      const { payload, subjectGrade, subject } = fx
      const uploaderId = fx.users.siteAdmin.id
      const title = `${MARK}Welcome during import ${action}`
      const substrandId = action === 'remind' ? '99.2' : '99.3'
      const taxonomy = { subject: subject.name, grade: subjectGrade.grade }
      const content = minimalBundleContent()
      const data = {
        ...content,
        title,
        meta: {
          ...content.meta,
          ...taxonomy,
          titleDoc: title,
          substrand_id: substrandId,
          substrand_name: title,
        },
      }
      const before = await account('siteAdmin')
      const expected =
        action === 'remind'
          ? { adminWelcomeDeferredAt: expect.any(String), siteWelcomeRead: before.siteWelcomeRead }
          : { siteWelcomeRead: true, adminWelcomeDeferredAt: before.adminWelcomeDeferredAt }
      expect(before).not.toMatchObject(expected)

      const req = await createLocalReq({}, payload)
      expect(await initTransaction(req)).toBe(true)
      const deadline = new AbortController()
      let saving: Promise<Response> | undefined
      try {
        const {
          bundles: [imported],
        } = await writePrepared(
          payload,
          [
            {
              name: `${action}.json`,
              data,
              subjectGrade: subjectGrade.id,
              taxonomy,
              substrandId,
              existingPlanId: null,
              binding: null,
              identity: null,
              warnings: [],
              fingerprint: releaseFingerprint(data),
            },
          ],
          { uploaderId, deferPrewarm: () => {} },
          req,
        )
        expect(imported).toMatchObject({ official: true, semver: '1.0.0' })
        // The import has written the uploader FK on its connection. Keep that transaction open
        // until after the wire response and an independent read of the saved preference.
        const plan = await payload.findByID({
          collection: 'lesson-plans',
          id: imported.id,
          depth: 0,
          req,
        })
        expect(plan).toMatchObject({
          officialChangedBy: uploaderId,
          officialChangeSource: 'upload',
        })
        // Prove this fixture would block the old lock before testing the wire response.
        await expect(
          drizzleOf(payload).execute(
            sql`SELECT id FROM users WHERE id = ${uploaderId} FOR UPDATE NOWAIT`,
          ),
        ).rejects.toMatchObject({ cause: { code: '55P03' } })
        saving = post(action, 'siteAdmin')
        const response = await Promise.race([
          saving,
          delay(10_000, undefined, { signal: deadline.signal }),
        ])
        expect(response?.status, `${action} must complete before the import commits`).toBe(200)
        expect(await readAccount('siteAdmin', 'siteAdmin')).toMatchObject(expected)
        await commitTransaction(req)
      } finally {
        deadline.abort()
        await killTransaction(req)
        await saving
      }

      expect((await checklist())?.finished).toBe(false)
      expect((await account('teacher')).siteWelcomeRead).toBe(false)
    },
  )

  describe.each(welcomeActions)('%s while the caller loses access', (action) => {
    it.each([
      ['demoted', (id: number) => sql`DELETE FROM users_roles WHERE parent_id = ${id}`],
      ['disabled', (id: number) => sql`UPDATE users SET sign_in_disabled = true WHERE id = ${id}`],
      ['signed out', (id: number) => sql`DELETE FROM users_sessions WHERE _parent_id = ${id}`],
    ] as const)(
      'refuses a caller who is %s while waiting for the account lock',
      async (change, revoke) => {
        const { payload } = fx
        const admin = await createUserVerified(payload, {
          name: `${MARK}Waiting Administrator`,
          email: `${MARK}${action}-${change.replace(' ', '-')}@example.com`.toLowerCase(),
          password: fx.password,
          roles: ['siteAdmin'],
        })
        const token = await login(admin.email, fx.password)
        const readAdmin = () => payload.findByID({ collection: 'users', id: admin.id, depth: 0 })
        const before = await readAdmin()
        let saving: Promise<Response> | undefined
        try {
          await whileRowLocked(payload, 'users', admin.id, async (tx) => {
            const [{ pid }] = rowsOf<{ pid: number }>(
              await tx.execute(sql`SELECT pg_backend_pid() AS pid`),
            )
            await tx.execute(revoke(admin.id))
            saving = postAs(action, token)
            // Prove the request authenticated and reached the lock before committing the change.
            await expect
              .poll(
                async () => {
                  const waiters = await drizzleOf(payload).execute(sql`
                    SELECT pid FROM pg_stat_activity
                    WHERE wait_event_type = 'Lock' AND ${pid} = ANY(pg_blocking_pids(pid))
                  `)
                  return rowsOf(waiters).length
                },
                { timeout: 10_000 },
              )
              .toBeGreaterThan(0)
          })
        } finally {
          // Drain the request after the lock is released even when the barrier assertion fails.
          await saving
        }
        expect((await saving)?.status).toBe(403)
        expect(await readAdmin()).toMatchObject({
          siteWelcomeRead: before.siteWelcomeRead,
          adminWelcomeDeferredAt: before.adminWelcomeDeferredAt,
        })
      },
    )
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
