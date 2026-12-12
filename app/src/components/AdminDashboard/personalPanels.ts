import { isSiteAdmin, subjectGradeIdsByRole } from '../../access'
import type { User } from '../../payload-types'

/**
 * Whether Manage shows **Your saved versions** and **Your drafts** in one section (issue 756).
 *
 * Each list shows for anyone who can edit somewhere (a Site administrator, or editing access or
 * Subject-grade administration in any subject-grade), even when it is empty, and otherwise only
 * when it holds that person's own work, for example from editing access since removed. A section
 * left with no panels hides its heading too (`panels.length > 0` in the render).
 */
export function personalPanelsShown(
  user: User | null,
  counts: { saved: number; drafts: number },
): { saved: boolean; drafts: boolean } {
  if (!user) return { saved: false, drafts: false }
  const canEdit =
    isSiteAdmin(user) || subjectGradeIdsByRole(user, ['editor', 'subjectAdmin']).length > 0
  return { saved: canEdit || counts.saved > 0, drafts: canEdit || counts.drafts > 0 }
}
