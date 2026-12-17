import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  accessSummary: vi.fn(async () => ({ lines: [] })),
  rolesAccess: vi.fn(async () => ({ groups: [] })),
  removedDocuments: vi.fn(async () => []),
  unsavedWork: vi.fn(async () => []),
  personalVersions: vi.fn(async () => []),
}))

vi.mock('@/lib/accessScopes', () => ({ resolveAccessSummary: mocks.accessSummary }))
vi.mock('@/lib/editorGroups', () => ({ buildRolesAccess: mocks.rolesAccess }))
vi.mock('@/lib/readRemovedDocuments', () => ({ readRemovedDocuments: mocks.removedDocuments }))
vi.mock('@/lib/editRecovery/unsavedWork', () => ({ listUnsavedWork: mocks.unsavedWork }))
vi.mock('@/lib/personalVersions', () => ({
  findCleanupSeriesParents: vi.fn(async () => []),
  findSeriesVersions: vi.fn(async () => []),
  listPersonalVersions: mocks.personalVersions,
  seriesVersionRow: vi.fn(),
}))
vi.mock('@/lib/renderTimings', () => ({
  startRenderTimings: () => ({
    time: (_name: string, work: () => unknown) => work(),
    report: vi.fn(),
  }),
}))
vi.mock('@/lib/adminWelcome', () => ({
  readAdminWelcome: vi.fn(async () => null),
  readSiteFacts: vi.fn(),
  welcomeDeferred: vi.fn(() => false),
}))
vi.mock('@/lib/systemFlags', () => ({ schoolNameForRender: vi.fn(async () => null) }))
vi.mock('@/lib/awaitingApproval', () => ({ listAwaitingApproval: vi.fn(async () => []) }))
vi.mock('@/lib/editingAccessRequests', () => ({ listPendingEditingAccess: vi.fn(async () => []) }))
vi.mock('@/components/SchoolName', () => ({ default: () => null }))
vi.mock('@/components/Manage/RemovedDocuments', () => ({ default: () => null }))
vi.mock('@/components/Manage/UnsavedWorkList', () => ({ UnsavedWorkList: () => null }))
vi.mock('@/components/AdminDashboard/CandidateList', () => ({ CandidateList: () => null }))
vi.mock('@payloadcms/ui', () => ({
  Gutter: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: 'a' }))

import AdminDashboard from '@/components/AdminDashboard'

const teacher = { id: 42, assignments: [], roles: [] }

async function renderDashboard() {
  const view = await AdminDashboard({
    initPageResult: {
      req: { payload: { logger: { info: vi.fn() } }, user: teacher, context: {} },
    } as never,
    searchParams: { open: 'plans.mine' },
  } as never)
  return renderToStaticMarkup(createElement(() => view))
}

describe('Manage personal panels for a Teacher without editing access', () => {
  beforeEach(() => {
    mocks.personalVersions.mockResolvedValue([])
    mocks.unsavedWork.mockResolvedValue([])
  })

  it('does not render empty personal panels or their section headings', async () => {
    const html = await renderDashboard()

    expect(html).not.toContain('Your saved versions')
    expect(html).not.toContain('Your drafts')
    expect(html).not.toContain('Lesson plans')
    expect(html).not.toContain('Presentations')
  })
})
