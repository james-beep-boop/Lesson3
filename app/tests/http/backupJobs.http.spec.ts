import { afterAll, beforeAll, expect, it } from 'vitest'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

let fx: RoleFixture
let admin: string
const password = 'school fixture password'
const usb = 'usb/weekly/lesson3-20261212T223000Z-weekly.dump.age'
const oldUsb = 'usb-5c0f3a9e1b7d2c46/weekly/lesson3-20261212T222900Z-weekly.dump.age'
const checkUsb = { job: 'check', id: oldUsb, password }
const restore = { job: 'restore', id: oldUsb, password, typed: '2026-12-13' }
const recoveryJobs = [
  checkUsb,
  restore,
  { job: 'status' },
  { job: 'undo', journal: 'a'.repeat(32), typed: 'undo' },
  { job: 'resume', journal: 'a'.repeat(32) },
]
const backupJobs = '/api/backup-control'

const authorization = (token?: string): Record<string, string> =>
  token ? { Authorization: `JWT ${token}` } : {}

const run = (body: unknown, token?: string, base?: string, headers?: Record<string, string>) =>
  fetch(`${base ?? url('')}${backupJobs}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authorization(token), ...headers },
    body: JSON.stringify(body),
  })
const moveOld = (body: unknown, token?: string, base?: string, headers?: Record<string, string>) =>
  fetch(`${base ?? url('')}${backupJobs}/move-old`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authorization(token), ...headers },
    body: JSON.stringify(body),
  })
const recent = (token?: string, base?: string) =>
  fetch(`${base ?? url('')}${backupJobs}/recent`, { headers: authorization(token) })

beforeAll(async () => {
  fx = await setupRoleFixture()
  admin = await login(fx.users.siteAdmin.email, fx.password)
}, 60_000)

afterAll(async () => {
  if (fx) {
    await fx.payload.delete({
      collection: 'backup-jobs',
      where: { actorId: { equals: fx.users.siteAdmin.id } },
    })
    await fx.teardown()
  }
})

it('requires sign-in and a Site administrator for both endpoints', async () => {
  expect((await run({ job: 'list' })).status).toBe(401)
  for (const job of recoveryJobs) expect((await run(job)).status).toBe(401)
  expect((await recent()).status).toBe(401)
  for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
    const token = await login(fx.users[role].email, fx.password)
    expect((await run({ job: 'backup-now' }, token)).status).toBe(403)
    for (const job of recoveryJobs) expect((await run(job, token)).status).toBe(403)
    expect((await recent(token)).status).toBe(403)
  }
})

it('returns 404 on the test app with the switch off', async () => {
  const off = 'http://pdf-private:3000'
  expect((await run({ job: 'list' }, admin, off)).status).toBe(404)
  for (const job of recoveryJobs) expect((await run(job, admin, off)).status).toBe(404)
  expect((await recent(admin, off)).status).toBe(404)
})

it('refuses extra fields and cross-origin requests', async () => {
  expect((await run({ job: 'backup-now', id: usb }, admin)).status).toBe(400)
  expect(
    (await run({ job: 'backup-now' }, admin, undefined, { 'Sec-Fetch-Site': 'cross-site' })).status,
  ).toBe(400)
})

it('lists, runs and records jobs through the host socket', async () => {
  const list = await run({ job: 'list' }, admin)
  expect(list.status).toBe(200)
  expect(await list.json()).toMatchObject({
    result: 'listed',
    backups: [
      { id: usb, place: 'usb', bytes: 125000 },
      {
        id: oldUsb,
        place: 'usb',
        bytes: 100000,
        drive: { label: 'SCHOOL BACKUP', fromAnotherServer: true },
      },
      { place: 'disk', bytes: 23400 },
    ],
  })

  const started = await run({ job: 'backup-now' }, admin)
  expect(started.status).toBe(202)
  const { id } = await started.json()
  const second = await run({ job: 'list' }, admin)
  expect(second.status).toBe(409)
  expect(await second.text()).toContain('A backup job is already running')
  await expect
    .poll(async () => (await (await recent(admin)).json()).jobs[0], { timeout: 10_000 })
    .toMatchObject({
      id,
      job: 'backup-now',
      actorId: fx.users.siteAdmin.id,
      result: 'usb',
    })

  const check = await run(checkUsb, admin)
  expect(check.status).toBe(202)
  const { id: checkId } = await check.json()
  await expect
    .poll(async () => (await (await recent(admin)).json()).jobs[0])
    .toMatchObject({
      id: checkId,
      job: 'check',
      result: 'checked',
    })
  expect(await (await recent(admin)).text()).not.toContain(password)
  expect((await fetch(url('/api/backup-jobs'), { headers: authorization(admin) })).status).toBe(403)
}, 20_000)

it('refuses mistaken confirmations before reaching the host and records recovery results', async () => {
  for (const id of [
    oldUsb.replace('5c0f3a9e1b7d2c46', 'short'),
    oldUsb.replace('weekly/', '../'),
    oldUsb.replace('usb-', '/media/school/'),
  ]) {
    expect((await run({ ...checkUsb, id }, admin)).status).toBe(400)
    expect((await run({ ...restore, id }, admin)).status).toBe(400)
  }
  for (const typed of ['2026-12-12', '2026-12-14', '13 Dec 2026', '']) {
    expect((await run({ ...restore, typed }, admin)).status).toBe(400)
  }
  expect((await run({ ...restore, password: '' }, admin)).status).toBe(400)
  expect((await run({ ...restore, actor: 'Someone else' }, admin)).status).toBe(400)
  expect(
    (
      await run(restore, admin, undefined, {
        'Sec-Fetch-Site': 'cross-site',
      })
    ).status,
  ).toBe(400)
  const response = await run({ job: 'status' }, admin)
  expect(response.status).toBe(200)
  // The socket fixture returns restore-failed here if it ever received a restore with a wrong date.
  expect(await response.json()).toMatchObject({ result: 'status-ready' })

  async function complete(job: object) {
    const response = await run(job, admin)
    expect(response.status).toBe(202)
    const { id } = await response.json()
    await expect
      .poll(
        async () => {
          const data = await (await recent(admin)).json()
          return data.active ? null : data.restore.receipt
        },
        { timeout: 8000 },
      )
      .toMatchObject({
        id,
        actorId: fx.users.siteAdmin.id,
        result: 'restore-finished',
      })
    return id
  }

  const id = await complete(restore)
  const status = await (await recent(admin)).json()
  expect(status.restore.journal).toMatchObject({
    id,
    state: 'provisional',
    canUndo: true,
    backupDate: '2026-12-13',
  })
  expect(status.restore.receipt).toMatchObject({ id, job: 'restore', target: oldUsb })
  expect(JSON.stringify(status)).not.toContain(password)
  expect((await run({ job: 'undo', journal: id, typed: 'Undo' }, admin)).status).toBe(400)
  await complete({ job: 'resume', journal: id })
  await complete({ job: 'undo', journal: id, typed: 'undo' })
  expect((await (await recent(admin)).json()).restore.journal).toMatchObject({
    id,
    state: 'undone',
    canUndo: false,
  })
}, 30_000)

it('moves old backups aside only for a Site administrator who types their password again', async () => {
  const disk = { place: 'disk', refusal: 'a1'.repeat(32), password: fx.password }
  expect((await moveOld(disk)).status).toBe(401)
  for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
    const token = await login(fx.users[role].email, fx.password)
    expect((await moveOld(disk, token)).status).toBe(403)
  }
  expect((await moveOld(disk, admin, 'http://pdf-private:3000')).status).toBe(404)

  const wrong = await moveOld({ ...disk, password: 'not this password' }, admin)
  expect(wrong.status).toBe(401)
  expect(await wrong.text()).toContain('That password is not correct.')
  for (const body of [
    { place: 'disk' },
    { place: 'disk', password: fx.password },
    { ...disk, refusal: '/var/lib/lesson3-backups' },
    { ...disk, refusal: `${disk.refusal}\n` },
    { ...disk, password: '' },
    { ...disk, place: 'remote' },
    { ...disk, place: 'offsite' },
    { ...disk, path: '/tmp' },
  ]) {
    expect((await moveOld(body, admin)).status).toBe(400)
  }
  expect((await moveOld(disk, admin, undefined, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(
    400,
  )

  const moved = await moveOld(disk, admin)
  expect(moved.status).toBe(200)
  expect(await moved.json()).toEqual({ result: 'moved' })
  // The host refuses a place that no longer holds the backups this page showed.
  const refused = await moveOld({ ...disk, place: 'usb' }, admin)
  expect(refused.status).toBe(200)
  expect(await refused.json()).toEqual({ result: 'not-another' })
  // The password check signs nobody out.
  expect((await recent(admin)).status).toBe(200)
}, 30_000)
