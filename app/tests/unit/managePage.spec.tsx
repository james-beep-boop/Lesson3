/**
 * Manage is the frontend page `/manage` (issue 1116): who gets in, where its old addresses go, and that
 * none of it draws with Payload's admin components again.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const state = vi.hoisted(() => ({ user: null as unknown }))
const createLocalReq = vi.hoisted(() => vi.fn(async (options: object) => options))
vi.mock('@/lib/session', () => ({ getSession: async () => ({ payload: {}, user: state.user }) }))
vi.mock('payload', () => ({ createLocalReq }))
vi.mock('@/components/AdminDashboard', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`)
  },
}))

import ManagePage from '../../src/app/(frontend)/manage/page'
import AdminDashboard from '../../src/components/AdminDashboard'
import ClearAtSessionEnd from '../../src/components/Manage/ClearAtSessionEnd'
import nextConfig from '../../next.config'

const open = (params: Record<string, string | string[]> = {}) =>
  ManagePage({ searchParams: Promise.resolve(params) })

const EXPIRES = '2026-12-22T10:00:00.000Z'
const users: Record<string, Partial<User>> = {
  siteAdmin: { id: 1, roles: ['siteAdmin'], assignments: [] },
  subjectAdmin: { id: 2, roles: [], assignments: [{ subjectGrade: 7, role: 'subjectAdmin' }] },
  teacherWithEditing: { id: 3, roles: [], assignments: [{ subjectGrade: 7, role: 'editor' }] },
  teacher: { id: 4, roles: [], assignments: [] },
}

beforeEach(() => {
  state.user = null
  createLocalReq.mockClear()
})

describe('/manage', () => {
  it('sends a signed-out visitor to sign in, and back to the same open sections', async () => {
    await expect(open()).rejects.toThrow(/^redirect \/login\?next=%2Fmanage$/)
    await expect(open({ open: ['users', 'system'], at: 'panel-system' })).rejects.toThrow(
      `redirect /login?next=${encodeURIComponent('/manage?open=users&open=system&at=panel-system')}`,
    )
  })

  it('sends a Teacher without editing access to the lessons', async () => {
    state.user = users.teacher
    await expect(open({ open: 'users' })).rejects.toThrow(/^redirect \/$/)
  })

  it.each(['siteAdmin', 'subjectAdmin', 'teacherWithEditing'])(
    'draws Manage for a %s, reading as that user',
    async (role) => {
      state.user = {
        ...users[role],
        _sid: 'this',
        sessions: [
          { id: 'other', expiresAt: '2026-12-22T08:00:00.000Z' },
          { id: 'this', expiresAt: EXPIRES },
        ],
      }
      const page = await open({ open: 'plans' })
      // The whole of Manage sits inside the guard that clears it when this sign-in ends (SPEC §13).
      expect(page.type).toBe(ClearAtSessionEnd)
      expect(page.props).toMatchObject({
        userId: users[role].id,
        expiresAt: EXPIRES,
        serverNow: expect.any(Number),
      })
      const dashboard = page.props.children
      expect(dashboard.type).toBe(AdminDashboard)
      expect(dashboard.props.searchParams).toEqual({ open: 'plans' })
      expect(dashboard.props.req).toEqual({ user: state.user })
    },
  )
})

describe('Manage’s old addresses', () => {
  it('sends /admin to /manage and Payload’s account page to the lessons, and leaves the editors', async () => {
    const redirects = await nextConfig.redirects!()
    const from = (source: string) => redirects.filter((redirect) => redirect.source === source)
    // Next passes the query on, so `/admin?open=users` opens the same section.
    expect(from('/admin')).toEqual([{ source: '/admin', destination: '/manage', permanent: false }])
    expect(from('/admin/account')).toEqual([
      { source: '/admin/account', destination: '/', permanent: false },
    ])
    expect(from('/manage')).toEqual([])
    expect(redirects.filter(({ source }) => /^\/admin\/(collections|:)/.test(source))).toEqual([])
  })
})

it('draws nothing in Manage with Payload’s admin components', () => {
  const components = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/components')
  const files = ['Manage', 'AdminDashboard'].flatMap((folder) =>
    readdirSync(join(components, folder), { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => join(folder, name)),
  )
  expect(files.length).toBeGreaterThan(20)
  expect(
    files.filter((name) =>
      /(from|import|import\()\s*['"]@payloadcms\/ui/.test(
        readFileSync(join(components, name), 'utf8'),
      ),
    ),
  ).toEqual([])
})
