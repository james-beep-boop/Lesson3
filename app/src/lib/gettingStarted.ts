import { managePanelAnchor, type PanelId } from '@/components/Manage/panelState'

export const SITE_STEPS = [
  { id: 'secondAdmin', label: 'Create a second Site admin', panel: 'users.accounts' },
  { id: 'backups', label: 'Check that backups are running', panel: 'system.backups' },
  { id: 'schoolName', label: 'Set the school name', panel: 'system.features' },
  { id: 'upload', label: 'Upload lesson plans, presentations and documents', panel: 'upload' },
  { id: 'download', label: 'Test Word and PDF downloads', panel: 'plans' },
  { id: 'teachers', label: 'Add your teachers', panel: 'users.accounts' },
  { id: 'subjectAdmins', label: 'Assign subject-grade admins', panel: 'users.access' },
] as const satisfies readonly {
  id: string
  label: string
  panel: PanelId | 'upload'
}[]

export type SiteStep = (typeof SITE_STEPS)[number]
export type SiteFacts = Partial<Record<SiteStep['id'], string | { backupAt: string }>>
// `discussions` has no row any more. It stays accepted so a tab opened before the Discussions step
// was removed can still save its mark, and the stored column keeps its value.
export const MANUAL_SITE_STEPS = ['download', 'subjectAdmins', 'discussions'] as const
export const isManualSiteStep = (id: unknown): id is (typeof MANUAL_SITE_STEPS)[number] =>
  MANUAL_SITE_STEPS.some((step) => step === id)

export const siteStepsComplete = (facts: SiteFacts) => SITE_STEPS.every(({ id }) => facts[id])

export function manageStepHref(panel?: PanelId | 'upload') {
  if (!panel) return '/admin'
  const at = managePanelAnchor(panel)
  return panel === 'upload' ? `/admin?at=${at}` : `/admin?open=${panel}&at=${at}`
}

export interface SubjectGrant {
  subjectGradeId: number
  grantedAt: string
}

export type AdminWelcome =
  { kind: 'site'; facts: SiteFacts } | { kind: 'subject'; grant: SubjectGrant; title: string }
