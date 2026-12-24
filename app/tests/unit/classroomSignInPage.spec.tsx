/**
 * The sign-in page's one hand-off to Classroom Navigator (issue 1088,
 * docs/CLASSROOM-MANAGER-API.md §4.1–4.2), with the data reads stubbed: a signed-in person who
 * arrives with `?then=classroom` goes to `/cbe/` on the scheme and host name of the request, without
 * Lesson3's port, and to nowhere else. The same rules run against a live server in
 * `tests/http/classroomSignIn.http.spec.ts`.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import LoginPage from '../../src/app/(frontend)/login/page'

const state = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  classroomManager: true,
  headers: {} as Record<string, string>,
  serverURL: '',
  gridDue: false,
}))

vi.mock('../../src/lib/schoolMetadata', () => ({ schoolPageMetadata: async () => ({}) }))
vi.mock('../../src/lib/session', () => ({
  getSession: async () => ({
    payload: { config: { serverURL: state.serverURL } },
    user: state.user,
  }),
}))
vi.mock('../../src/lib/editingAccessRequests', () => ({ teachingGridDue: () => state.gridDue }))
vi.mock('../../src/lib/firstUserBootstrap', () => ({ hasRegisteredUsers: async () => true }))
vi.mock('../../src/lib/publicLibrary', () => ({ isPublicLibraryEnabled: () => false }))
vi.mock('../../src/lib/systemFlags', () => {
  const flags = () => ({
    forumEnabled: true,
    emailConfirmation: false,
    onlineSchool: true,
    classroomManager: state.classroomManager,
  })
  return {
    systemFlagsForRender: async () => flags(),
    systemSettingsForRender: async () => ({ schoolName: null, flags: flags() }),
  }
})
vi.mock('../../src/app/(frontend)/login/AuthPanel', () => ({
  AuthPanel: ({ classroomTick }: { classroomTick: { requested: boolean } | null }) => (
    <div data-classroom-tick={JSON.stringify(classroomTick)} />
  ),
}))
vi.mock('../../src/app/(frontend)/login/SchoolSetupForm', () => ({ SchoolSetupForm: () => null }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(state.headers) }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`redirect ${to}`), { to })
  },
}))

const TEACHER = { id: 4, collection: 'users', email: 'pat@example.test', roles: [] }

/** Where the page sends this request, or null when it renders. */
async function destination(
  params: Record<string, string | string[] | undefined>,
): Promise<string | null> {
  try {
    renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(params) }))
    return null
  } catch (error) {
    const to = (error as { to?: string }).to
    if (to === undefined) throw error
    return to
  }
}

afterEach(() => {
  state.user = null
  state.classroomManager = true
  state.headers = {}
  state.serverURL = ''
  state.gridDue = false
})

describe('signed in, with ?then=classroom', () => {
  it('goes to /cbe/ on the host name the browser used, without the port', async () => {
    state.user = TEACHER
    state.headers = { host: 'ares.local:3001' }
    expect(await destination({ then: 'classroom' })).toBe('http://ares.local/cbe/')
    state.headers = { host: '10.42.0.1:3001' }
    expect(await destination({ then: 'classroom' })).toBe('http://10.42.0.1/cbe/')
    // HTTPS exactly when this server's SERVER_URL is https.
    state.serverURL = 'https://school.example.org'
    state.headers = { host: 'school.example.org' }
    expect(await destination({ then: 'classroom' })).toBe('https://school.example.org/cbe/')
  })

  it("follows no forwarding header: only the request's own Host", async () => {
    state.user = TEACHER
    state.headers = {
      host: 'ares.local:3001',
      'x-forwarded-host': 'evil.example',
      'x-forwarded-proto': 'https',
      forwarded: 'host=evil.example;proto=https',
    }
    expect(await destination({ then: 'classroom' })).toBe('http://ares.local/cbe/')
    state.headers = { 'x-forwarded-host': 'ares.local:3001' }
    expect(await destination({ then: 'classroom' })).toBe('/')
  })

  it('shows the first-sign-in teaching grid first, which then goes back through this page', async () => {
    state.user = TEACHER
    state.gridDue = true
    state.headers = { host: 'ares.local:3001' }
    expect(await destination({ then: 'classroom' })).toBe(
      `/what-i-teach?first=1&next=${encodeURIComponent('/login?then=classroom')}`,
    )
    // Without the hand-off (setting off), the grid returns to the usual place.
    state.classroomManager = false
    expect(await destination({ then: 'classroom', next: '/guide' })).toBe(
      `/what-i-teach?first=1&next=${encodeURIComponent('/guide')}`,
    )
  })

  it('ignores every other return address in the query', async () => {
    state.user = TEACHER
    state.headers = { host: 'ares.local:3001' }
    for (const extra of [
      { next: 'https://evil.example/' },
      { next: '//evil.example' },
      { redirect: 'https://evil.example/' },
      { host: 'evil.example' },
      { cbe: 'https://evil.example/' },
    ]) {
      expect(await destination({ then: 'classroom', ...extra }), JSON.stringify(extra)).toBe(
        'http://ares.local/cbe/',
      )
    }
  })

  it('lands on Content Manager as usual when the setting is off', async () => {
    state.user = TEACHER
    state.classroomManager = false
    state.headers = { host: 'ares.local:3001' }
    expect(await destination({ then: 'classroom' })).toBe('/')
    expect(await destination({ then: 'classroom', next: '/guide' })).toBe('/guide')
  })

  it('does not send on an account that has not finished setting up', async () => {
    state.headers = { host: 'ares.local:3001' }
    state.user = { ...TEACHER, firstSignInPending: true }
    expect(await destination({ then: 'classroom' })).toBe('/')
  })

  it('lands on Content Manager when the request has no usable host', async () => {
    state.user = TEACHER
    state.headers = { host: 'evil.example/cbe' }
    expect(await destination({ then: 'classroom' })).toBe('/')
  })
})

describe('anything but exactly then=classroom', () => {
  it.each([
    { then: 'https://evil.example/cbe/' },
    { then: '//evil.example' },
    { then: '/cbe/' },
    { then: '/admin' },
    { then: 'Classroom' },
    { then: ['classroom', '//evil.example'] },
    { next: '//evil.example' },
    { next: 'https://evil.example/' },
  ])('signed in, %o lands on Content Manager’s home page', async (params) => {
    state.user = TEACHER
    state.headers = { host: 'ares.local:3001' }
    expect(await destination(params)).toBe('/')
  })
})

describe('signed out', () => {
  it('draws the tick box only while the setting is on, ticked by ?then=classroom', async () => {
    const tickFor = async (params: Record<string, string>) => {
      const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(params) }))
      return html.match(/data-classroom-tick="([^"]*)"/)![1].replace(/&quot;/g, '"')
    }
    expect(await tickFor({})).toBe('{"requested":false}')
    expect(await tickFor({ then: 'classroom' })).toBe('{"requested":true}')
    expect(await tickFor({ then: '//evil.example' })).toBe('{"requested":false}')
    state.classroomManager = false
    expect(await tickFor({ then: 'classroom' })).toBe('null')
  })
})
