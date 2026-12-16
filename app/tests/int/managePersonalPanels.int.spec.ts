/**
 * The personal panels on the real Manage dashboard. The direct component render checks that a
 * working version disappears after access is removed. The browser test separately proves that
 * the same Teacher is still redirected away from /admin.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// Payload's package root imports ReactCrop.css, which the integration Vitest runner cannot load.
// Manage only needs Gutter here, so stub that layout wrapper as other component specs do.
vi.mock('@payloadcms/ui', () => ({
  Gutter: ({ children }: { children: ReactNode }) => children,
  Button: ({ children }: { children: ReactNode }) => createElement('button', null, children),
  toast: { success: vi.fn(), error: vi.fn() },
  useConfig: () => ({ config: { serverURL: '', routes: { api: '/api' } } }),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: 'a' }))

import AdminDashboard from '../../src/components/AdminDashboard/index.js'
import { createVersionFixture, setupRoleFixture, type RoleFixture } from '../helpers/fixtures.js'

let fx: RoleFixture

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

async function renderManageForTeacher(user = fx.users.teacher) {
  const req = {
    payload: fx.payload,
    user: { ...user, collection: 'users' },
    context: {},
  }
  const view = await AdminDashboard({
    initPageResult: { req } as never,
    searchParams: { open: 'plans.mine' },
  } as never)
  return renderToStaticMarkup(createElement(() => view))
}

describe('Manage personal panels for a Teacher without editing access', () => {
  it('hides empty personal panels and their empty sections', async () => {
    const html = await renderManageForTeacher()

    expect(html).not.toContain('Your saved versions')
    expect(html).not.toContain('Your drafts')
    expect(html).not.toContain('Lesson plans')
    expect(html).not.toContain('Presentations')
  })

  it('hides a working version and its empty section after editing access is removed', async () => {
    let saved: Awaited<ReturnType<typeof createVersionFixture>> | undefined
    try {
      const withAccess = await fx.payload.update({
        collection: 'users',
        id: fx.users.teacher.id,
        data: { assignments: [{ subjectGrade: fx.subjectGrade.id, role: 'editor' }] },
        overrideAccess: true,
      })
      saved = await createVersionFixture(fx.payload, {
        planId: fx.plan.id,
        subjectGradeId: fx.subjectGrade.id,
        semver: '8.1.4',
        authorId: fx.users.teacher.id,
        title: 'Saved before editing access was removed',
      })
      const before = await renderManageForTeacher(withAccess)
      expect(before).toContain('Your saved versions')
      expect(before).toContain('8.1.4')

      const withoutAccess = await fx.payload.update({
        collection: 'users',
        id: fx.users.teacher.id,
        data: { assignments: [] },
        overrideAccess: true,
      })

      const html = await renderManageForTeacher(withoutAccess)

      expect(html).not.toContain('Lesson plans')
      expect(html).not.toContain('Your saved versions')
      expect(html).not.toContain('8.1.4')
      expect(html).not.toContain('Your drafts')
      expect(html).not.toContain('Presentations')
    } finally {
      if (saved)
        await fx.payload.delete({
          collection: 'lesson-bundle-versions',
          id: saved.id,
          overrideAccess: true,
        })
      await fx.payload.update({
        collection: 'users',
        id: fx.users.teacher.id,
        data: { assignments: [] },
        overrideAccess: true,
      })
    }
  })
})
