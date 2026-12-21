/**
 * Issue 958: Manage reads the rows of its heavy panels only for a request that opens them.
 *
 * Big-school baseline (docs/TESTING.md, main e154abf): Manage took 3.2 s for a Site Administrator,
 * 3.07 s of it the closed Presentations cleanup list. With every panel closed, the page now only
 * COUNTS that list and the replaced items (the counts decide whether those panels are shown) and
 * reads no removed documents and no delete-list rows (nor the Official versions those rows describe); `?open=` for a panel reads its rows on the server, so a shared link
 * still arrives filled. The rows themselves are pinned against a database in
 * `tests/int/managePanelRows.int.spec.ts`.
 *
 * Calls the server component and inspects the reads it made; nothing is rendered.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  countCleanup: vi.fn(async (..._args: unknown[]) => 2),
  listCleanup: vi.fn(async (..._args: unknown[]) => []),
  countReplaced: vi.fn(async (..._args: unknown[]) => 1),
  listReplaced: vi.fn(async (..._args: unknown[]) => []),
  removedDocuments: vi.fn(async (..._args: unknown[]) => []),
  deleteRows: vi.fn(async (..._args: unknown[]) => []),
  // One plan with an Official version, so a page that still described the delete rows would read it.
  find: vi.fn(async ({ collection }: { collection: string }) =>
    collection === 'lesson-plans'
      ? { docs: [{ id: 3, title: 'Cells', officialVersion: 5 }], totalDocs: 1 }
      : { docs: [], totalDocs: 0 },
  ),
}))

vi.mock('@/lib/cleanupCandidates', () => ({
  countCleanupCandidates: mocks.countCleanup,
  listCleanupCandidates: mocks.listCleanup,
}))
vi.mock('@/lib/replacedItems', () => ({
  countReplacedItems: mocks.countReplaced,
  listReplacedItems: mocks.listReplaced,
}))
vi.mock('@/lib/readRemovedDocuments', () => ({ readRemovedDocuments: mocks.removedDocuments }))
vi.mock('@/lib/deleteRows', () => ({ listDeleteRows: mocks.deleteRows }))
vi.mock('@/lib/accessScopes', () => ({ resolveAccessSummary: async () => ({ lines: [] }) }))
vi.mock('@/lib/editorGroups', () => ({
  buildRolesAccess: async () => ({ groups: [], roster: [], grantableIds: [] }),
}))
vi.mock('@/lib/editRecovery/unsavedWork', () => ({ listUnsavedWork: async () => [] }))
vi.mock('@/lib/personalVersions', () => ({
  findCleanupSeriesParents: async () => [],
  listPersonalVersions: async () => [],
}))
vi.mock('@/lib/renderTimings', () => ({
  startRenderTimings: () => ({
    time: (_name: string, work: () => unknown) => work(),
    report: vi.fn(),
  }),
}))
vi.mock('@/lib/adminWelcome', () => ({
  readAdminWelcome: async () => null,
  readSiteFacts: vi.fn(),
  welcomeDeferred: () => false,
}))
vi.mock('@/lib/systemFlags', () => ({ schoolNameForRender: async () => null }))
vi.mock('@/lib/awaitingApproval', () => ({ listAwaitingApproval: async () => [] }))
vi.mock('@/lib/editingAccessRequests', () => ({ listPendingEditingAccess: async () => [] }))
vi.mock('@/lib/deletedItems', () => ({
  canUseRecentlyDeleted: () => false,
  listDeletedItems: async () => [],
}))
vi.mock('@/lib/assignmentCounts', () => ({
  assignmentCountsBySubjectGrade: async () => new Map(),
  NO_ASSIGNMENTS: { editors: 0, subjectAdmins: 0 },
}))
vi.mock('@/lib/systemFacts', () => ({ collectSystemFacts: async () => [] }))
vi.mock('@/lib/emailOutcome', () => ({ readEmailOutcome: async () => null }))
vi.mock('@/lib/backupStatus', () => ({ collectBackupStatus: async () => null }))
vi.mock('@/lib/identity/installationId', () => ({ readInstallationId: async () => null }))
vi.mock('@/components/Manage/readFeaturesSettings', () => ({
  readFeaturesSettings: async () => null,
}))
vi.mock('@/components/SchoolName', () => ({ default: () => null }))
vi.mock('@payloadcms/ui', () => ({ Gutter: () => null }))
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: 'a' }))

const { default: AdminDashboard } = await import('@/components/AdminDashboard')

const collectionsRead = () => mocks.find.mock.calls.map(([args]) => args.collection)

const siteAdmin = { id: 1, collection: 'users', roles: ['siteAdmin'], assignments: [] }

function renderFor(open?: string) {
  return AdminDashboard({
    initPageResult: {
      req: {
        payload: {
          logger: { info: vi.fn() },
          find: mocks.find,
        },
        user: siteAdmin,
        context: {},
      },
    } as never,
    searchParams: open ? { open } : {},
  } as never)
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockClear()
})

describe('Manage for a Site Administrator', () => {
  it('reads no rows for closed panels: it counts the lists that decide whether a panel shows', async () => {
    await renderFor()
    expect(mocks.listCleanup).not.toHaveBeenCalled()
    expect(mocks.listReplaced).not.toHaveBeenCalled()
    expect(mocks.removedDocuments).not.toHaveBeenCalled()
    expect(mocks.deleteRows).not.toHaveBeenCalled()
    expect(collectionsRead()).not.toContain('lesson-bundle-versions')
    expect(mocks.countCleanup).toHaveBeenCalledTimes(2) // lesson plans and presentations
    expect(mocks.countReplaced).toHaveBeenCalledTimes(1)
  })

  it('reads the rows of each panel a request opens, and only those', async () => {
    await renderFor('presentations.versions,replaced')
    expect(mocks.listCleanup).toHaveBeenCalledTimes(1)
    expect(mocks.listCleanup.mock.calls[0]![2]).toMatchObject({ versions: 'deck-versions' })
    expect(mocks.countCleanup, 'Lesson plans stays closed').toHaveBeenCalledTimes(1)
    expect(mocks.listReplaced).toHaveBeenCalledTimes(1)
    expect(mocks.countReplaced).not.toHaveBeenCalled()
    expect(mocks.removedDocuments).not.toHaveBeenCalled()
    expect(mocks.deleteRows).not.toHaveBeenCalled()
  })

  it('reads the delete list of the series whose delete panel a request opens', async () => {
    await renderFor('plans.delete')
    expect(mocks.deleteRows).toHaveBeenCalledTimes(1)
    expect(mocks.deleteRows.mock.calls[0]![2]).toMatchObject({ parent: 'lesson-plans' })
    expect(mocks.listCleanup).not.toHaveBeenCalled()
  })

  it('reads both types of unlinked document only when their section opens', async () => {
    await renderFor('other-files')
    expect(mocks.removedDocuments).not.toHaveBeenCalled()
    await renderFor('other-files.unlinked')
    expect(mocks.removedDocuments).toHaveBeenCalledTimes(1)
    expect(mocks.removedDocuments.mock.calls[0]).toHaveLength(2)
    expect(mocks.listCleanup).not.toHaveBeenCalled()
  })
})
