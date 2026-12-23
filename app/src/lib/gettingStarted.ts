import { managePanelAnchor, type OldParent, type PanelId } from '@/components/Manage/panelState'

export const SECOND_SITE_ADMIN_STEP =
  'Add a second Site administrator: add them with Add people and let them sign in once. Then, on a computer, open their row in People, tick Site administrator and choose Save access.'

export const SITE_STEPS = [
  {
    id: 'secondAdmin',
    label: 'Add a second Site administrator',
    instructions: SECOND_SITE_ADMIN_STEP,
    panel: 'users.import-teachers',
  },
  { id: 'backups', label: 'Check that backups are running', panel: 'system.backups' },
  { id: 'schoolName', label: 'Set the school name', panel: 'system.features' },
  { id: 'upload', label: 'Upload lesson plans, presentations and documents', panel: 'upload' },
  { id: 'download', label: 'Test Word and PDF downloads', panel: 'plans' },
  { id: 'teachers', label: 'Add your teachers', panel: 'users.import-teachers' },
  { id: 'subjectAdmins', label: 'Assign subject-grade admins', panel: 'users.access' },
] as const satisfies readonly {
  id: string
  label: string
  instructions?: string
  panel: PanelId
}[]

const POST_SETUP_STEP_IDS = ['secondAdmin', 'download', 'subjectAdmins'] as const

export const siteSteps = (setupFinished: boolean) =>
  setupFinished
    ? SITE_STEPS.filter(({ id }) =>
        POST_SETUP_STEP_IDS.includes(id as (typeof POST_SETUP_STEP_IDS)[number]),
      )
    : SITE_STEPS

export type SiteStep = (typeof SITE_STEPS)[number]
export type SiteFacts = Partial<Record<SiteStep['id'], string | { backupAt: string }>>
// `discussions` has no row any more. It stays accepted so a tab opened before the Discussions step
// was removed can still save its mark, and the stored column keeps its value.
const MANUAL_SITE_STEPS = ['download', 'subjectAdmins', 'discussions'] as const
export const isManualSiteStep = (id: unknown): id is (typeof MANUAL_SITE_STEPS)[number] =>
  MANUAL_SITE_STEPS.some((step) => step === id)

export const siteStepsComplete = (facts: SiteFacts, setupFinished = false) =>
  siteSteps(setupFinished).every(({ id }) => facts[id])

export function manageStepHref(panel?: PanelId | OldParent) {
  if (!panel) return '/manage'
  const at = managePanelAnchor(panel)
  return panel === 'upload' ? `/manage?at=${at}` : `/manage?open=${panel}&at=${at}`
}

export interface SubjectGrant {
  subjectGradeId: number
  grantedAt: string
}

export type AdminWelcome =
  | { kind: 'site'; facts: SiteFacts; setupFinished?: boolean }
  | { kind: 'subject'; grants: (SubjectGrant & { title: string })[] }
