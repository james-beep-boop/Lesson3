/**
 * The Create an account tab names the browser tab (issue 1148). `/signup` redirects to
 * `/login?tab=create`, so that address must say what it shows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ registered: true }))
vi.mock('payload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('payload')>()),
  getPayload: async () => ({}),
}))
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('@/lib/firstUserBootstrap', () => ({ hasRegisteredUsers: async () => state.registered }))
// The real helper adds the school name when one is set; these tests have none.
vi.mock('@/lib/schoolMetadata', () => ({
  schoolPageMetadata: async (fallback: string) => ({ title: { absolute: fallback } }),
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect to ${url}`)
  },
}))

import { generateMetadata } from '../../src/app/(frontend)/login/page'
import SignupPage from '../../src/app/(frontend)/signup/page'

const tab = (query: Record<string, string | string[]>) =>
  generateMetadata({ searchParams: Promise.resolve(query) })

beforeEach(() => {
  state.registered = true
})

describe('login page tab title', () => {
  it('names the Create an account tab after itself once anyone has registered', async () => {
    expect(await tab({ tab: 'create' })).toEqual({
      title: { absolute: 'Create an account — Maandalio' },
    })
  })

  it('keeps the sign-in title on the sign-in tab and for any other query', async () => {
    expect(await tab({})).toEqual({ title: { absolute: 'Sign in — Maandalio' } })
    expect(await tab({ tab: 'signin' })).toEqual({ title: { absolute: 'Sign in — Maandalio' } })
    expect(await tab({ tab: ['create'] })).toEqual({ title: { absolute: 'Sign in — Maandalio' } })
  })

  it('keeps the Create an account title for the create tab before anyone has registered', async () => {
    state.registered = false
    expect(await tab({ tab: 'create' })).toEqual({
      title: { absolute: 'Create an account — Maandalio' },
    })
  })
})

describe('signup redirect', () => {
  it('sends /signup to the Create an account tab the title describes', async () => {
    expect(() => SignupPage()).toThrow('redirect to /login?tab=create')
    await expect(
      generateMetadata({ searchParams: Promise.resolve({ tab: 'create' }) }),
    ).resolves.toEqual({ title: { absolute: 'Create an account — Maandalio' } })
  })
})
