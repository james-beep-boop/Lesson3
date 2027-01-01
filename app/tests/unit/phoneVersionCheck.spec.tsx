// @vitest-environment happy-dom
/**
 * "Check for newer versions from this phone or computer" (issue 900) appears on Offline schools only, in
 * Manage → System → Update and on the setup page, and fetches nothing until it is tapped.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { SetupStatus } from '@/ingest/schoolSetup/status'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/manage',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/Manage/TeacherImportPanel', () => ({ TeacherCsvImport: () => null }))

const { SetupSteps } = await import('@/app/(frontend)/setup/SetupSteps')
const { AccordionProvider } = await import('@/components/Manage/Accordion')
const { SystemUpdatePanel } = await import('@/components/Manage/SystemUpdatePanel')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const BUTTON = 'Check for newer versions from this phone or computer'
const versions = { materialsDate: '2026-11-01', appVersion: '1.20' }
const VERSIONS_URL = 'https://kenyalessons.org/versions.json'

/** Answers the setup page's own requests; records every other request. */
function stubFetch() {
  const outside = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({
      materials: { id: 'December release', date: '2026-12-10', size: 1_700_000_000 },
      app: { version: '1.21', date: '2026-12-12', size: 1_000_000_000 },
    }),
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== '/api/setup') return outside(url, init)
      if (init?.method !== 'POST') return Response.json({ state: 'empty' })
      return Response.json({ sources: [], token: 'review' })
    }),
  )
  return outside
}

function renderPanel(online: boolean) {
  render(
    <AccordionProvider available={['system.update']} initialOpen={['system.update']}>
      <SystemUpdatePanel online={online} versions={versions} />
    </AccordionProvider>,
  )
}

function renderSetup(
  onlineSchool: boolean,
  status = { state: 'empty', materialsDate: versions.materialsDate } as SetupStatus,
  appVersion = versions.appVersion,
) {
  render(
    <SetupSteps
      status={status}
      school="Test School"
      code="SCHOOL-CODE"
      installation="installation-id"
      version={`Version ${appVersion}`}
      creator={null}
      setupAt={null}
      backups={null}
      backupSummary=""
      onlineSchool={onlineSchool}
      appVersion={appVersion}
    />,
  )
}

for (const [where, show] of [
  ['Manage → System → Update', renderPanel],
  ['the setup page', renderSetup],
] as const) {
  it(`shows the phone check on an Offline school in ${where}, fetching only after the tap`, async () => {
    const outside = stubFetch()
    show(false)
    expect(screen.getByText('Uses about 5 KB of data.')).toBeTruthy()
    await Promise.resolve()
    expect(outside).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: BUTTON }))
    expect(
      await screen.findByText(
        'Newer teaching materials exist (10 Dec 2026, 1.7 GB). A newer app version exists (1.21, 1 GB). Download them where you have WiFi, then bring them on your phone or a USB stick.',
      ),
    ).toBeTruthy()
    expect(outside).toHaveBeenCalledTimes(1)
    expect(outside.mock.calls[0]).toEqual([VERSIONS_URL, expect.anything()])
    // Nothing about the school goes with the request.
    expect(JSON.stringify(outside.mock.calls[0])).not.toMatch(
      /SCHOOL-CODE|Test School|installation-id/,
    )
  })

  it(`does not show the phone check on an Online school in ${where}`, () => {
    const outside = stubFetch()
    show(true)
    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull()
    expect(outside).not.toHaveBeenCalled()
  })
}

it('says a lost connection is fine, as a status rather than an alert', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }),
  )
  renderPanel(false)
  fireEvent.click(screen.getByRole('button', { name: BUTTON }))
  const message = await screen.findByText(
    "This phone or computer couldn't reach the internet. That's fine; try again another time.",
  )
  expect(message.getAttribute('role')).toBe('status')
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['empty', 'importFailed', 'partlyReady'] as const)(
  'uses the date of already installed materials when setup is %s',
  async (state) => {
    stubFetch()
    renderSetup(false, { state, materialsDate: '2026-12-10' } as SetupStatus, '1.21')
    fireEvent.click(screen.getByRole('button', { name: BUTTON }))
    expect(await screen.findByText('This server is up to date.')).toBeTruthy()
  },
)

it('compares with the materials just imported on the setup page, not the date it opened with', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const outside = stubFetch()
    const fetchMock = vi.mocked(fetch)
    const pageFetch = fetchMock.getMockImplementation()!
    // The import finishes: the next status says the December release is now on this server.
    fetchMock.mockImplementation(async (url, init) =>
      url === '/api/setup' && init?.method !== 'POST'
        ? Response.json({ state: 'ready', materialsDate: '2026-12-10', planCount: 1, deckCount: 1 })
        : pageFetch(url, init),
    )
    renderSetup(false, { state: 'importing' } as SetupStatus, '1.21')
    await act(async () => vi.advanceTimersByTimeAsync(3000))
    vi.useRealTimers()
    fireEvent.click(screen.getByRole('button', { name: BUTTON }))
    expect(await screen.findByText('This server is up to date.')).toBeTruthy()
    expect(outside).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
