import { afterAll, beforeAll, expect, it } from 'vitest'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

let fx: RoleFixture
let admin: string
const id = 'a'.repeat(64)
const off = 'http://pdf-private:3000'
const auth = (token?: string): Record<string, string> =>
  token ? { Authorization: `JWT ${token}` } : {}
const request = (path: string, token?: string, base = url(''), init?: RequestInit) =>
  fetch(`${base}/api/update-control/${path}`, {
    ...init,
    headers: { ...auth(token), ...init?.headers },
  })
const run = (body: unknown, token?: string, base?: string, headers?: Record<string, string>) =>
  request('run', token, base, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
  })

function upload(
  action: string,
  fields: Record<string, string | Blob> = {},
  token?: string,
  base?: string,
) {
  const form = new FormData()
  form.set('action', action)
  for (const [name, value] of Object.entries(fields)) form.set(name, value)
  return request('upload', token, base, { method: 'POST', body: form })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  admin = await login(fx.users.siteAdmin.email, fx.password)
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

it('checks the switch and Site administrator access on every route, before parsing', async () => {
  for (const [token, base, expected] of [
    [undefined, undefined, 401],
    [await login(fx.users.teacher.email, fx.password), undefined, 403],
    [await login(fx.users.editor.email, fx.password), undefined, 403],
    [await login(fx.users.subjectAdmin.email, fx.password), undefined, 403],
    [admin, off, 404],
  ] as const) {
    expect((await request('status', token, base)).status).toBe(expected)
    expect((await run({ job: 'go-back' }, token, base)).status).toBe(expected)
    expect((await upload('start-zip', {}, token, base)).status).toBe(expected)
    expect((await upload('zip-part', {}, token, base)).status).toBe(expected)
    expect((await upload('zip-status', {}, token, base)).status).toBe(expected)
  }
})

it('lists, checks, downloads, verifies and records authenticated jobs through the socket', async () => {
  expect((await run({ job: 'find', path: '/tmp/file' }, admin)).status).toBe(400)
  expect(
    (await run({ job: 'find' }, admin, undefined, { 'Sec-Fetch-Site': 'cross-site' })).status,
  ).toBe(400)
  expect(await (await run({ job: 'find' }, admin)).json()).toMatchObject({
    candidates: [{ id, source: 'usb', version: 'v1.3' }],
  })
  expect(await (await run({ job: 'check-online' }, admin)).json()).toMatchObject({
    online: { version: 'v1.3', bundleBytes: 120_000, estimateBytes: 800_000_000 },
  })
  const status = async () => (await request('status', admin)).json()
  // The socket fixture keeps updates and go-backs running for 1.5 seconds to test the busy reply.
  const jobPoll = { timeout: 10_000 }
  for (const [body, result] of [
    [{ job: 'download', version: 'v1.3' }, 'downloaded'],
    [{ job: 'verify', id }, 'verified'],
  ] as const) {
    const response = await run(body, admin)
    expect(response.status).toBe(202)
    const launch = await response.json()
    await expect
      .poll(async () => (await status()).activity, jobPoll)
      .toMatchObject({ id: launch.id, result })
  }
  const update = { job: 'update', id, from: 'v1.2', version: 'v1.3', password: fx.password }
  const goBack = {
    job: 'go-back',
    from: 'v1.2',
    confirmation: 'b'.repeat(64),
    typed: 'GO BACK',
    password: fx.password,
  }
  expect((await run({ ...goBack, typed: 'go-back' }, admin)).status).toBe(400)
  for (const body of [update, goBack]) {
    expect((await run({ ...body, password: 'incorrect password' }, admin)).status).toBe(401)
    const started = await run(body, admin)
    expect(started.status).toBe(202)
    const launch = await started.json()
    const second = await run({ job: 'find' }, admin)
    expect(second.status).toBe(409)
    expect(await second.text()).toContain('already running')
    await expect
      .poll(async () => (await status()).past[0], jobPoll)
      .toMatchObject({
        id: launch.id,
        actorId: fx.users.siteAdmin.id,
        job: body.job,
        from: 'v1.2',
        result: body.job === 'update' ? 'updated' : 'reverted',
      })
  }
  expect(JSON.stringify(await status())).not.toContain(fx.password)
}, 30_000)

it('resumes a phone file from the stored offset and isolates the upload kind', async () => {
  const name = 'lesson3-offline-update-v1.9-arm64.tar'
  const file = { name, size: '4', lastModified: '10' }
  expect((await upload('start-zip', { ...file, name: '../file.tar' }, admin)).status).toBe(400)
  expect((await upload('start-zip', { ...file, size: '2000000001' }, admin)).status).toBe(413)
  const started = await upload('start-zip', file, admin)
  expect(started.status).toBe(200)
  const { id: stagedZip } = await started.json()
  const part = new Blob(['ARES'])
  expect((await upload('zip-part', { stagedZip, offset: '1', part }, admin)).status).toBe(409)
  expect(await (await upload('zip-status', file, admin)).json()).toMatchObject({
    id: stagedZip,
    received: 0,
  })
  const wrongKind = new FormData()
  wrongKind.set('action', 'zip-status')
  wrongKind.set('stagedZip', stagedZip)
  expect(
    (
      await fetch(url('/api/ares-upload'), {
        method: 'POST',
        headers: auth(admin),
        body: wrongKind,
      })
    ).status,
  ).toBe(404)
  expect((await upload('zip-part', { stagedZip, offset: '0', part }, admin)).status).toBe(204)
  expect(await (await upload('zip-status', file, admin)).json()).toMatchObject({
    id: stagedZip,
    received: 4,
  })
})
