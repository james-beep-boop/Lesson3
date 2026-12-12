import { afterAll, beforeAll, expect, it } from 'vitest'
import { sql } from '@payloadcms/db-postgres'

import {
  COPIED_HARDWARE,
  SCHOOL_CODE,
  SCHOOL_NAME,
  flagCopiedSchool,
} from '../helpers/copiedSchool'
import { drizzleOf, rowsOf } from '../helpers/db'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

let fx: RoleFixture
let copied: Awaited<ReturnType<typeof flagCopiedSchool>>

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
  for (const path of ['/login', '/admin', '/guide', '/explore', '/unknown-page']) {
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
  expect((await fetch(url('/api/lesson-bundle-versions'))).status).toBe(409)
  for (const path of [
    '/api/ares-upload',
    '/api/supporting-files/import',
    '/api/supporting-files',
  ]) {
    expect((await fetch(url(path), { method: 'POST', body: new FormData() })).status).toBe(409)
  }
  expect((await fetch(url('/admin'), { method: 'POST' })).status).toBe(409)

  const page = await fetch(url('/login'))
  expect(page.status).toBe(200)
  expect(await page.text()).toContain('This server was set up before')
})

it('refuses other accounts and invalid, stale or cross-site reset submissions', async () => {
  const { decision } = copied.school
  expect((await decide('keep', { decision })).status).toBe(401)
  const teacher = await login(fx.users.teacher.email, fx.password)
  expect((await decide('keep', { decision }, { Authorization: `JWT ${teacher}` })).status).toBe(403)

  for (const schoolCode of ['ARES-S9999', 'ARES-0035', '', null]) {
    expect((await decide('start-fresh', { schoolCode, decision })).status).toBe(400)
  }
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
