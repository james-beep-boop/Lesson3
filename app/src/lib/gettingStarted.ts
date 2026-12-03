import { managePanelAnchor, type PanelId } from '@/components/Manage/panelState'

export const SITE_STEPS = [
  {
    id: 'secondAdmin',
    label: 'Create a second Site administrator',
    note: 'Sign in with it once. If you lose one password, the other account gets you back in.',
    panel: 'users.accounts',
  },
  { id: 'backups', label: 'Check that backups are running', panel: 'system.backups' },
  {
    id: 'schoolName',
    label: 'Set the School name',
    note: 'Use Manage → System → Features.',
    panel: 'system.features',
  },
  { id: 'upload', label: 'Upload the ARES files', panel: 'upload' },
  {
    id: 'download',
    label: 'Download one lesson as Word and PDF',
    note: 'Just after a big upload, the first download can take a few minutes.',
    panel: 'plans',
  },
  {
    id: 'teachers',
    label: 'Add your teachers',
    note: 'Use Manage → Users → Accounts, or let teachers sign up and approve them there.',
    panel: 'users.accounts',
  },
  {
    id: 'subjectAdmins',
    label: 'Choose subject-grade administrators',
    note: 'Choose one per subject and grade. They give editing access to their teachers.',
    panel: 'users.access',
  },
  {
    id: 'discussions',
    label: 'Decide whether to keep Discussions on',
    note: 'Use Manage → System → Features.',
    panel: 'system.features',
  },
] as const satisfies readonly {
  id: string
  label: string
  note?: string
  panel: PanelId | 'upload'
}[]

export type SiteStep = (typeof SITE_STEPS)[number]
export type SiteFacts = Partial<Record<SiteStep['id'], string | { backupAt: string }>>
export const MANUAL_SITE_STEPS = ['download', 'subjectAdmins', 'discussions'] as const
export const isManualSiteStep = (id: unknown): id is (typeof MANUAL_SITE_STEPS)[number] =>
  MANUAL_SITE_STEPS.some((step) => step === id)

export const nextSiteStep = (facts: SiteFacts) => SITE_STEPS.find((step) => !facts[step.id])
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
