import { afterAll, beforeAll, expect, it } from 'vitest'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

let fx: RoleFixture
let admin: string
const password = 'school fixture password'
const usb = 'usb/weekly/lesson3-20261212T060000Z-weekly.dump.age'
const backupJobs = '/api/backup-control'

const authorization = (token?: string): Record<string, string> =>
  token ? { Authorization: `JWT ${token}` } : {}

const run = (body: unknown, token?: string, base?: string, headers?: Record<string, string>) =>
  fetch(`${base ?? url('')}${backupJobs}/run`, {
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
  expect((await recent()).status).toBe(401)
  for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
    const token = await login(fx.users[role].email, fx.password)
    expect((await run({ job: 'backup-now' }, token)).status).toBe(403)
    expect((await recent(token)).status).toBe(403)
  }
})

it('returns 404 on the test app with the switch off', async () => {
  const off = 'http://pdf-private:3000'
  expect((await run({ job: 'list' }, admin, off)).status).toBe(404)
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

  const check = await run({ job: 'check', id: usb, password }, admin)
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
