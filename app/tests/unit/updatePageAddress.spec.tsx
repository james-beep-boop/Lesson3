/**
 * The Update page lives at `/update`; `/update-lesson3` sends old links and bookmarks there
 * (issue 885). Both keep the page Site-administrator only: signed out → sign in and back to
 * `/update`, any other user → not found, and nothing at all while browser updates are off.
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { User } from '@/payload-types'

const state = vi.hoisted(() => ({ user: null as unknown, enabled: true }))
vi.mock('../../src/lib/session', () => ({
  getSession: async () => ({ payload: {}, user: state.user }),
}))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`)
  },
  notFound: () => {
    throw new Error('not found')
  },
}))
vi.mock('../../src/lib/systemFlags', () => ({
  systemFlagsForRender: async () => ({ onlineSchool: true }),
}))
vi.mock('../../src/lib/updateJobs', () => ({ updateBrowserEnabled: () => state.enabled }))
vi.mock('../../src/app/(frontend)/update/UpdateLesson3', () => ({
  UpdateLesson3: () => <span>Update controls</span>,
}))

import UpdatePage from '../../src/app/(frontend)/update/page'
import OldUpdatePage from '../../src/app/(frontend)/update-lesson3/page'

const users: Record<string, Partial<User>> = {
  siteAdmin: { id: 1, roles: ['siteAdmin'], assignments: [] },
  subjectAdmin: { id: 2, roles: [], assignments: [{ subjectGrade: 7, role: 'subjectAdmin' }] },
  teacherWithEditing: { id: 3, roles: [], assignments: [{ subjectGrade: 7, role: 'editor' }] },
  teacher: { id: 4, roles: [], assignments: [] },
}

/** What a visit to the address gives, following the old address's redirect like a browser. */
async function visit(path: '/update' | '/update-lesson3'): Promise<string> {
  try {
    if (path === '/update-lesson3') OldUpdatePage()
    return renderToStaticMarkup(await UpdatePage())
  } catch (error) {
    const message = (error as Error).message
    if (path === '/update-lesson3' && message === 'redirect /update') return visit('/update')
    return message
  }
}

beforeEach(() => {
  state.user = null
  state.enabled = true
})

describe('the Update page address', () => {
  it('sends the old address to /update', () => {
    expect(() => OldUpdatePage()).toThrow('redirect /update')
  })

  for (const path of ['/update', '/update-lesson3'] as const) {
    describe(path, () => {
      it('shows a Site administrator the Update page', async () => {
        state.user = users.siteAdmin
        const html = await visit(path)
        expect(html).toContain('<h1 class="title-accent">Update Content Manager</h1>')
        expect(html).toContain('Update controls')
      })

      it('sends a signed-out visitor to sign in, and back to /update afterwards', async () => {
        expect(await visit(path)).toBe('redirect /login?next=%2Fupdate')
      })

      for (const role of ['subjectAdmin', 'teacherWithEditing', 'teacher']) {
        it(`is not found for ${role}`, async () => {
          state.user = users[role]
          expect(await visit(path)).toBe('not found')
        })
      }

      it('is not found while browser updates are off, even for a Site administrator', async () => {
        state.user = users.siteAdmin
        state.enabled = false
        expect(await visit(path)).toBe('not found')
      })
    })
  }
})
