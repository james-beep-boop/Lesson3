// @vitest-environment jsdom
/**
 * Issue 1142: Manage's boxes sit under five plain headings, and each kind of account sees only the
 * headings that hold a box for it. The same lists, against the real page, are in
 * `tests/e2e/manage.e2e.spec.ts`.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const waiting = vi.hoisted(() => ({
  accounts: [] as unknown[],
  teachers: [] as unknown[],
}))
const setup = vi.hoisted(() => ({
  settings: null as { setupMaterialsJobId?: number; setupMaterialsSkipped?: boolean } | null,
  readProgress: vi.fn(async () => ({
    state: 'importing',
    skipped: false,
  })),
}))
const empty = vi.hoisted(() => (name: string) => ({ [name]: () => null }))

vi.mock('@/lib/cleanupCandidates', () => ({
  countCleanupCandidates: async () => 2,
  listCleanupCandidates: async () => [],
}))
vi.mock('@/lib/replacedItems', () => ({
  countReplacedItems: async () => 1,
  listReplacedItems: async () => [],
}))
vi.mock('@/lib/accessScopes', () => ({ resolveAccessSummary: async () => ({ lines: [] }) }))
vi.mock('@/lib/editorGroups', () => ({
  buildRolesAccess: async ({ user }: { user: { roles: string[]; assignments: Grant[] } }) => ({
    groups:
      user.roles.includes('siteAdmin') || user.assignments[0]?.role === 'subjectAdmin'
        ? [{ sgId: 10, subjectAdminIds: [] }]
        : [],
    roster: [],
    grantableIds: [],
    awaitingSignInIds: [],
  }),
}))
vi.mock('@/lib/editRecovery/unsavedWork', () => ({ listUnsavedWork: async () => [] }))
vi.mock('@/lib/personalVersions', () => ({
  findCleanupSeriesParents: async () => [],
  listPersonalVersions: async () => [],
}))
vi.mock('@/lib/adminWelcome', () => ({ readSiteFacts: vi.fn() }))
vi.mock('@/lib/systemFlags', () => ({ schoolNameForRender: async () => null }))
vi.mock('@/lib/awaitingApproval', () => ({ listAwaitingApproval: async () => waiting.accounts }))
vi.mock('@/lib/editingAccessRequests', () => ({
  listPendingEditingAccess: async () => waiting.teachers,
}))
vi.mock('@/lib/deletedItems', () => ({
  canUseRecentlyDeleted: () => true,
  listDeletedItems: async () => [],
}))
vi.mock('@/lib/assignmentCounts', () => ({
  assignmentCountsBySubjectGrade: async () => new Map(),
  NO_ASSIGNMENTS: { editors: 0, subjectAdmins: 0 },
}))
vi.mock('@/lib/systemFacts', () => ({ collectSystemFacts: async () => [] }))
vi.mock('@/lib/emailOutcome', () => ({ readEmailOutcome: async () => null }))
vi.mock('@/lib/backupStatus', () => ({ collectBackupStatus: async () => ({}) }))
vi.mock('@/lib/updateJobs', () => ({ updateBrowserEnabled: () => true }))
vi.mock('@/ingest/schoolSetup/installed', () => ({ newestMaterialsDate: async () => null }))
vi.mock('@/ingest/schoolSetup/status', () => ({ readSetupProgress: setup.readProgress }))
vi.mock('@/lib/identity/installationId', () => ({ readInstallationId: async () => null }))
vi.mock('@/components/Manage/readFeaturesSettings', () => ({
  readFeaturesSettings: async () => setup.settings,
}))
vi.mock('@/components/Manage/readClassroomKey', () => ({ readClassroomKey: async () => null }))
// What is inside each box is tested with that box.
vi.mock('@/components/SchoolName', () => ({ default: () => null }))
vi.mock('@/components/Manage/ClockCheck', () => empty('ClockCheck'))
vi.mock('@/components/Manage/PendingApprovals', () => empty('PendingApprovals'))
vi.mock('@/components/Manage/UsersPanel', () => empty('UsersPanel'))
vi.mock('@/components/Manage/TeacherImportPanel', () => empty('TeacherImportPanel'))
vi.mock('@/components/Manage/RolesAccessPanel', () => empty('RolesAccessPanel'))
vi.mock('@/app/(frontend)/ares-upload/UploadForm', () => empty('UploadForm'))
vi.mock('@/app/(frontend)/ares-upload/UploadIntro', () => empty('UploadIntro'))
vi.mock('@/components/Manage/RecentlyDeleted', () => empty('RecentlyDeleted'))
vi.mock('@/components/Manage/SubjectsAndGradesPanel', () => empty('SubjectsAndGradesPanel'))
vi.mock('@/components/Manage/UsagePanel', () => empty('UsagePanel'))
vi.mock('@/components/Manage/SystemFactsPanel', () => empty('SystemFactsPanel'))
vi.mock('@/components/Manage/BackupStatusPanel', () => empty('BackupStatusPanel'))
vi.mock('next/navigation', () => ({
  usePathname: () => '/manage',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: 'a' }))

const { default: AdminDashboard } = await import('@/components/AdminDashboard')

type Grant = { subjectGrade: number; role: string }
const person = (roles: string[], assignments: Grant[] = []) => ({
  id: 1,
  collection: 'users',
  roles,
  assignments,
})
const siteAdmin = person(['siteAdmin'])
const subjectAdmin = person([], [{ subjectGrade: 10, role: 'subjectAdmin' }])
const teacherWithEditing = person([], [{ subjectGrade: 10, role: 'editor' }])

async function renderManage(user: ReturnType<typeof person>) {
  render(
    await AdminDashboard({
      req: {
        payload: {
          logger: { info: vi.fn() },
          find: async () => ({ docs: [], totalDocs: 0 }),
        },
        user,
        context: {},
      } as never,
      searchParams: {},
    }),
  )
}

/** Every heading, then the titles of the boxes directly under it. */
async function layout(user: ReturnType<typeof person>) {
  await renderManage(user)
  return screen
    .getAllByRole('heading', { level: 2 })
    .map((heading) => [
      heading.textContent,
      [...heading.parentElement!.querySelectorAll(':scope > .lp-accordion > h3')].map(
        (box) => box.textContent,
      ),
    ])
}

beforeEach(() => {
  waiting.accounts = []
  waiting.teachers = []
  setup.settings = null
  setup.readProgress.mockClear()
})
afterEach(cleanup)

const documents = ['Lesson plans', 'Presentations']

it.each([
  ['Site Administrator', siteAdmin, true],
  ['Subject Administrator', subjectAdmin, false],
  ['Teacher with editing access', teacherWithEditing, false],
] as const)(
  'shows school import progress for a %s only with site access',
  async (_, user, visible) => {
    setup.settings = { setupMaterialsJobId: 17 }
    await renderManage(user)
    const progress = screen.queryByRole('progressbar', {
      name: 'Step 1 of 2 — Importing teaching materials',
    })
    expect(Boolean(progress)).toBe(visible)
    expect(setup.readProgress).toHaveBeenCalledTimes(visible ? 1 : 0)
  },
)

it.each([{ setupMaterialsJobId: 17, setupMaterialsSkipped: true }, {}])(
  'does not read progress for skipped or empty setup',
  async (settings) => {
    setup.settings = settings
    await renderManage(siteAdmin)
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(setup.readProgress).not.toHaveBeenCalled()
  },
)

it('a Site administrator has all five headings', async () => {
  waiting.accounts = [{ id: 5 }]
  waiting.teachers = [{ id: 6, requests: [{ id: 1 }, { id: 2 }] }]
  expect(await layout(siteAdmin)).toEqual([
    ['People', ['Waiting for you (3)', 'People', 'Add people', 'Roles & Access']],
    [
      'Lesson Materials',
      [
        'Upload lesson plans, presentations and documents',
        ...documents,
        'Clean up documents',
        'Recently deleted',
        'Replaced plans and presentations',
      ],
    ],
    ['School', ['School name and features', 'Subjects and grades', 'Term dates']],
    ['Reports', ['Usage']],
    ['Server', ['Installation status', 'Backups', 'Update Content Manager']],
  ])
  const open = screen.getAllByRole('button', { expanded: true })
  expect(open.map((button) => button.textContent)).toEqual(['Waiting for you (3)'])
})

it('a Subject administrator has People, Lesson Materials and Reports', async () => {
  waiting.teachers = [{ id: 6, requests: [{ id: 1 }] }]
  expect(await layout(subjectAdmin)).toEqual([
    ['People', ['Waiting for you (1)', 'Roles & Access']],
    [
      'Lesson Materials',
      [
        'Upload lesson plans, presentations and documents',
        ...documents,
        'Clean up documents',
        'Recently deleted',
      ],
    ],
    ['Reports', ['Usage']],
  ])
})

it('leaves out Waiting for you when nobody is waiting', async () => {
  expect((await layout(subjectAdmin))[0]).toEqual(['People', ['Roles & Access']])
})

it('a Teacher with editing access has Lesson Materials only', async () => {
  expect(await layout(teacherWithEditing)).toEqual([
    ['Lesson Materials', [...documents, 'Recently deleted']],
  ])
})
