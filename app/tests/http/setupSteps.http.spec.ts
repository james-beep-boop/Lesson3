import { afterAll, beforeAll, expect, it } from 'vitest'

import { setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'

const base = process.env.E2E_BASE_URL ?? 'http://app:3000'
const roles = ['siteAdmin', 'subjectAdmin', 'teacher'] as const
const tokens: Partial<Record<RoleKey, string>> = {}
let fx: RoleFixture

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of roles) {
    const response = await fetch(`${base}/api/users/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
    })
    expect(response.ok).toBe(true)
    tokens[role] = (await response.json()).token
  }
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

const request = (role?: RoleKey, body?: object) =>
  fetch(`${base}/api/setup`, {
    headers: {
      ...(role ? { Authorization: `JWT ${tokens[role]}` } : {}),
      'Content-Type': 'application/json',
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })

it.each([undefined, 'teacher', 'subjectAdmin'] as const)(
  'checks the Site administrator role for setup requests from %s',
  async (role) => {
    const expected = role ? 403 : 401
    for (const body of [
      undefined,
      { action: 'preview' },
      { action: 'use' },
      { action: 'finish' },
      { action: 'skip' },
      { action: 'online-check' },
      { action: 'online-download' },
    ]) {
      expect((await request(role, body)).status).toBe(expected)
    }
  },
)

it('lists the sources for a Site administrator and refuses a path or unknown ID', async () => {
  const status = await request('siteAdmin')
  expect(status.status).toBe(200)
  const preview = await request('siteAdmin', { action: 'preview' })
  expect(preview.status).toBe(200)
  expect(await preview.json()).toMatchObject({
    sources: expect.arrayContaining([expect.objectContaining({ id: 'installed' })]),
  })
  expect((await request('siteAdmin', { action: 'preview', path: '/etc/passwd' })).status).toBe(400)
  expect(
    (await request('siteAdmin', { action: 'preview', selected: ['../outside.zip'] })).status,
  ).toBe(400)
  expect(
    (await request('siteAdmin', { action: 'preview', selected: ['a'.repeat(64)] })).status,
  ).toBe(404)
  expect(
    (await request('siteAdmin', { action: 'use', selected: ['installed'], token: 'stale' })).status,
  ).toBe(409)
})

it('lets a Site administrator check online and rejects a caller-supplied download address', async () => {
  const checked = await request('siteAdmin', { action: 'online-check' })
  expect(checked.status).toBe(200)
  expect(checked.headers.get('cache-control')).toBe('no-store')
  const result = await checked.json()
  expect(['available', 'offline', 'unavailable']).toContain(result.state)
  if (result.state === 'available') {
    expect(result.release.url).toMatch(/^https:\/\/kenyalessons\.org\/teaching-materials\//)
  } else {
    expect(result.message).toEqual(expect.any(String))
  }
  expect(
    (
      await request('siteAdmin', {
        action: 'online-download',
        sha256: 'a'.repeat(64),
        url: 'https://example.test/materials.zip',
      })
    ).status,
  ).toBe(400)
}, 10_000)
