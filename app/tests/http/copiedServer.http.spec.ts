import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { sql } from '@payloadcms/db-postgres'

import { readCopiedSchool } from '../../src/lib/copiedServer'
import {
  COPIED_HARDWARE,
  COPIED_SCHOOL_GUESS_BUCKET,
  SCHOOL_CODE,
  SCHOOL_NAME,
  flagCopiedSchool,
} from '../helpers/copiedSchool'
import { drizzleOf, rowsOf } from '../helpers/db'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

let fx: RoleFixture
let copied: Awaited<ReturnType<typeof flagCopiedSchool>>

const backupRequests = () => readFile('/var/run/copied-school-backup-requests.log', 'utf8')

const decide = (
  action: 'keep' | 'start-fresh',
  body: unknown,
  headers: Record<string, string> = {},
) =>
  fetch(url(`/api/copied-server/${action}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
  copied = await flagCopiedSchool(fx.payload, fx.users.siteAdmin.id)
}, 60_000)

afterAll(async () => {
  await copied?.restore()
  await fx?.teardown()
})

it('gates pages, prefetches, APIs and actions on the server', async () => {
  for (const path of [
    '/login',
    '/manage',
    '/admin/collections/users',
    '/guide',
    '/explore',
    '/unknown-page',
  ]) {
    const result = await fetch(url(path), { redirect: 'manual' })
    expect(result.status).toBe(307)
    expect(new URL(result.headers.get('location')!, url('/')).pathname).toBe('/copied-server')
    expect(result.headers.get('cache-control')).toContain('no-store')
  }
  const prefetch = await fetch(url('/guide'), {
    headers: { 'Next-Router-Prefetch': '1', RSC: '1' },
    redirect: 'manual',
  })
  expect(prefetch.status).toBe(307)
  expect((await fetch(url('/api/users/me'))).status).toBe(409)
  const settings = await fetch(url('/api/globals/system-settings'))
  expect(settings.status).toBe(409)
  expect(await settings.text()).not.toContain(SCHOOL_CODE)
  expect((await fetch(url('/api/lesson-bundle-versions'))).status).toBe(409)
  for (const path of ['/api/ares-upload', '/api/supporting-files']) {
    expect((await fetch(url(path), { method: 'POST', body: new FormData() })).status).toBe(409)
  }
  expect((await fetch(url('/manage'), { method: 'POST' })).status).toBe(409)

  const page = await fetch(url('/login'))
  expect(page.status).toBe(200)
  const html = await page.text()
  expect(html).toContain('This server was set up before')
  expect(html).toContain(SCHOOL_NAME)
  expect(html).toContain(copied.school.decision)
  expect(html).not.toContain(SCHOOL_CODE)

  const loginResponse = await fetch(url('/api/users/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: fx.users.teacher.email, password: fx.password }),
  })
  expect(loginResponse.status).toBe(200)
  const loginBody = await loginResponse.text()
  expect(loginBody).not.toContain(SCHOOL_CODE)
  const cookie = loginResponse.headers.get('Set-Cookie')!.split(';')[0]!
  const teacherPage = await fetch(url('/copied-server'), { headers: { Cookie: cookie } })
  expect(teacherPage.status).toBe(200)
  const teacherHtml = await teacherPage.text()
  expect(teacherHtml).toContain('Sign out to switch accounts')
  expect(teacherHtml).not.toContain(SCHOOL_CODE)
  const logout = await fetch(url('/api/users/logout'), {
    method: 'POST',
    headers: { Cookie: cookie },
  })
  expect(logout.status).toBe(200)
  expect(await logout.text()).not.toContain(SCHOOL_CODE)
})

it('refuses other accounts and stale or cross-site reset submissions', async () => {
  const { decision } = copied.school
  const signedOut = await decide('keep', { decision })
  expect(signedOut.status).toBe(401)
  expect(await signedOut.text()).not.toContain(SCHOOL_CODE)
  const teacher = await login(fx.users.teacher.email, fx.password)
  expect((await decide('keep', { decision }, { Authorization: `JWT ${teacher}` })).status).toBe(403)

  expect((await decide('start-fresh', { schoolCode: SCHOOL_CODE, decision: 'stale' })).status).toBe(
    409,
  )
  expect(
    (
      await decide(
        'start-fresh',
        { schoolCode: SCHOOL_CODE, decision },
        { 'Sec-Fetch-Site': 'cross-site' },
      )
    ).status,
  ).toBe(400)
  expect(
    (
      await decide(
        'start-fresh',
        { schoolCode: SCHOOL_CODE, decision },
        { Origin: 'https://other.example.test' },
      )
    ).status,
  ).toBe(400)
  expect(
    (
      await decide(
        'start-fresh',
        { schoolCode: SCHOOL_CODE, decision },
        { 'Content-Type': 'text/plain' },
      )
    ).status,
  ).toBe(400)
})

it('shows the same help when the copy has no school code and refuses the reset', async () => {
  const db = drizzleOf(fx.payload)
  await db.execute(sql`UPDATE system_settings SET ares_school_code = NULL`)
  try {
    const page = await fetch(url('/copied-server'))
    expect(page.status).toBe(200)
    const message =
      'This server has no school code. Ask the person who looks after the server for help.'
    expect(await page.text()).toContain(message)
    const school = await readCopiedSchool(db, fx.payload.secret)
    const response = await decide('start-fresh', {
      decision: school!.decision,
      schoolCode: SCHOOL_CODE,
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ errors: [{ message }] })
  } finally {
    await db.execute(sql`UPDATE system_settings SET ares_school_code = ${SCHOOL_CODE}`)
  }
})

it('lets a local Site administrator keep the school and closes the reset endpoint', async () => {
  const administrator = await login(fx.users.siteAdmin.email, fx.password)
  const { decision, installationId } = copied.school
  const authorization = { Authorization: `JWT ${administrator}`, Origin: new URL(url('/')).origin }
  expect((await decide('keep', { decision: 'stale' }, authorization)).status).toBe(409)
  expect((await decide('keep', { decision }, authorization)).status).toBe(200)
  expect((await decide('keep', { decision }, authorization)).status).toBe(409)
  expect((await decide('start-fresh', { schoolCode: SCHOOL_CODE, decision })).status).toBe(409)

  const stored = rowsOf(
    await drizzleOf(fx.payload).execute(sql`
      SELECT school_name, installation_id, hardware_id, copied_hardware_id FROM system_settings
    `),
  )
  expect(stored).toEqual([
    {
      school_name: SCHOOL_NAME,
      installation_id: installationId,
      hardware_id: COPIED_HARDWARE,
      copied_hardware_id: null,
    },
  ])
  expect((await fetch(url('/api/users/me'), { headers: authorization })).status).toBe(200)
})

it('blocks even the right code after five wrong codes across callers and permits it after the wait', async () => {
  await copied.restore()
  copied = await flagCopiedSchool(fx.payload, fx.users.siteAdmin.id)
  const { decision, installationId } = copied.school
  const db = drizzleOf(fx.payload)
  const teacher = await login(fx.users.teacher.email, fx.password)
  const before = await backupRequests()
  expect(await fx.payload.count({ collection: 'users' })).toMatchObject({
    totalDocs: Object.keys(fx.users).length,
  })

  for (const [i, schoolCode] of ['ARES-S9999', 'ARES-0035', '', null, 'ARES-S100000'].entries()) {
    const response = await decide(
      'start-fresh',
      { schoolCode, decision },
      {
        'X-Forwarded-For': `192.0.2.${i + 1}`,
        ...(i % 2 === 0 ? {} : { Authorization: `JWT ${teacher}` }),
      },
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      errors: [{ message: "That is not this school's ARES school code." }],
    })
  }
  const correct = { schoolCode: SCHOOL_CODE.toLowerCase(), decision }
  const blocked = await decide('start-fresh', correct, { 'X-Forwarded-For': '192.0.2.100' })
  expect(blocked.status).toBe(429)
  expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(14 * 60)
  expect(await blocked.json()).toEqual({
    errors: [{ message: 'Too many wrong codes. Wait 15 minutes and try again.' }],
  })
  expect(await backupRequests()).toBe(before)
  expect(await readCopiedSchool(db, fx.payload.secret)).toEqual(copied.school)

  // Move the persisted deadline into the past rather than making CI wait for it.
  const expired = rowsOf(
    await db.execute(sql`
    UPDATE rate_limit_counters SET window_start = 0
    WHERE bucket_key = ${COPIED_SCHOOL_GUESS_BUCKET}
    RETURNING count
  `),
  )
  expect(expired).toEqual([{ count: 5 }])
  const reset = await decide('start-fresh', correct)
  expect(reset.status).toBe(200)
  expect(await reset.json()).toEqual({ ok: true })
  expect((await backupRequests()).slice(before.length)).toMatch(
    new RegExp(`^${installationId} ${COPIED_HARDWARE} [0-9A-F-]+\\n$`),
  )
  const [stored] = rowsOf(
    await db.execute(sql`
    SELECT installation_id, school_name, ares_school_code, hardware_id, copied_hardware_id,
      (SELECT count(*)::int FROM users) AS users FROM system_settings
  `),
  )
  expect(stored).toMatchObject({
    school_name: null,
    ares_school_code: null,
    hardware_id: COPIED_HARDWARE,
    copied_hardware_id: null,
    users: 0,
  })
  expect(stored?.installation_id).not.toBe(installationId)
})
